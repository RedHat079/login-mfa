import { ForbiddenException, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ActiveSession } from '../sessions/sessions.service.js';
import { decide, type Actor, type Decision, type Permission, type Role, type Target } from './policy.js';

/** ¿El modo sudo de esta sesión sigue vigente? */
export const isSudoActive = (session: ActiveSession): boolean => !!session.sudoUntil && session.sudoUntil.getTime() > Date.now();

/**
 * Aplica la política (policy.ts) y deja constancia de las denegaciones. Toda decisión de permisos de la
 * aplicación pasa por aquí: un solo sitio que auditar.
 */
@Injectable()
export class AuthzService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Quién actúa, con el rol leído de la BD AHORA: quitar un rol o desactivar una cuenta surte efecto al instante. */
  async loadActor(userId: string): Promise<Actor | null> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true, disabledAt: true } });
    return user ? { id: user.id, role: user.role, disabled: !!user.disabledAt } : null;
  }

  async loadTarget(userId: string): Promise<Target | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, emailVerifiedAt: true, mfaEnabled: true },
    });
    return user ? { id: user.id, role: user.role, emailVerified: !!user.emailVerifiedAt, mfaEnabled: user.mfaEnabled } : null;
  }

  /** Parte "de ruta": ¿puede su rol hacer esto, y ha confirmado su identidad? (sin mirar a quién). */
  async enforceRoute(actor: Actor, permission: Permission, sudoActive: boolean): Promise<void> {
    await this.enforce(decide({ actor, permission, sudoActive }), actor, permission);
  }

  /** Decisión completa sobre un usuario concreto: añade autoprotección, jerarquía y elegibilidad. */
  async enforceOnUser(actor: Actor, permission: Permission, sudoActive: boolean, target: Target, newRole?: Role, requestedById?: string): Promise<void> {
    await this.enforce(decide({ actor, permission, sudoActive, target, newRole, requestedById }), actor, permission, target.id, newRole);
  }

  /** Aprobar una organización: política completa, con la separación de funciones (quien la solicitó no la aprueba). */
  async enforceApproveOrg(actor: Actor, sudoActive: boolean, requestedById: string): Promise<void> {
    await this.enforce(decide({ actor, permission: 'org:approve', sudoActive, requestedById }), actor, 'org:approve');
  }

  private async enforce(decision: Decision, actor: Actor, permission: Permission, targetUserId?: string, newRole?: Role): Promise<void> {
    if (decision.allowed) return;

    // Faltar la confirmación de identidad no es una violación: el frontend pide la contraseña y reintenta.
    if (decision.reason === 'sudo-required') {
      throw new ForbiddenException({ message: 'Confirma tu identidad para continuar', code: 'REAUTH_REQUIRED' });
    }
    await this.audit.record({
      type: 'AUTHZ_DENIED',
      outcome: 'FAILURE',
      userId: actor.id,
      metadata: { permission, reason: decision.reason, ...(targetUserId && { targetUserId }), ...(newRole && { newRole }) },
    });
    // Mensaje único para todos los motivos: el detalle queda en el registro, no en la respuesta.
    throw new ForbiddenException({ message: 'No tienes permiso para esta acción', code: 'FORBIDDEN' });
  }
}
