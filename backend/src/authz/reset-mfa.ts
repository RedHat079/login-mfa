import type { PrismaClient } from '../generated/prisma/client.js';

type Db = Pick<PrismaClient, '$transaction'>;

/**
 * Salida de emergencia ("root"): restablece el MFA de cualquier cuenta DESDE EL SERVIDOR, incluida la de un
 * OWNER que perdió el celular y los códigos. No pasa por la web, así que no depende de que alguien más tenga
 * acceso. Exige acceso al servidor, que es el mismo nivel de confianza que exige crear un OWNER.
 *
 * Hace lo mismo que la aprobación del panel (borra MFA y códigos, cierra sesiones, anula los enlaces de
 * recuperación de contraseña pendientes) y además cierra cualquier solicitud pendiente de esa cuenta.
 */
export async function resetMfa(db: Db, rawEmail: string): Promise<{ email: string; closedSessions: number }> {
  const email = rawEmail.trim().toLowerCase();
  return db.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { email } });
    if (!user) throw new Error(`No existe ninguna cuenta con el correo ${email}`);
    if (!user.mfaEnabled) throw new Error('La cuenta no tiene MFA activado: no hay nada que restablecer');

    await tx.user.update({
      where: { id: user.id },
      data: { mfaEnabled: false, mfaSecretEnc: null, mfaPendingSecretEnc: null, mfaLastUsedStep: null, mfaFailedCount: 0, mfaLastFailureAt: null },
    });
    await tx.recoveryCode.deleteMany({ where: { userId: user.id } });
    const { count } = await tx.session.deleteMany({ where: { userId: user.id } });
    await tx.knownDevice.deleteMany({ where: { userId: user.id } }); // el próximo inicio avisará de nuevo
    // Un enlace de recuperación de contraseña pedido antes serviría ahora sin segundo factor.
    await tx.emailToken.updateMany({
      where: { userId: user.id, purpose: 'RESET_PASSWORD', usedAt: null, expiresAt: { gt: new Date() } },
      data: { expiresAt: new Date() },
    });
    await tx.mfaResetRequest.updateMany({
      where: { targetUserId: user.id, status: 'PENDING' },
      data: { status: 'REJECTED', openTargetId: null, decidedAt: new Date() },
    });
    // Sin actor (userId nulo): lo hizo el operador del servidor, no un usuario de la aplicación.
    await tx.auditEvent.create({
      data: { type: 'MFA_RESET_APPROVED', outcome: 'SUCCESS', metadata: { targetUserId: user.id, via: 'cli', closedSessions: count } },
    });
    return { email, closedSessions: count };
  });
}
