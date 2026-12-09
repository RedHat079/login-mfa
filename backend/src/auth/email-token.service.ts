import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { EmailTokenPurpose } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// Cuánto vive cada tipo de enlace. El de recuperación de contraseña es corto: es el más delicado.
const TTL_MS: Record<EmailTokenPurpose, number> = { VERIFY_EMAIL: DAY, RESET_PASSWORD: 30 * MINUTE };
// Tope de correos por cuenta, tipo y hora: nadie puede usar el registro, el reenvío o "olvidé mi
// contraseña" para llenar de correos la bandeja de otra persona.
const MAX_SENT_PER_HOUR = 3;
// Códigos de segundo factor equivocados que aguanta UN enlace de recuperación antes de anularse.
export const MAX_TOKEN_ATTEMPTS = 5;

/**
 * Enlaces enviados por correo (verificar el correo, recuperar la contraseña). Igual que las sesiones:
 * el token (256 bits aleatorios) solo existe en el correo; en la base de datos queda su SHA-256, así
 * que robar la BD no sirve para usar ningún enlace.
 */
@Injectable()
export class EmailTokenService {
  constructor(private readonly prisma: PrismaService) {}

  static hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private hash(token: string): string {
    return EmailTokenService.hash(token);
  }

  /**
   * Crea un token nuevo e INVALIDA los anteriores del mismo tipo: solo vale el enlace del último correo.
   * Devuelve null (sin crear nada) si la cuenta ya recibió demasiados correos esta hora.
   */
  async issue(userId: string, purpose: EmailTokenPurpose): Promise<string | null> {
    const now = new Date();
    const sent = await this.prisma.emailToken.count({
      where: { userId, purpose, createdAt: { gt: new Date(now.getTime() - 60 * MINUTE) } },
    });
    if (sent >= MAX_SENT_PER_HOUR) return null;

    // Se vencen (no se borran): así el conteo de arriba sigue viendo cuántos se enviaron.
    await this.prisma.emailToken.updateMany({
      where: { userId, purpose, usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });

    const token = randomBytes(32).toString('base64url');
    await this.prisma.emailToken.create({
      data: { tokenHash: this.hash(token), userId, purpose, expiresAt: new Date(now.getTime() + TTL_MS[purpose]) },
    });
    return token;
  }

  /**
   * Consume el token y marca el correo como verificado. Devuelve el id del usuario, o null si el token
   * no existe, ya se usó o venció (no se distingue cuál: el mensaje al usuario es el mismo).
   */
  async verify(token: string): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.emailToken.findUnique({ where: { tokenHash: this.hash(token) } });
      if (!row || row.purpose !== 'VERIFY_EMAIL') return null;

      // Reclamar el token es atómico: con dos clics simultáneos, solo uno lo consigue.
      const { count } = await tx.emailToken.updateMany({
        where: { id: row.id, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      if (count !== 1) return null;

      await tx.user.updateMany({ where: { id: row.userId, emailVerifiedAt: null }, data: { emailVerifiedAt: new Date() } });
      return row.userId;
    });
  }

  /**
   * Cuenta un código de segundo factor equivocado usado con este enlace. Al llegar al máximo el enlace
   * se anula: quien tiene el correo no puede adivinar el código con un mismo enlace.
   */
  async registerFailure(tokenId: string): Promise<number> {
    const { failedAttempts } = await this.prisma.emailToken.update({
      where: { id: tokenId },
      data: { failedAttempts: { increment: 1 } },
      select: { failedAttempts: true },
    });
    if (failedAttempts >= MAX_TOKEN_ATTEMPTS) {
      await this.prisma.emailToken.updateMany({ where: { id: tokenId, usedAt: null }, data: { expiresAt: new Date() } });
    }
    return failedAttempts;
  }

  /** Anula todos los enlaces sin usar de este tipo (p. ej. tras restablecer la contraseña). */
  async invalidateAll(userId: string, purpose: EmailTokenPurpose): Promise<void> {
    await this.prisma.emailToken.updateMany({
      where: { userId, purpose, usedAt: null, expiresAt: { gt: new Date() } },
      data: { expiresAt: new Date() },
    });
  }

  /** Borra los tokens ya inservibles (la tarea de limpieza). Se conservan 1 h por el tope de envíos. */
  async deleteStale(): Promise<number> {
    const { count } = await this.prisma.emailToken.deleteMany({
      where: { createdAt: { lt: new Date(Date.now() - 2 * DAY) }, OR: [{ usedAt: { not: null } }, { expiresAt: { lt: new Date() } }] },
    });
    return count;
  }
}
