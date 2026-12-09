import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';

const DAY = 24 * 60 * 60_000;
const TOKEN_TTL_MS = DAY;
// Tope de correos de verificación por cuenta y hora: nadie puede usar el registro o el reenvío
// para llenar de correos la bandeja de otra persona.
const MAX_SENT_PER_HOUR = 3;

/**
 * Enlaces de verificación de correo. Igual que las sesiones: el token (256 bits aleatorios) solo existe
 * en el correo; en la base de datos queda su SHA-256, así que robar la BD no sirve para verificar nada.
 */
@Injectable()
export class EmailVerificationService {
  constructor(private readonly prisma: PrismaService) {}

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /**
   * Crea un token nuevo e INVALIDA los anteriores: solo vale el enlace del último correo.
   * Devuelve null (sin crear nada) si la cuenta ya recibió demasiados correos esta hora.
   */
  async issue(userId: string): Promise<string | null> {
    const now = new Date();
    const sent = await this.prisma.emailToken.count({
      where: { userId, purpose: 'VERIFY_EMAIL', createdAt: { gt: new Date(now.getTime() - 60 * 60_000) } },
    });
    if (sent >= MAX_SENT_PER_HOUR) return null;

    // Se vencen (no se borran): así el conteo de arriba sigue viendo cuántos se enviaron.
    await this.prisma.emailToken.updateMany({
      where: { userId, purpose: 'VERIFY_EMAIL', usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });

    const token = randomBytes(32).toString('base64url');
    await this.prisma.emailToken.create({
      data: { tokenHash: this.hash(token), userId, purpose: 'VERIFY_EMAIL', expiresAt: new Date(now.getTime() + TOKEN_TTL_MS) },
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

  /** Borra los tokens ya inservibles (la tarea de limpieza). Se conservan 1 h por el tope de envíos. */
  async deleteStale(): Promise<number> {
    const { count } = await this.prisma.emailToken.deleteMany({
      where: { createdAt: { lt: new Date(Date.now() - 2 * DAY) }, OR: [{ usedAt: { not: null } }, { expiresAt: { lt: new Date() } }] },
    });
    return count;
  }
}
