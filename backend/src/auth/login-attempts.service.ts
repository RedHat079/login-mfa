import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';

const MAX_FAILURES = 5;
const BLOCK_MS = 15 * 60_000;

/**
 * Límite por CUENTA de logins fallidos: 5 fallos → 15 minutos bloqueada.
 *
 * El límite por IP no basta: un atacante con muchas IPs (botnet) puede probar
 * contraseñas contra UNA cuenta desde todas ellas. Este contador va por correo.
 *
 * - Cuenta fallos para cualquier correo, exista o no: el bloqueo no revela qué cuentas existen.
 * - Mientras está bloqueada, ni la contraseña correcta entra (si no, el bloqueo no frenaría nada).
 * - Los intentos hechos durante el bloqueo no se cuentan: no se puede alargar a voluntad.
 * - Costo aceptado: alguien podría bloquear a propósito la cuenta de otro durante 15 minutos.
 *   Es temporal y menos grave que permitir fuerza bruta; queda documentado.
 * - Vive en la base de datos: sobrevive a reinicios y sirve con varias instancias del backend.
 */
/** Clave de la fila de intentos de un correo (su SHA-256: no se guarda el correo). */
export const loginAttemptKey = (email: string): string => createHash('sha256').update(email).digest('hex');

@Injectable()
export class LoginAttemptsService {
  constructor(private readonly prisma: PrismaService) {}

  private key(email: string): string {
    return loginAttemptKey(email);
  }

  /** Milisegundos que faltan si la cuenta está bloqueada; 0 si puede intentar. */
  async blockedFor(email: string): Promise<number> {
    const row = await this.prisma.loginAttempt.findUnique({ where: { emailHash: this.key(email) } });
    if (!row || row.failures < MAX_FAILURES) return 0;
    return Math.max(0, row.lastFailureAt.getTime() + BLOCK_MS - Date.now());
  }

  /**
   * Suma un fallo. Es un único INSERT ... ON CONFLICT: atómico, así que peticiones simultáneas
   * no pisan el contador. Si el último fallo es viejo (ventana vencida), se empieza de cero.
   */
  async registerFailure(email: string): Promise<void> {
    const now = new Date();
    const cutoff = new Date(now.getTime() - BLOCK_MS);
    await this.prisma.$executeRaw`
      INSERT INTO "LoginAttempt" ("emailHash", "failures", "lastFailureAt")
      VALUES (${this.key(email)}, 1, ${now})
      ON CONFLICT ("emailHash") DO UPDATE SET
        "failures" = CASE WHEN "LoginAttempt"."lastFailureAt" < ${cutoff} THEN 1 ELSE "LoginAttempt"."failures" + 1 END,
        "lastFailureAt" = ${now}`;
  }

  /** Un login correcto borra los fallos previos. */
  async reset(email: string): Promise<void> {
    await this.prisma.loginAttempt.deleteMany({ where: { emailHash: this.key(email) } });
  }

  /** Borra los contadores cuya ventana ya venció; sin esto la tabla crecería con cada correo probado. */
  async deleteStale(): Promise<number> {
    const { count } = await this.prisma.loginAttempt.deleteMany({
      where: { lastFailureAt: { lt: new Date(Date.now() - BLOCK_MS) } },
    });
    return count;
  }
}
