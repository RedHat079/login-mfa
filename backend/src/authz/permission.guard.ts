import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuditService } from '../audit/audit.service.js';
import type { ActiveSession } from '../sessions/sessions.service.js';
import { ADMIN_AREA_KEY, PERMISSION_KEY, type RequestWithActor } from './authz.decorators.js';
import { AuthzService, isSudoActive } from './authz.service.js';
import type { Permission } from './policy.js';

/**
 * Guard global de permisos, DESPUÉS del de sesión. Cierra por defecto:
 *  - una ruta con @RequirePermission exige que el rol lo conceda (y la identidad confirmada si aplica);
 *  - una ruta dentro de un @AdminArea() SIN @RequirePermission se rechaza siempre.
 * Las demás rutas (cuenta propia, público...) no se ven afectadas.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const permission = this.reflector.getAllAndOverride<Permission | undefined>(PERMISSION_KEY, targets);
    const adminArea = this.reflector.getAllAndOverride<boolean | undefined>(ADMIN_AREA_KEY, targets);
    if (!permission && !adminArea) return true;

    const req = context.switchToHttp().getRequest<RequestWithActor & { authSession?: ActiveSession }>();
    const session = req.authSession;
    if (!session) throw new UnauthorizedException('No autenticado'); // el guard de sesión corre antes: no debería pasar

    const actor = await this.authz.loadActor(session.userId);
    if (!actor) throw new UnauthorizedException('No autenticado');

    if (!permission) {
      // Ruta de administración sin permiso declarado: error de programación. Se cierra y se registra.
      await this.audit.record({ type: 'AUTHZ_DENIED', outcome: 'FAILURE', userId: actor.id, metadata: { reason: 'route-without-permission' } });
      throw new ForbiddenException({ message: 'No tienes permiso para esta acción', code: 'FORBIDDEN' });
    }

    // Los permisos de la plataforma solo se ejercen desde la entrada del equipo (el guard de sesión ya lo
    // exige en las áreas marcadas; esto cubre una ruta con permiso a la que se olvide marcar).
    if (session.portal !== 'STAFF') {
      await this.audit.record({ type: 'AUTHZ_DENIED', outcome: 'FAILURE', userId: actor.id, metadata: { permission, reason: 'member-portal' } });
      throw new ForbiddenException({ message: 'No tienes permiso para esta acción', code: 'FORBIDDEN' });
    }

    await this.authz.enforceRoute(actor, permission, isSudoActive(session));
    req.actor = actor;
    return true;
  }
}
