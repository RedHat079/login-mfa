import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AdminArea, RequirePermission } from './authz.decorators.js';
import type { AuthzService } from './authz.service.js';
import { PermissionGuard } from './permission.guard.js';
import type { Actor } from './policy.js';
import type { AuditService } from '../audit/audit.service.js';

// Controladores de mentira con los decoradores reales: así se prueba el comportamiento de verdad.
@AdminArea()
class AdminCtl {
  @RequirePermission('user:read')
  declared() {}
  forgotten() {} // ruta de administración SIN permiso declarado
}
class PlainCtl {
  anything() {} // ruta normal: el guard no interviene
}

describe('PermissionGuard (cierra por defecto)', () => {
  const actor: Actor = { id: 'u1', role: 'USER', disabled: false };
  let authz: { loadActor: ReturnType<typeof vi.fn>; enforceRoute: ReturnType<typeof vi.fn> };
  let audit: { record: ReturnType<typeof vi.fn> };
  let guard: PermissionGuard;

  const ctx = (cls: new () => object, handler: string, session: object | null = { userId: 'u1', sudoUntil: null, portal: 'STAFF' }) => {
    // null = petición sin sesión (con undefined, JavaScript aplicaría el valor por defecto)
    const req: Record<string, unknown> = { authSession: session ?? undefined };
    return {
      context: {
        getHandler: () => (cls.prototype as Record<string, () => void>)[handler],
        getClass: () => cls,
        switchToHttp: () => ({ getRequest: () => req }),
      } as unknown as ExecutionContext,
      req,
    };
  };

  beforeEach(() => {
    authz = { loadActor: vi.fn().mockResolvedValue(actor), enforceRoute: vi.fn().mockResolvedValue(undefined) };
    audit = { record: vi.fn().mockResolvedValue(undefined) };
    guard = new PermissionGuard(new Reflector(), authz as unknown as AuthzService, audit as unknown as AuditService);
  });

  it('una ruta de administración SIN permiso declarado se rechaza siempre, y se registra', async () => {
    const { context } = ctx(AdminCtl, 'forgotten');
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
    expect(authz.enforceRoute).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'AUTHZ_DENIED', metadata: { reason: 'route-without-permission' } }));
  });

  it('una ruta con permiso declarado consulta la política con el rol leído de la BD y deja pasar si la política acepta', async () => {
    const { context, req } = ctx(AdminCtl, 'declared');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(authz.loadActor).toHaveBeenCalledWith('u1');
    expect(authz.enforceRoute).toHaveBeenCalledWith(actor, 'user:read', false);
    expect(req['actor']).toEqual(actor);
  });

  it('una sesión de la entrada de miembros no ejerce permisos de la plataforma, aunque el rol los conceda', async () => {
    const { context } = ctx(AdminCtl, 'declared', { userId: 'u1', sudoUntil: null, portal: 'MEMBER' });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
    expect(authz.enforceRoute).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'AUTHZ_DENIED', metadata: { permission: 'user:read', reason: 'member-portal' } }));
  });

  it('si la política deniega, la petición se corta', async () => {
    authz.enforceRoute.mockRejectedValue(new ForbiddenException());
    await expect(guard.canActivate(ctx(AdminCtl, 'declared').context)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('el modo sudo vigente se pasa a la política; vencido, no', async () => {
    await guard.canActivate(ctx(AdminCtl, 'declared', { userId: 'u1', sudoUntil: new Date(Date.now() + 60_000), portal: 'STAFF' }).context);
    expect(authz.enforceRoute).toHaveBeenLastCalledWith(actor, 'user:read', true);
    await guard.canActivate(ctx(AdminCtl, 'declared', { userId: 'u1', sudoUntil: new Date(Date.now() - 1000), portal: 'STAFF' }).context);
    expect(authz.enforceRoute).toHaveBeenLastCalledWith(actor, 'user:read', false);
  });

  it('sin sesión, o con un usuario que ya no existe → 401', async () => {
    await expect(guard.canActivate(ctx(AdminCtl, 'declared', null).context)).rejects.toBeInstanceOf(UnauthorizedException);
    authz.loadActor.mockResolvedValue(null);
    await expect(guard.canActivate(ctx(AdminCtl, 'declared').context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('una ruta que no es de administración no se toca', async () => {
    const { context } = ctx(PlainCtl, 'anything');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(authz.loadActor).not.toHaveBeenCalled();
  });
});
