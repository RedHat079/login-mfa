import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service.js';
import { EntitlementsService } from '../../billing/entitlements.service.js';
import { OrgAuthzService, type OrgContext } from '../../org/org-authz.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MIN_GROUP } from '../../training/org-training.service.js';
import { findTemplate } from '../templates/catalog.js';
import { eligibleRecipients } from './audience.js';
import {
  DAY_MS,
  MAX_AUDIENCE,
  MAX_OPEN_CAMPAIGNS,
  MAX_START_DELAY_DAYS,
  MAX_WINDOW_HOURS,
  MIN_AUDIENCE,
  MIN_WINDOW_HOURS,
  spreadSchedule,
  totalsOf,
} from './rules.js';

const OPEN = ['PENDING_APPROVAL', 'APPROVED', 'PAUSED'] as const;
const err = (status: 'conflict' | 'bad', message: string, code: string) =>
  status === 'conflict' ? new ConflictException({ message, code }) : new BadRequestException({ message, code });

export type CreateCampaignInput = { name: string; templateId: string; startAt?: string; windowHours: number };

/**
 * Campañas de simulación vistas por la ORGANIZACIÓN. Reglas (docs/formacion-phishing.md, sección 7d):
 *  - Doble aprobación: quien prepara la campaña NO puede aprobarla; solo un administrador la aprueba, con identidad reciente.
 *  - Al aprobar se fijan los destinatarios (solo miembros con aviso vigente y correo de un dominio verificado) y se reparten
 *    los envíos al azar en la ventana elegida.
 *  - Frenar (pausar, cancelar, freno de emergencia) no pide confirmar identidad y funciona aunque la organización esté suspendida.
 *  - Con visibilidad «totales», menos de 3 personas no muestra cifras.
 */
