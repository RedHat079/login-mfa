import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../../mail/mail.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { findTemplate } from '../templates/catalog.js';
import { renderTemplate } from '../templates/render.js';
import { skipReasonFor, type SkipReason } from './audience.js';
import { DAY_MS, HOUR_MS, MAX_SENDS_PER_ORG_PER_DAY, MAX_SENDS_PER_TICK, SENDING_TIMEOUT_MS, firstNameOf } from './rules.js';
import { hashToken, newToken } from './token.js';

const TICK_MS = 15_000;

type Claimed = { id: string; token: string; userId: string; campaignId: string; orgId: string; templateId: string; templateVersion: number };

/**
 * Envía los correos de las campañas a su hora. Una vuelta cada 15 segundos (y se puede lanzar a mano en las pruebas).
 *
 *  - Interruptor global: SIMULATIONS_ENABLED=false detiene todos los envíos de la plataforma (hay que reiniciar).
 *  - Solo envía campañas APPROVED de organizaciones ACTIVE; pausar o suspender frena en la siguiente vuelta.
 *  - Reclama las filas con FOR UPDATE SKIP LOCKED: aunque haya dos copias del servidor, cada correo sale una sola vez.
 *  - Un correo que falla NO se reintenta (podría duplicarse): queda FAILED.
 *  - Justo antes de enviar vuelve a comprobar que la persona sigue pudiendo recibirlo (audience.ts).
 *  - Tope duro por organización: MAX_SENDS_PER_ORG_PER_DAY correos cada 24 horas.
 */
