import { ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { decideOrg, type OrgMember, type OrgPermission, type OrgRole, type OrgStatus } from './org-policy.js';

export type Db = Prisma.TransactionClient;

export type OrgContext = {
  member: OrgMember;
  org: { id: string; name: string; status: OrgStatus; resultsVisibility: 'AGGREGATE' | 'NAMED'; noticeRevision: number };
  memberNoticeRevision: number | null;
  adminCount: number;
  mfaEnabled: boolean;
  /** Cuándo le dieron de baja en la empresa, o null si está activa (fase 6). */
  archivedAt: Date | null;
};

export type OrgExtras = { target?: OrgMember; newRole?: string; emailDomainVerified?: boolean };

const WITHOUT_MFA: OrgPermission[] = ['myorg:read', 'myorg:leave', 'myorg:cancel'];
export const mfaNeeded = () =>
  new ForbiddenException({ message: 'Activa la verificación en dos pasos (Seguridad de la cuenta) para administrar una empresa', code: 'MFA_REQUIRED' });

export const notInOrg = () => new NotFoundException({ message: 'No perteneces a ninguna organización', code: 'NOT_IN_ORG' });

/**
 * Aplica la política de organizaciones (org-policy.ts). La organización se deduce SIEMPRE de quién eres
 * (tu pertenencia, leída de la base en cada petición), nunca de un identificador que mande el cliente.
 */
@Injectable()
export class OrgAuthzService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Contexto de quien actúa: su pertenencia, su organización y cuántos administradores tiene. Null si no pertenece a ninguna. */
  async load(db: Db, userId: string): Promise<OrgContext | null> {
    const membership = await db.membership.findUnique({
      where: { userId },
      include: {
        user: { select: { mfaEnabled: true } },
        org: { select: { id: true, name: true, status: true, resultsVisibility: true, noticeRevision: true } },
      },
    });
    if (!membership) return null;
    // Quien está de baja no cuenta como administrador: la empresa no se queda "con administrador" por una baja.
    const adminCount = await db.membership.count({ where: { orgId: membership.orgId, role: 'ORG_ADMIN', archivedAt: null } });
    return {
      member: {
        id: membership.id,
        userId: membership.userId,
        orgId: membership.orgId,
        role: membership.role as OrgRole,
        archived: membership.archivedAt !== null,
      },
      org: membership.org,
      memberNoticeRevision: membership.noticeRevision,
      adminCount,
      mfaEnabled: membership.user.mfaEnabled,
      archivedAt: membership.archivedAt,
    };
  }

  /** Igual que load, pero responde 404 si no pertenece a ninguna. */
  async require(db: Db, userId: string): Promise<OrgContext> {
    const ctx = await this.load(db, userId);
    if (!ctx) throw notInOrg();
    return ctx;
  }

  async enforce(ctx: OrgContext, permission: OrgPermission, sudoActive: boolean, extras: OrgExtras = {}): Promise<void> {
    const decision = decideOrg({
      actor: ctx.member,
      org: ctx.org,
      permission,
      sudoActive,
      adminCount: ctx.adminCount,
      ...extras,
    });
    if (decision.allowed) {
      // Quien administra necesita MFA (mfa-required.ts). Ver la propia empresa, salir o cancelar no.
      if (!ctx.mfaEnabled && ctx.member.role !== 'EMPLOYEE' && !WITHOUT_MFA.includes(permission)) throw mfaNeeded();
      return;
    }

    switch (decision.reason) {
      // Los avisos que el usuario necesita para corregir lo que hizo: no son violaciones, no se auditan.
      case 'sudo-required':
        throw new ForbiddenException({ message: 'Confirma tu identidad para continuar', code: 'REAUTH_REQUIRED' });
      case 'org-not-active':
        throw new ConflictException({ message: 'La organización no está activa para esta acción', code: 'ORG_NOT_ACTIVE' });
      case 'last-admin':
        throw new ConflictException({ message: 'La organización necesita al menos un administrador', code: 'LAST_ADMIN' });
      case 'membership-archived':
        throw new ConflictException({
          message: 'Tu acceso a esta organización está desactivado. Habla con quien la administra si crees que es un error',
          code: 'MEMBERSHIP_ARCHIVED',
        });
      case 'target-archived':
        throw new ConflictException({ message: 'Esa persona está de baja: reactívala antes de pasarle la administración', code: 'TARGET_ARCHIVED' });
      case 'self-target':
        throw new HttpException({ message: 'No puedes hacerlo sobre ti mismo; usa "Salir de la organización"', code: 'SELF_TARGET' }, 400);
      case 'role-not-assignable':
        throw new HttpException({ message: 'Rol no válido', code: 'ROLE_INVALID' }, 400);
      case 'domain-not-verified':
        throw new HttpException({ message: 'Solo puedes invitar a correos de un dominio verificado de tu organización', code: 'DOMAIN_NOT_VERIFIED' }, 400);
      default:
        await this.audit.record({
          type: 'AUTHZ_DENIED',
          outcome: 'FAILURE',
          userId: ctx.member.userId,
          orgId: ctx.org.id,
          metadata: { permission, reason: decision.reason },
        });
        throw new ForbiddenException({ message: 'No tienes permiso para esta acción', code: 'FORBIDDEN' });
    }
  }
}
