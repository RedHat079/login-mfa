import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { SessionStage } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

const MINUTE = 60_000;

// Duración máxima de cada etapa. Las etapas intermedias duran poco a propósito.
const MAX_AGE_MS: Record<SessionStage, number> = {
  MFA_SETUP: 15 * MINUTE,
  MFA_PENDING: 5 * MINUTE,
  AUTHENTICATED: 8 * 60 * MINUTE, // expiración absoluta
};
// Una sesión completa sin actividad durante 30 minutos expira.
const IDLE_TIMEOUT_MS = 30 * MINUTE;

export type ActiveSession = {
  id: string;
  userId: string;
  stage: SessionStage;
  mfaAttempts: number;
  sudoUntil: Date | null;
};

// "Modo sudo": tras confirmar contraseña + código, las acciones sensibles se permiten 5 minutos.
const SUDO_WINDOW_MS = 5 * MINUTE;

// Topes por usuario. Se separan a propósito: quien solo tiene la contraseña genera sesiones
// pendientes, y con su propio tope bajo no puede desalojar las sesiones completas del usuario real.
const MAX_PENDING_SESSIONS = 5; // MFA_SETUP + MFA_PENDING
const MAX_AUTHENTICATED_SESSIONS = 20;

export type ClientInfo = { ip?: string; userAgent?: string };

// Sesiones guardadas en la base de datos.
// La cookie lleva un token aleatorio; en la base de datos solo se guarda su SHA-256.
// Si alguien roba la base de datos, no puede usar esos hashes para entrar.
@Injectable()
export class SessionsService {
  constructor(private readonly prisma: PrismaService) {}

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /** Crea una sesión y devuelve el token que irá en la cookie (solo existe aquí y en el navegador). */
  async create(userId: string, stage: SessionStage, client: ClientInfo): Promise<string> {
    const token = randomBytes(32).toString('base64url'); // 256 bits: imposible de adivinar
    await this.prisma.session.create({
      data: {
        tokenHash: this.hash(token),
        userId,
        stage,
        expiresAt: new Date(Date.now() + MAX_AGE_MS[stage]),
        ip: client.ip?.slice(0, 64),
        userAgent: client.userAgent?.slice(0, 255),
      },
    });
    await this.enforceLimits(userId, stage);
    return token;
  }

  /** Si el usuario pasa el tope de su tipo de sesión, cierra las más antiguas. */
  private async enforceLimits(userId: string, stage: SessionStage): Promise<void> {
    const pending = stage !== 'AUTHENTICATED';
    const stageFilter = pending ? { not: 'AUTHENTICATED' as const } : { equals: 'AUTHENTICATED' as const };
    const excess = await this.prisma.session.findMany({
      where: { userId, stage: stageFilter },
      orderBy: pending ? { createdAt: 'desc' } : { lastSeenAt: 'desc' },
      skip: pending ? MAX_PENDING_SESSIONS : MAX_AUTHENTICATED_SESSIONS,
      select: { id: true },
    });
    if (excess.length > 0) {
      await this.prisma.session.deleteMany({ where: { id: { in: excess.map((s) => s.id) } } });
    }
  }

  /**
   * Borra las sesiones muertas (caducadas o inactivas). Sin esto solo se borrarían cuando alguien
   * intenta usarlas, y las abandonadas se acumularían para siempre.
   */
  async deleteStale(): Promise<number> {
    const now = Date.now();
    const { count } = await this.prisma.session.deleteMany({
      where: {
        OR: [
          { expiresAt: { lte: new Date(now) } },
          { stage: 'AUTHENTICATED', lastSeenAt: { lt: new Date(now - IDLE_TIMEOUT_MS) } },
        ],
      },
    });
    return count;
  }

