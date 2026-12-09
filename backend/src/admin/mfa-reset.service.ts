import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { EmailTokenService } from '../auth/email-token.service.js';
import type { Actor, Target } from '../authz/policy.js';
import { AuthzService } from '../authz/authz.service.js';
import { SecurityNotifier } from '../mail/security-notifier.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Una solicitud sin resolver caduca a las 24 h. */
export const MFA_RESET_TTL_MS = 24 * 60 * 60 * 1000;
const NOT_PENDING = 'La solicitud ya no está pendiente (se resolvió o caducó)';

/**
 * Restablecer el MFA de otra cuenta (perdió el celular y los códigos): lo PIDE un administrador y lo APRUEBA otro
 * distinto. Ninguna cuenta sola puede quitarle el MFA a alguien. La política (policy.ts) decide quién puede;
 * aquí solo se orquesta, con cada paso atómico.
 */
@Injectable()
export class MfaResetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly notifier: SecurityNotifier,
    private readonly tokens: EmailTokenService,
  ) {}

  async request(actor: Actor, sudoActive: boolean, targetId: string, note: string) {
    const target = await this.target(targetId);
    await this.authz.enforceOnUser(actor, 'mfa:reset-request', sudoActive, target);

    const created = await this.prisma.$transaction(async (tx) => {
      // Las caducadas dejan de ocupar el "hueco" de pendiente.
      await tx.mfaResetRequest.updateMany({
        where: { targetUserId: targetId, status: 'PENDING', expiresAt: { lte: new Date() } },
        data: { status: 'EXPIRED', openTargetId: null },
      });
      // openTargetId es único: la BD rechaza una segunda pendiente para la misma cuenta, incluso simultánea.
      return tx.mfaResetRequest.create({
        data: { targetUserId: targetId, openTargetId: targetId, requestedById: actor.id, note, expiresAt: new Date(Date.now() + MFA_RESET_TTL_MS) },
      });
    }).catch((e: unknown) => {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Ya hay una solicitud pendiente para esta cuenta');
      throw e;
    });
    await this.audit.record({ type: 'MFA_RESET_REQUESTED', outcome: 'SUCCESS', userId: actor.id, metadata: { targetUserId: targetId, requestId: created.id } });
    // Si el dueño no lo esperaba, esto le avisa a tiempo de que alguien lo detenga.
    await this.notifier.notify(targetId, 'Un administrador pidió restablecer el MFA de tu cuenta. Aún no se ha hecho: otro administrador debe aprobarlo. Si no lo esperabas, avisa a tu equipo de seguridad');
    return { id: created.id, expiresAt: created.expiresAt };
  }

  async listPending(actorId: string) {
    const rows = await this.prisma.mfaResetRequest.findMany({
      where: { status: 'PENDING', expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const ids = [...new Set(rows.flatMap((r) => [r.targetUserId, ...(r.requestedById ? [r.requestedById] : [])]))];
    const users = new Map(
      (await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true, name: true } })).map((u) => [u.id, u]),
    );
    return {
      requests: rows.map((r) => ({
        id: r.id,
        targetUserId: r.targetUserId,
        targetEmail: users.get(r.targetUserId)?.email ?? null,
        targetName: users.get(r.targetUserId)?.name ?? null,
        requestedByEmail: r.requestedById ? (users.get(r.requestedById)?.email ?? null) : null,
        requestedByMe: r.requestedById === actorId,
        note: r.note,
        createdAt: r.createdAt,
        expiresAt: r.expiresAt,
      })),
    };
  }

  async approve(actor: Actor, sudoActive: boolean, requestId: string) {
    const request = await this.pending(requestId);
    const target = await this.target(request.targetUserId);
    // Aquí se aplica la separación de funciones: quien la pidió no puede aprobarla.
    await this.authz.enforceOnUser(actor, 'mfa:reset-approve', sudoActive, target, undefined, request.requestedById ?? undefined);

    await this.prisma.$transaction(async (tx) => {
      // Se reclama la solicitud de forma atómica: con dos aprobaciones simultáneas, solo una procede.
      const claimed = await tx.mfaResetRequest.updateMany({
        where: { id: requestId, status: 'PENDING', expiresAt: { gt: new Date() } },
        data: { status: 'APPROVED', openTargetId: null, decidedById: actor.id, decidedAt: new Date() },
      });
      if (claimed.count !== 1) throw new ConflictException(NOT_PENDING);
      const reset = await tx.user.updateMany({
        where: { id: target.id, mfaEnabled: true },
        data: { mfaEnabled: false, mfaSecretEnc: null, mfaPendingSecretEnc: null, mfaLastUsedStep: null, mfaFailedCount: 0, mfaLastFailureAt: null },
      });
      if (reset.count !== 1) throw new ConflictException(NOT_PENDING); // deshace también el reclamo
      await tx.recoveryCode.deleteMany({ where: { userId: target.id } });
      await tx.session.deleteMany({ where: { userId: target.id } });
      await tx.knownDevice.deleteMany({ where: { userId: target.id } }); // el próximo inicio avisará de nuevo
    });
    // Un enlace de recuperación de contraseña emitido antes serviría ahora sin segundo factor: se anula.
    await this.tokens.invalidateAll(target.id, 'RESET_PASSWORD');
    await this.audit.record({
      type: 'MFA_RESET_APPROVED',
      outcome: 'SUCCESS',
      userId: actor.id,
      metadata: { targetUserId: target.id, requestId, requestedById: request.requestedById },
    });
    await this.notifier.notify(target.id, 'Se restableció el MFA de tu cuenta y se cerraron todas tus sesiones. Al iniciar sesión deberás configurarlo de nuevo. Si no lo pediste, cambia tu contraseña y avisa a tu equipo de seguridad');
    return { approved: true };
  }

  /** Rechazar (o retirar una solicitud propia). No exige ser otra persona: negarse nunca debilita nada. */
  async reject(actor: Actor, sudoActive: boolean, requestId: string) {
    const request = await this.pending(requestId);
    const target = await this.target(request.targetUserId);
    await this.authz.enforceOnUser(actor, 'mfa:reset-approve', sudoActive, target);

    const { count } = await this.prisma.mfaResetRequest.updateMany({
      where: { id: requestId, status: 'PENDING', expiresAt: { gt: new Date() } },
      data: { status: 'REJECTED', openTargetId: null, decidedById: actor.id, decidedAt: new Date() },
    });
    if (count !== 1) throw new ConflictException(NOT_PENDING);
    await this.audit.record({ type: 'MFA_RESET_REJECTED', outcome: 'SUCCESS', userId: actor.id, metadata: { targetUserId: target.id, requestId } });
    return { rejected: true };
  }

  private async pending(id: string) {
    const request = await this.prisma.mfaResetRequest.findUnique({ where: { id } });
    if (!request) throw new NotFoundException('Solicitud no encontrada');
    if (request.status !== 'PENDING' || request.expiresAt.getTime() <= Date.now()) throw new ConflictException(NOT_PENDING);
    return request;
  }

  private async target(id: string): Promise<Target> {
    const target = await this.authz.loadTarget(id);
    if (!target) throw new NotFoundException('Usuario no encontrado');
    return target;
  }
}
