import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../mail/mail.service.js';
import { templates } from '../mail/templates.js';
import { PrismaService } from '../prisma/prisma.service.js';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const BATCH = 50;

/** Recuerda por correo, cada MFA_REMINDER_DAYS días (0 = nunca), activar el MFA a quien no lo tiene. */
@Injectable()
export class MfaReminderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MfaReminderService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if (this.config.get<string>('NODE_ENV') === 'test') return; // en los tests se llama a run() a mano
    this.timer = setInterval(() => void this.run(), HOUR);
    this.timer.unref();
    void this.run();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** `onlyEmailPrefix` limita el envío en los tests, que comparten base de datos. */
  async run(now = new Date(), onlyEmailPrefix?: string): Promise<number> {
    const days = Number(this.config.get<string>('MFA_REMINDER_DAYS') ?? 14);
    if (!(days > 0)) return 0;
    try {
      const due = {
        mfaEnabled: false,
        disabledAt: null,
        emailVerifiedAt: { not: null },
        createdAt: { lte: new Date(now.getTime() - DAY) }, // no el mismo día del registro
        OR: [{ mfaRemindedAt: null }, { mfaRemindedAt: { lte: new Date(now.getTime() - days * DAY) } }],
        ...(onlyEmailPrefix && { email: { startsWith: onlyEmailPrefix } }),
      };
      const users = await this.prisma.user.findMany({ where: due, take: BATCH, select: { id: true, email: true, name: true } });
      const url = `${this.config.getOrThrow<string>('FRONTEND_ORIGIN')}/settings/security`;
      let sent = 0;
      for (const user of users) {
        // Se marca antes de enviar y solo si sigue pendiente: con dos instancias no sale dos veces.
        const { count } = await this.prisma.user.updateMany({ where: { ...due, id: user.id }, data: { mfaRemindedAt: now } });
        if (count !== 1) continue;
        this.mail.queue(templates.mfaReminder(user.email, user.name, url));
        sent++;
      }
      return sent;
    } catch (error) {
      this.logger.error('Falló el recordatorio de MFA', error instanceof Error ? error.stack : String(error));
      return 0;
    }
  }
}
