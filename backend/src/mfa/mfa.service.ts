import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { generateSecret, generateURI, verify } from 'otplib';
import QRCode from 'qrcode';
import { AuditService } from '../audit/audit.service.js';
import type { User } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ActiveSession } from '../sessions/sessions.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { MfaCryptoService } from './mfa-crypto.service.js';
import { generateRecoveryCodes, hashRecoveryCode } from './recovery-codes.js';

const ISSUER = 'Simulacro 507'; // nombre que se ve en la app autenticadora
const MAX_ATTEMPTS = 5; // intentos de código por sesión antes de cerrarla

// Límite por CUENTA, además del de por sesión: sin él, quien conoce la contraseña puede iniciar
// sesión una y otra vez (5 intentos de código por sesión) y repartir el ataque entre muchas IPs.
const MAX_USER_FAILURES = 10; // fallos de código seguidos, sumando todas las sesiones e IPs
const USER_LOCK_MS = 15 * 60_000; // bloqueo; se cuenta desde el último fallo registrado

/** Para saber de qué forma falló un código (queda en el registro de auditoría). */
export type MfaMethod = 'totp' | 'recovery' | 'enable' | 'replace' | 'reauth' | 'password' | 'reset';

@Injectable()
export class MfaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: MfaCryptoService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Genera un secreto TOTP nuevo, lo guarda CIFRADO y devuelve el QR para escanearlo.
   * Mientras no se confirme con un código válido (enable), el MFA sigue desactivado.
   */
  async startSetup(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.mfaEnabled) throw new ConflictException('El MFA ya está activado');

    const secret = generateSecret(); // 20 bytes aleatorios en Base32 (formato de las apps)
    await this.prisma.user.update({
      where: { id: userId },
      data: { mfaSecretEnc: this.crypto.encrypt(secret, userId), mfaLastUsedStep: null },
    });

    const uri = generateURI({ issuer: ISSUER, label: user.email, secret });
    return {
      // El QR se genera AQUÍ: el secreto nunca viaja a un servicio externo de QR.
      qrDataUrl: await QRCode.toDataURL(uri),
      // Por si el usuario no puede escanear: se escribe a mano en la app.
      manualKey: secret,
    };
  }

  /** Confirma el primer código, activa el MFA y devuelve los códigos de recuperación (UNA sola vez). */
  async enable(session: ActiveSession, code: string): Promise<string[]> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: session.userId } });
    if (user.mfaEnabled) throw new ConflictException('El MFA ya está activado');
    if (!user.mfaSecretEnc) throw new BadRequestException('Primero genera el código QR');

    await this.assertNotLocked(user);
    if (!(await this.consumeTotp(user, code))) return this.failAttempt(session, 'enable');

    await this.prisma.user.update({ where: { id: user.id }, data: { mfaEnabled: true } });
    await this.audit.record({ type: 'MFA_ENABLED', outcome: 'SUCCESS', userId: user.id });
    return this.regenerateRecoveryCodes(user.id);
  }

  /** Reemplaza TODOS los códigos de recuperación por 10 nuevos. Los anteriores dejan de servir. */
  async regenerateRecoveryCodes(userId: string): Promise<string[]> {
    const recoveryCodes = generateRecoveryCodes();
    await this.prisma.$transaction([
      this.prisma.recoveryCode.deleteMany({ where: { userId } }),
      this.prisma.recoveryCode.createMany({
        data: recoveryCodes.map((c) => ({ userId, codeHash: hashRecoveryCode(c) })),
      }),
    ]);
    return recoveryCodes; // en la BD solo quedan los hashes
  }

  remainingRecoveryCodes(userId: string): Promise<number> {
    return this.prisma.recoveryCode.count({ where: { userId, usedAt: null } });
  }

  /**
   * Cambiar de app autenticadora, paso 1: genera un secreto NUEVO y lo guarda como pendiente.
   * El secreto actual sigue funcionando hasta que se confirme el nuevo (si el usuario
   * abandona a medias, no queda bloqueado fuera de su cuenta).
   */
  async startReplace(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const secret = generateSecret();
    await this.prisma.user.update({
      where: { id: userId },
      data: { mfaPendingSecretEnc: this.crypto.encrypt(secret, userId) },
    });
    const uri = generateURI({ issuer: ISSUER, label: user.email, secret });
    return { qrDataUrl: await QRCode.toDataURL(uri), manualKey: secret };
  }

  /** Cambiar de app, paso 2: un código de la app NUEVA confirma el cambio. */
  async confirmReplace(session: ActiveSession, code: string): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: session.userId } });
    if (!user.mfaPendingSecretEnc) throw new BadRequestException('Primero genera el nuevo código QR');

    await this.assertNotLocked(user);

    // Es otro secreto: el "último paso usado" del secreto viejo no aplica aquí.
    const timeStep = await this.matchStep(this.crypto.decrypt(user.mfaPendingSecretEnc, user.id), code);
    if (timeStep === null) return this.failAttempt(session, 'replace');

    // Solo se reemplaza si el pendiente sigue siendo el mismo que se verificó (evita carreras).
    const { count } = await this.prisma.user.updateMany({
      where: { id: user.id, mfaPendingSecretEnc: user.mfaPendingSecretEnc },
      data: { mfaSecretEnc: user.mfaPendingSecretEnc, mfaPendingSecretEnc: null, mfaLastUsedStep: timeStep },
    });
    if (count !== 1) throw new ConflictException('El cambio ya no es válido, vuelve a empezar');
    await this.clearUserFailures(user.id);
  }

  /** Segundo paso del login: código de la app autenticadora. */
  async verify(session: ActiveSession, code: string): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: session.userId } });
    await this.assertNotLocked(user);
    if (!user.mfaEnabled || !(await this.consumeTotp(user, code))) {
      await this.failAttempt(session, 'totp');
    }
    await this.audit.record({ type: 'MFA_LOGIN_OK', outcome: 'SUCCESS', userId: user.id });
  }

  /** Segundo paso del login con un código de recuperación. Cada código sirve UNA vez. */
  async useRecoveryCode(session: ActiveSession, code: string): Promise<number> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: session.userId } });
    await this.assertNotLocked(user);

    if (!(await this.consumeRecoveryCode(user.id, code))) await this.failAttempt(session, 'recovery');

    await this.clearUserFailures(user.id);
    const remaining = await this.prisma.recoveryCode.count({ where: { userId: user.id, usedAt: null } });
    await this.audit.record({
      type: 'RECOVERY_CODE_USED',
      outcome: 'SUCCESS',
      userId: user.id,
      metadata: { remainingRecoveryCodes: remaining },
    });
    return remaining;
  }

  /**
   * Consume un código de recuperación. Se marca como usado en una sola operación atómica
   * (WHERE usedAt IS NULL): si llegan dos peticiones a la vez con el mismo código, solo una lo consigue.
   */
  async consumeRecoveryCode(userId: string, code: string): Promise<boolean> {
    const { count } = await this.prisma.recoveryCode.updateMany({
      where: { userId, codeHash: hashRecoveryCode(code), usedAt: null },
      data: { usedAt: new Date() },
    });
    return count === 1;
  }

  /**
   * Verifica un código TOTP y lo "consume": el mismo código no se puede usar dos veces
   * (alguien que lo vea por encima del hombro o lo intercepte no puede reutilizarlo).
   */
  async consumeTotp(user: User, code: string): Promise<boolean> {
    if (!user.mfaSecretEnc) return false;
    const secret = this.crypto.decrypt(user.mfaSecretEnc, user.id);

    // afterTimeStep: rechaza pasos ya usados.
    const timeStep = await this.matchStep(secret, code, user.mfaLastUsedStep ?? undefined);
    if (timeStep === null) return false;

    // Guardar el paso usado de forma atómica: con dos peticiones simultáneas, solo una gana.
    const { count } = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        OR: [{ mfaLastUsedStep: null }, { mfaLastUsedStep: { lt: timeStep } }],
      },
      data: { mfaLastUsedStep: timeStep },
    });
    if (count !== 1) return false;
    await this.clearUserFailures(user.id);
    return true;
  }

  /** Devuelve el paso TOTP en el que coincide el código, o null si no coincide. */
  private async matchStep(secret: string, code: string, afterTimeStep?: number): Promise<number | null> {
    const result = await verify({
      secret,
      token: code,
      epochTolerance: 30, // acepta el código anterior y el siguiente (relojes desfasados ±30 s)
      afterTimeStep,
    }).catch(() => ({ valid: false as const }));
    // El tipo de verify() incluye también HOTP, que no trae timeStep: se exige que exista.
    if (!result.valid || !('timeStep' in result)) return null;
    return result.timeStep;
  }

  /**
   * Rechaza (429) si la cuenta superó el límite de fallos de código. Se llama ANTES de comprobar
   * el código: mientras la cuenta está bloqueada, ni el código correcto sirve (si no, no frenaría nada).
   * Los intentos hechos durante el bloqueo no lo alargan: un atacante no puede mantenerla bloqueada.
   */
  async assertNotLocked(user: Pick<User, 'id' | 'mfaFailedCount' | 'mfaLastFailureAt'>): Promise<void> {
    if (user.mfaFailedCount < MAX_USER_FAILURES || !user.mfaLastFailureAt) return;
    const waitMs = user.mfaLastFailureAt.getTime() + USER_LOCK_MS - Date.now();
    if (waitMs <= 0) return;

    await this.audit.record({ type: 'MFA_LOCKED', outcome: 'FAILURE', userId: user.id, metadata: { duringLock: true } });
    throw new HttpException(
      `Demasiados códigos incorrectos en esta cuenta. Inténtalo en ${Math.ceil(waitMs / 60_000)} min.`,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /** Suma un fallo al contador de la CUENTA. Devuelve true si con este fallo queda bloqueada. */
  async registerUserFailure(userId: string): Promise<boolean> {
    // Ventana deslizante: si el último fallo es viejo, se empieza de cero.
    await this.prisma.user.updateMany({
      where: { id: userId, mfaLastFailureAt: { lt: new Date(Date.now() - USER_LOCK_MS) } },
      data: { mfaFailedCount: 0 },
    });
    // Incremento atómico en la BD: peticiones simultáneas no pisan el contador.
    const { mfaFailedCount } = await this.prisma.user.update({
      where: { id: userId },
      data: { mfaFailedCount: { increment: 1 }, mfaLastFailureAt: new Date() },
      select: { mfaFailedCount: true },
    });
    return mfaFailedCount >= MAX_USER_FAILURES;
  }

  /** Un código correcto borra los fallos acumulados de la cuenta. */
  async clearUserFailures(userId: string): Promise<void> {
    await this.prisma.user.updateMany({
      where: { id: userId, mfaFailedCount: { gt: 0 } },
      data: { mfaFailedCount: 0, mfaLastFailureAt: null },
    });
  }

  /**
   * Cuenta un intento fallido, en la sesión y en la cuenta. Se destruye la sesión (hay que volver a
   * poner la contraseña) al agotar sus 5 intentos o al bloquearse la cuenta.
   */
  async failAttempt(session: ActiveSession, method: MfaMethod, message = 'Código inválido'): Promise<never> {
    const attempts = await this.sessions.registerFailedMfaAttempt(session.id);
    const accountLocked = await this.registerUserFailure(session.userId);

    await this.audit.record({
      type: 'MFA_FAILURE',
      outcome: 'FAILURE',
      userId: session.userId,
      metadata: { method, sessionAttempts: attempts },
    });
    if (accountLocked) {
      await this.audit.record({ type: 'MFA_LOCKED', outcome: 'FAILURE', userId: session.userId, metadata: { duringLock: false } });
    }

    if (accountLocked || attempts >= MAX_ATTEMPTS) {
      await this.sessions.destroyById(session.id);
      throw new UnauthorizedException('Demasiados intentos. Inicia sesión de nuevo.');
    }
    throw new UnauthorizedException(message);
  }
}