  /** Devuelve la sesión si el token es válido y no ha expirado; si no, null. */
  async validate(token: string | undefined): Promise<ActiveSession | null> {
    if (!token) return null;

    const session = await this.prisma.session.findUnique({
      where: { tokenHash: this.hash(token) },
      include: { user: { select: { disabledAt: true } } },
    });
    if (!session) return null;

    // Una cuenta desactivada no tiene sesiones válidas, aunque una se hubiera colado en una carrera.
    if (session.user.disabledAt) {
      await this.prisma.session.deleteMany({ where: { id: session.id } });
      return null;
    }

    const now = Date.now();
    const idle = session.stage === 'AUTHENTICATED' && now - session.lastSeenAt.getTime() > IDLE_TIMEOUT_MS;
    if (session.expiresAt.getTime() <= now || idle) {
      await this.prisma.session.deleteMany({ where: { id: session.id } });
      return null;
    }

    // Registrar actividad (como mucho una escritura por minuto, para no cargar la BD).
    if (session.stage === 'AUTHENTICATED' && now - session.lastSeenAt.getTime() > MINUTE) {
      await this.prisma.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date() } });
    }

    return {
      id: session.id,
      userId: session.userId,
      stage: session.stage,
      mfaAttempts: session.mfaAttempts,
      sudoUntil: session.sudoUntil,
    };
  }

  /**
   * Sustituye la sesión actual (si hay) por una NUEVA con otro token.
   * Cambiar el token cada vez que cambia el nivel de acceso evita la "fijación de sesión":
   * un atacante que conociera el token viejo no hereda los privilegios nuevos.
   */
  async replace(oldToken: string | undefined, userId: string, stage: SessionStage, client: ClientInfo) {
    if (oldToken) await this.destroy(oldToken);
    return this.create(userId, stage, client);
  }

  /** Suma un intento fallido de MFA a la sesión y devuelve el total. */
  async registerFailedMfaAttempt(sessionId: string): Promise<number> {
    const session = await this.prisma.session.update({
      where: { id: sessionId },
      data: { mfaAttempts: { increment: 1 } }, // incremento atómico en la BD
      select: { mfaAttempts: true },
    });
    return session.mfaAttempts;
  }

  /** Activa el modo sudo en esta sesión y devuelve hasta cuándo dura. */
  async grantSudo(sessionId: string): Promise<Date> {
    const sudoUntil = new Date(Date.now() + SUDO_WINDOW_MS);
    // Confirmar la identidad también reinicia el contador de intentos fallidos.
    await this.prisma.session.update({ where: { id: sessionId }, data: { sudoUntil, mfaAttempts: 0 } });
    return sudoUntil;
  }

  /** Termina el modo sudo de la sesión: la siguiente acción sensible vuelve a pedir la confirmación. */
  async clearSudo(sessionId: string): Promise<void> {
    await this.prisma.session.updateMany({ where: { id: sessionId }, data: { sudoUntil: null } });
  }

  /** Sesiones vigentes del usuario (para la pantalla de seguridad). Nunca incluye el hash del token. */
  listForUser(userId: string) {
    return this.prisma.session.findMany({
      where: { userId, expiresAt: { gt: new Date() } },
      select: { id: true, stage: true, createdAt: true, lastSeenAt: true, ip: true, userAgent: true },
      orderBy: { lastSeenAt: 'desc' },
    });
  }

  /**
   * Cierra UNA sesión, solo si pertenece al usuario.
   * El "userId" en el WHERE evita IDOR: cambiar el id en la URL no permite cerrar sesiones ajenas.
   */
  async revokeForUser(userId: string, sessionId: string): Promise<boolean> {
    const { count } = await this.prisma.session.deleteMany({ where: { id: sessionId, userId } });
    return count === 1;
  }

  /** Cierra TODAS las sesiones de un usuario (la usan los administradores). Devuelve cuántas. */
  async revokeAll(userId: string): Promise<number> {
    const { count } = await this.prisma.session.deleteMany({ where: { userId } });
    return count;
  }

  /** Cierra todas las sesiones del usuario menos la actual. Devuelve cuántas cerró. */
  async revokeOthers(userId: string, currentSessionId: string): Promise<number> {
    const { count } = await this.prisma.session.deleteMany({ where: { userId, id: { not: currentSessionId } } });
    return count;
  }

  async destroyById(sessionId: string): Promise<void> {
    await this.prisma.session.deleteMany({ where: { id: sessionId } });
  }

  async destroy(token: string | undefined): Promise<void> {
    if (!token) return;
    await this.prisma.session.deleteMany({ where: { tokenHash: this.hash(token) } });
  }
}
