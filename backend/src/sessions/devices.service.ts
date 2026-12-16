import { Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { AuditService } from '../audit/audit.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { MailService } from '../mail/mail.service.js';
import { templates } from '../mail/templates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DEVICE_COOKIE_MAX_AGE_MS } from './device-cookie.js';
import type { ClientInfo } from './sessions.service.js';

const MAX_DEVICES_PER_USER = 30;

export type DeviceCheck = { token: string; isNew: boolean };

/**
 * Detecta inicios de sesión desde un navegador que la cuenta no conocía y avisa al dueño por correo.
 * Es una defensa contra el robo de credenciales: aunque el atacante tenga contraseña y código MFA,
 * no tiene la cookie de dispositivo, así que su primer acceso salta.
 */
@Injectable()
export class DevicesService {
  private readonly logger = new Logger(DevicesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /**
   * Registra el navegador y dice si era nuevo. Si el navegador ya traía un token (por ejemplo, porque otra
   * cuenta ya inició sesión desde él) se reutiliza; si no, se crea uno.
   */
  async recognize(userId: string, presented: string | undefined, client: ClientInfo): Promise<DeviceCheck> {
    const token = presented ?? randomBytes(32).toString('base64url');
    const tokenHash = this.hash(token);

    const seen = await this.prisma.knownDevice.updateMany({
      where: { userId, tokenHash },
      // Se actualiza también la IP y el navegador: la lista de Ajustes enseña el último acceso, no el primero.
      data: { lastSeenAt: new Date(), ip: client.ip?.slice(0, 64), userAgent: client.userAgent?.slice(0, 255) },
    });
    if (seen.count > 0) return { token, isNew: false };

    try {
      await this.prisma.knownDevice.create({
        data: { userId, tokenHash, ip: client.ip?.slice(0, 64), userAgent: client.userAgent?.slice(0, 255) },
      });
    } catch (error) {
      // Dos inicios simultáneos desde el mismo navegador: el otro ya lo registró, no es nuevo.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return { token, isNew: false };
      throw error;
    }
    await this.enforceLimit(userId);
    return { token, isNew: true };
  }

  /** Avisa al dueño: correo + evento de auditoría. */
  async alert(userId: string, client: ClientInfo, via: 'password' | 'totp' | 'recovery'): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true, name: true } });
    if (!user) return;
    await this.audit.record({ type: 'NEW_DEVICE_LOGIN', outcome: 'SUCCESS', userId, metadata: { via } });
    this.mail.queue(templates.newDeviceLogin(user.email, user.name, new Date(), client.ip, client.userAgent?.slice(0, 120), via === 'recovery'));
  }

  /**
   * Punto único de uso desde el login. Nunca rompe el inicio de sesión: si falla el aviso, queda en el log.
   * `alert=false` es la activación del MFA: es el primer acceso de la cuenta (o su reinicio), no hay nada que comparar.
   */
  async onLogin(userId: string, presented: string | undefined, client: ClientInfo, opts: { alert: false } | { alert: true; via: 'password' | 'totp' | 'recovery' }): Promise<string> {
    try {
      const { token, isNew } = await this.recognize(userId, presented, client);
      if (isNew && opts.alert) await this.alert(userId, client, opts.via);
      return token;
    } catch (error) {
      this.logger.error('Falló la detección de dispositivo nuevo', error instanceof Error ? error.stack : String(error));
      return presented ?? randomBytes(32).toString('base64url');
    }
  }

  /** Dispositivos de la cuenta para Ajustes (más recientes primero). `current` marca el navegador desde el que se pide. */
  async list(userId: string, currentToken: string | undefined) {
    const rows = await this.prisma.knownDevice.findMany({
      where: { userId },
      orderBy: { lastSeenAt: 'desc' },
      select: { id: true, tokenHash: true, createdAt: true, lastSeenAt: true, ip: true, userAgent: true },
    });
    const currentHash = currentToken ? this.hash(currentToken) : undefined;
    // El hash del token no sale de aquí: solo se usa para saber cuál es el actual.
    return rows.map(({ tokenHash, ...device }) => ({ ...device, current: tokenHash === currentHash }));
  }

  /** Olvida un dispositivo de ESTA cuenta. false si no existe o es de otra (el controlador responde 404 en ambos casos). */
  async forget(userId: string, id: string): Promise<boolean> {
    const { count } = await this.prisma.knownDevice.deleteMany({ where: { id, userId } });
    return count > 0;
  }

  /** Olvida todos menos el actual. */
  async forgetOthers(userId: string, currentToken: string | undefined): Promise<number> {
    const { count } = await this.prisma.knownDevice.deleteMany({
      where: { userId, ...(currentToken ? { tokenHash: { not: this.hash(currentToken) } } : {}) },
    });
    return count;
  }

  /** Si el usuario pasa el tope, olvida los menos usados. */
  private async enforceLimit(userId: string): Promise<void> {
    const excess = await this.prisma.knownDevice.findMany({
      where: { userId },
      orderBy: { lastSeenAt: 'desc' },
      skip: MAX_DEVICES_PER_USER,
      select: { id: true },
    });
    if (excess.length > 0) await this.prisma.knownDevice.deleteMany({ where: { id: { in: excess.map((d) => d.id) } } });
  }

  /** Borra los dispositivos que no se usan desde antes de que caducara su cookie. */
  async deleteStale(): Promise<number> {
    const { count } = await this.prisma.knownDevice.deleteMany({
      where: { lastSeenAt: { lt: new Date(Date.now() - DEVICE_COOKIE_MAX_AGE_MS) } },
    });
    return count;
  }
}