@Injectable()
export class CampaignSenderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CampaignSenderService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  private get enabled(): boolean {
    return this.config.get<string>('SIMULATIONS_ENABLED') !== 'false';
  }

  /** Tope de correos por organización cada 24 h. Se puede BAJAR con SIMULATIONS_DAILY_CAP, nunca subir por encima del máximo. */
  private get dailyCap(): number {
    const value = Number(this.config.get<string>('SIMULATIONS_DAILY_CAP'));
    return Number.isInteger(value) && value >= 1 && value <= MAX_SENDS_PER_ORG_PER_DAY ? value : MAX_SENDS_PER_ORG_PER_DAY;
  }

  onModuleInit() {
    if (!this.enabled) {
      this.logger.warn('SIMULATIONS_ENABLED=false: no se enviará ninguna simulación');
      return;
    }
    // En las pruebas el planificador no corre solo: cada prueba lanza `tick()` cuando quiere.
    if (process.env['NODE_ENV'] === 'test') return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Una vuelta: envía lo que toque y cierra las campañas que ya no tienen nada pendiente. Devuelve cuántos correos salieron.
   * `onlyOrgId` limita la vuelta a una organización: las pruebas lo usan para no tocar datos que no son suyos.
   */
  async tick(now = new Date(), onlyOrgId?: string): Promise<number> {
    if (!this.enabled || this.running) return 0;
    this.running = true;
    try {
      await this.failStuck(now);
      const claimed = await this.claim(now, onlyOrgId);
      let sent = 0;
      for (const c of claimed) if (await this.deliver(c)) sent += 1;
      await this.closeFinished(now, onlyOrgId);
      return sent;
    } catch (error) {
      this.logger.error('Fallo en el planificador de simulaciones', error instanceof Error ? error.message : String(error));
      return 0;
    } finally {
      this.running = false;
    }
  }

  /** Un "enviando" que lleva demasiado (el servidor se cayó a medias) se da por fallido: reintentarlo podría duplicarlo. */
  private async failStuck(now: Date) {
    await this.prisma.campaignTarget.updateMany({
      where: { status: 'SENDING', sentAt: { lt: new Date(now.getTime() - SENDING_TIMEOUT_MS) } },
      data: { status: 'FAILED', skipReason: 'timeout' },
    });
  }

  private async claim(now: Date, onlyOrgId?: string): Promise<Claimed[]> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; userId: string; campaignId: string; orgId: string; templateId: string; templateVersion: number }[]>`
        SELECT t.id, t."userId", t."campaignId", c."orgId", c."templateId", c."templateVersion"
        FROM "CampaignTarget" t
        JOIN "Campaign" c ON c.id = t."campaignId"
        JOIN "Organization" o ON o.id = c."orgId"
        WHERE t.status = 'SCHEDULED' AND t."scheduledAt" <= ${now} AND c.status = 'APPROVED' AND o.status = 'ACTIVE'
          AND (${onlyOrgId ?? null}::uuid IS NULL OR c."orgId" = ${onlyOrgId ?? null}::uuid)
        ORDER BY t."scheduledAt"
        LIMIT ${MAX_SENDS_PER_TICK}
        FOR UPDATE OF t SKIP LOCKED`;
      if (rows.length === 0) return [];

      // Tope diario por organización (suma de todas sus campañas). Lo que no cabe se aplaza una hora.
      const used = new Map<string, number>();
      for (const orgId of new Set(rows.map((r) => r.orgId))) {
        used.set(orgId, await tx.campaignTarget.count({ where: { campaign: { orgId }, status: { in: ['SENDING', 'SENT'] }, sentAt: { gte: new Date(now.getTime() - DAY_MS) } } }));
      }
      const cap = this.dailyCap;
      const claimed: Claimed[] = [];
      const deferred: string[] = [];
      for (const r of rows) {
        const n = used.get(r.orgId) ?? 0;
        if (n >= cap) {
          deferred.push(r.id);
          continue;
        }
        used.set(r.orgId, n + 1);
        const token = newToken();
        await tx.campaignTarget.update({ where: { id: r.id }, data: { status: 'SENDING', sentAt: now, tokenHash: hashToken(token) } });
        claimed.push({ ...r, token });
      }
      if (deferred.length > 0) await tx.campaignTarget.updateMany({ where: { id: { in: deferred } }, data: { scheduledAt: new Date(now.getTime() + HOUR_MS) } });
      return claimed;
    });
  }

  private async skip(c: Claimed, reason: SkipReason | 'cancelled') {
    await this.prisma.campaignTarget.updateMany({ where: { id: c.id, status: 'SENDING' }, data: { status: 'SKIPPED', skipReason: reason, tokenHash: null, sentAt: null } });
  }

  private async deliver(c: Claimed): Promise<boolean> {
    const template = findTemplate(c.templateId);
    if (!template || template.version !== c.templateVersion) {
      await this.skip(c, 'template-gone');
      return false;
    }
    const reason = await skipReasonFor(this.prisma, c.userId, c.orgId);
    if (reason) {
      await this.skip(c, reason);
      return false;
    }
    // Se relee la campaña: si la pausaron o cancelaron entre el reclamo y el envío, no sale.
    const live = await this.prisma.campaign.findUnique({ where: { id: c.campaignId }, select: { status: true, org: { select: { name: true, status: true } } } });
    if (!live || live.status !== 'APPROVED' || live.org.status !== 'ACTIVE') {
      // Vuelve a la cola (si la reanudan, saldrá): no se pierde a nadie por una pausa.
      await this.prisma.campaignTarget.updateMany({ where: { id: c.id, status: 'SENDING' }, data: { status: 'SCHEDULED', tokenHash: null, sentAt: null } });
      return false;
    }
    const user = await this.prisma.user.findUnique({ where: { id: c.userId }, select: { email: true, name: true } });
    if (!user) {
      await this.skip(c, 'left-org');
      return false;
    }

    try {
      const origin = this.config.getOrThrow<string>('FRONTEND_ORIGIN');
      const local = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(origin);
      const mail = renderTemplate(template, {
        firstName: firstNameOf(user.name),
        orgName: live.org.name,
        link: `${origin}/s/${c.token}`,
        reportLink: `${origin}/r/${c.token}`,
        allowLocalHttp: local,
      });
      await this.mail.send({ to: user.email, subject: mail.subject, text: mail.text, html: mail.html, fromName: mail.from, headers: mail.headers });
      await this.prisma.campaignTarget.updateMany({ where: { id: c.id, status: 'SENDING' }, data: { status: 'SENT', sentAt: new Date() } });
      return true;
    } catch (error) {
      // Sin destinatario, contenido ni enlace en el log: el enlace del correo es un secreto.
      this.logger.error(`No se pudo enviar una simulación (campaña ${c.campaignId})`, error instanceof Error ? error.message : String(error));
      await this.prisma.campaignTarget.updateMany({ where: { id: c.id, status: 'SENDING' }, data: { status: 'FAILED', skipReason: 'send-error', tokenHash: null } });
      return false;
    }
  }

  /** Una campaña en marcha sin nada pendiente ha terminado. */
  private async closeFinished(now: Date, onlyOrgId?: string) {
    await this.prisma.$executeRaw`
      UPDATE "Campaign" c SET status = 'COMPLETED', "finishedAt" = ${now}
      WHERE c.status = 'APPROVED'
        AND (${onlyOrgId ?? null}::uuid IS NULL OR c."orgId" = ${onlyOrgId ?? null}::uuid)
        AND NOT EXISTS (SELECT 1 FROM "CampaignTarget" t WHERE t."campaignId" = c.id AND t.status IN ('SCHEDULED', 'SENDING'))`;
  }
}