@Injectable()
export class CampaignsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: OrgAuthzService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** Las campañas de mi organización, de la más reciente a la más antigua. */
  async list(userId: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'campaign:read', false);
    const rows = await this.prisma.campaign.findMany({
      where: { orgId: ctx.org.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { _count: { select: { targets: true } } },
    });
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      status: c.status,
      template: findTemplate(c.templateId)?.title ?? c.templateId,
      startAt: c.startAt,
      windowHours: c.windowHours,
      // Antes de aprobar no hay destinatarios fijados: se enseña la estimación.
      audience: c.status === 'PENDING_APPROVAL' ? c.estimatedAudience : c._count.targets,
      createdByMe: c.createdById === userId,
      createdAt: c.createdAt,
      finishedAt: c.finishedAt,
    }));
  }

  async create(userId: string, sudoActive: boolean, input: CreateCampaignInput) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'campaign:manage', sudoActive);

    const template = findTemplate(input.templateId);
    if (!template) throw new NotFoundException('Plantilla no encontrada');
    if (!Number.isInteger(input.windowHours) || input.windowHours < MIN_WINDOW_HOURS || input.windowHours > MAX_WINDOW_HOURS) {
      throw err('bad', `La ventana de envío debe ser de ${MIN_WINDOW_HOURS} a ${MAX_WINDOW_HOURS} horas`, 'WINDOW_INVALID');
    }
    const now = new Date();
    const startAt = input.startAt ? new Date(input.startAt) : now;
    // Se admite un margen de un minuto hacia atrás ("empezar ya" desde un formulario ya abierto).
    if (Number.isNaN(startAt.getTime()) || startAt.getTime() < now.getTime() - 60_000 || startAt.getTime() > now.getTime() + MAX_START_DELAY_DAYS * DAY_MS) {
      throw err('bad', `La fecha de inicio debe ser futura y de menos de ${MAX_START_DELAY_DAYS} días`, 'START_INVALID');
    }

    // Cuántas campañas cubre su plan en el periodo. Los topes de la plataforma (abajo) mandan igualmente.
    await this.entitlements.assertCan(ctx.org.id, 'campaign:create');

    const open = await this.prisma.campaign.count({ where: { orgId: ctx.org.id, status: { in: [...OPEN] } } });
    if (open >= MAX_OPEN_CAMPAIGNS) throw err('conflict', `Ya hay ${MAX_OPEN_CAMPAIGNS} campañas abiertas: termina o cancela alguna`, 'TOO_MANY_CAMPAIGNS');

    const estimated = (await eligibleRecipients(this.prisma, ctx.org, now)).length;
    if (estimated < MIN_AUDIENCE) {
      throw err('conflict', `Hacen falta al menos ${MIN_AUDIENCE} personas disponibles (con el aviso aceptado, correo de un dominio verificado y sin otra simulación reciente)`, 'NOT_ENOUGH_PEOPLE');
    }
    if (estimated > MAX_AUDIENCE) throw err('conflict', `Una campaña admite como máximo ${MAX_AUDIENCE} personas`, 'TOO_MANY_PEOPLE');

    const campaign = await this.prisma.campaign.create({
      data: {
        orgId: ctx.org.id,
        name: input.name.trim(),
        templateId: template.id,
        templateVersion: template.version,
        startAt,
        windowHours: input.windowHours,
        estimatedAudience: estimated,
        createdById: userId,
      },
    });
    await this.audit.record({ type: 'CAMPAIGN_CREATED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { campaignId: campaign.id, templateId: template.id, windowHours: input.windowHours, estimated } });
    return { id: campaign.id };
  }

  /** Aprueba: la persona que la preparó NO puede. Fija destinatarios y reparte los envíos. */
  async approve(userId: string, sudoActive: boolean, id: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'campaign:approve', sudoActive);
    const campaign = await this.mine(ctx, id);
    if (campaign.createdById === userId) {
      throw new ForbiddenException({ message: 'La campaña debe aprobarla otra persona distinta de quien la preparó', code: 'SECOND_PERSON_REQUIRED' });
    }
    if (campaign.status !== 'PENDING_APPROVAL') throw err('conflict', 'La campaña ya no está pendiente de aprobación', 'NOT_PENDING');
    if (!findTemplate(campaign.templateId) || findTemplate(campaign.templateId)!.version !== campaign.templateVersion) {
      throw err('conflict', 'La plantilla cambió desde que se preparó: prepara la campaña de nuevo', 'TEMPLATE_CHANGED');
    }

    const now = new Date();
    const count = await this.prisma.$transaction(async (tx) => {
      // Reclamo atómico: si dos administradores aprueban a la vez, solo uno pasa.
      const claimed = await tx.campaign.updateMany({
        where: { id, orgId: ctx.org.id, status: 'PENDING_APPROVAL' },
        data: { status: 'APPROVED', approvedById: userId, approvedAt: now },
      });
      if (claimed.count !== 1) throw err('conflict', 'La campaña ya no está pendiente de aprobación', 'NOT_PENDING');

      const people = await eligibleRecipients(tx, ctx.org, now);
      if (people.length < MIN_AUDIENCE) throw err('conflict', `Ahora hay menos de ${MIN_AUDIENCE} personas disponibles`, 'NOT_ENOUGH_PEOPLE');
      if (people.length > MAX_AUDIENCE) throw err('conflict', `Una campaña admite como máximo ${MAX_AUDIENCE} personas`, 'TOO_MANY_PEOPLE');

      const start = new Date(Math.max(campaign.startAt.getTime(), now.getTime()));
      const dates = spreadSchedule(people.length, start, campaign.windowHours);
      // Se mezclan las personas: el orden de llegada no debe seguir el orden de alta.
      const shuffled = [...people].sort(() => Math.random() - 0.5);
      await tx.campaignTarget.createMany({ data: shuffled.map((p, i) => ({ campaignId: id, userId: p.userId, scheduledAt: dates[i]! })) });
      return people.length;
    });
    await this.audit.record({ type: 'CAMPAIGN_APPROVED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { campaignId: id, audience: count } });
  }

  /** Cancelar (o rechazar si aún estaba pendiente): detiene lo que falte por enviar. Frenar no pide confirmar identidad. */
  async cancel(userId: string, id: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'campaign:stop', false);
    const campaign = await this.mine(ctx, id);
    if (!(OPEN as readonly string[]).includes(campaign.status)) throw err('conflict', 'La campaña ya terminó', 'NOT_OPEN');
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.campaign.updateMany({ where: { id, orgId: ctx.org.id, status: { in: [...OPEN] } }, data: { status: 'CANCELLED', finishedAt: new Date() } });
      if (r.count !== 1) throw err('conflict', 'La campaña ya terminó', 'NOT_OPEN');
      await tx.campaignTarget.updateMany({ where: { campaignId: id, status: 'SCHEDULED' }, data: { status: 'SKIPPED', skipReason: 'cancelled' } });
    });
    await this.audit.record({ type: 'CAMPAIGN_CANCELLED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { campaignId: id, was: campaign.status } });
  }

  async pause(userId: string, id: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'campaign:stop', false);
    await this.mine(ctx, id);
    const r = await this.prisma.campaign.updateMany({ where: { id, orgId: ctx.org.id, status: 'APPROVED' }, data: { status: 'PAUSED' } });
    if (r.count !== 1) throw err('conflict', 'Solo se puede pausar una campaña en marcha', 'NOT_RUNNING');
    await this.audit.record({ type: 'CAMPAIGN_PAUSED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { campaignId: id } });
  }

  async resume(userId: string, sudoActive: boolean, id: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'campaign:manage', sudoActive);
    await this.mine(ctx, id);
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.campaign.updateMany({ where: { id, orgId: ctx.org.id, status: 'PAUSED' }, data: { status: 'APPROVED' } });
      if (r.count !== 1) throw err('conflict', 'Solo se puede reanudar una campaña en pausa', 'NOT_PAUSED');
      // Lo que venció durante la pausa NO sale de golpe: se vuelve a repartir en la próxima hora.
      await tx.$executeRaw`UPDATE "CampaignTarget" SET "scheduledAt" = now() + random() * interval '60 minutes' WHERE "campaignId" = ${id}::uuid AND status = 'SCHEDULED' AND "scheduledAt" < now()`;
    });
    await this.audit.record({ type: 'CAMPAIGN_RESUMED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { campaignId: id } });
  }

  /** Freno de emergencia: pausa TODAS las campañas en marcha de la organización de una vez. */
  async emergencyStop(userId: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'campaign:stop', false);
    const r = await this.prisma.campaign.updateMany({ where: { orgId: ctx.org.id, status: 'APPROVED' }, data: { status: 'PAUSED' } });
    await this.audit.record({ type: 'CAMPAIGN_EMERGENCY_STOP', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { paused: r.count } });
    return { paused: r.count };
  }

  /** Resultados de una campaña. Lo que sale depende de la visibilidad de la organización; cada consulta queda auditada. */
  async results(userId: string, id: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'campaign:read', false);
    const campaign = await this.mine(ctx, id);
    const targets = await this.prisma.campaignTarget.findMany({
      where: { campaignId: id },
      include: { user: { select: { name: true, membership: { select: { orgId: true, noticeRevision: true } } } } },
      orderBy: { scheduledAt: 'asc' },
    });
    // Solo cuentan quienes siguen en la organización con el aviso al día; las demás personas se cuentan aparte, sin datos.
    const counted = targets.filter((t) => t.user.membership?.orgId === ctx.org.id && t.user.membership.noticeRevision === ctx.org.noticeRevision);
    const named = ctx.org.resultsVisibility === 'NAMED';
    const hidden = !named && counted.length < MIN_GROUP;

    await this.audit.record({ type: 'ORG_REPORT_READ', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { campaignId: id, named, kind: 'campaign' } });

    return {
      campaign: {
        id: campaign.id,
        name: campaign.name,
        status: campaign.status,
        template: findTemplate(campaign.templateId)?.title ?? campaign.templateId,
        startAt: campaign.startAt,
        windowHours: campaign.windowHours,
      },
      visibility: ctx.org.resultsVisibility,
      hidden,
      withoutNotice: targets.length - counted.length,
      totals: hidden ? null : totalsOf(counted),
      people: named
        ? counted.map((t) => ({
            name: t.user.name,
            status: t.status,
            sentAt: t.sentAt,
            clicked: !!t.clickedAt,
            reported: !!t.reportedAt,
          }))
        : null,
    };
  }


  /** La campaña de MI organización, o 404 (igual que una que no existe o es de otra organización). */
  private async mine(ctx: OrgContext, id: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new NotFoundException('Campaña no encontrada');
    const campaign = await this.prisma.campaign.findFirst({ where: { id, orgId: ctx.org.id } });
    if (!campaign) throw new NotFoundException('Campaña no encontrada');
    return campaign;
  }
}
