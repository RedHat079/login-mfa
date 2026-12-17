import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { AuthzService } from '../authz/authz.service.js';
import type { Actor } from '../authz/policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { planFeatures } from './entitlements.js';
import { EntitlementsService } from './entitlements.service.js';
import type { UpdateSubscriptionDto } from './billing.dto.js';

const YEAR_MS = 365 * 24 * 60 * 60_000;

/**
 * Lo que la PLATAFORMA hace con las suscripciones: asignar plan, iniciar la prueba, cambiar puestos y fechas.
 * Nada de esto se cobra todavía (no hay pasarela ni facturas: eso es otra fase de la hoja de ruta).
 *
 * Dos registros por cada cambio, a propósito:
 *  - `SubscriptionEvent`: el historial comercial (valor anterior y nuevo). Solo se inserta.
 *  - `AuditEvent`: el rastro de seguridad (quién lo hizo), que la empresa también ve como "Plataforma".
 */
@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** El catálogo, para el desplegable del panel. Incluye los que todavía no se venden, marcados. */
  async plans() {
    const rows = await this.prisma.plan.findMany({ orderBy: { sortOrder: 'asc' } });
    return rows.map((p) => ({
      code: p.code,
      name: p.name,
      priceCentsPerSeat: p.priceCentsPerSeat,
      minSeats: p.minSeats,
      minChargeCents: p.minChargeCents,
      maxSeats: p.maxSeats,
      seatOveragePercent: p.seatOveragePercent,
      campaignsPerMonth: p.campaignsPerMonth,
      trialDays: p.trialDays,
      sellable: p.sellable,
      features: planFeatures(p),
    }));
  }

  /**
   * Prueba de 14 días al aprobar una empresa. Si ya tiene suscripción no se toca nada (por ejemplo, si la
   * plataforma le asignó un plan antes de aprobarla).
   */
  async startTrial(orgId: string, actorId: string | null): Promise<void> {
    if (await this.prisma.subscription.findUnique({ where: { orgId }, select: { id: true } })) return;
    const plan = await this.prisma.plan.findUnique({ where: { code: 'PRUEBA' } });
    if (!plan) return; // sin plan de prueba en el catálogo no se inventa nada: la plataforma lo asignará a mano
    const trialEndsAt = plan.trialDays ? new Date(Date.now() + plan.trialDays * 24 * 60 * 60_000) : null;
    const seats = plan.maxSeats ?? plan.minSeats;
    await this.prisma.subscription.create({
      data: {
        orgId,
        planId: plan.id,
        status: 'TRIALING',
        seatsPurchased: seats,
        priceCentsPerSeat: plan.priceCentsPerSeat,
        minChargeCents: plan.minChargeCents,
        trialEndsAt,
      },
    });
    await this.prisma.subscriptionEvent.create({
      data: {
        orgId,
        actorId,
        action: 'TRIAL_STARTED',
        after: {
          planCode: plan.code,
          status: 'TRIALING',
          seatsPurchased: seats,
          priceCentsPerSeat: plan.priceCentsPerSeat,
          trialEndsAt: trialEndsAt?.toISOString() ?? null,
        },
      },
    });
  }

  /** Fecha válida: ni absurdamente vieja ni a más de cinco años vista (evita dedazos como el año 2226). */
  private parseDate(value: string, field: string): Date {
    const date = new Date(value);
    const now = Date.now();
    if (Number.isNaN(date.getTime()) || date.getTime() < now - YEAR_MS || date.getTime() > now + 5 * YEAR_MS) {
      throw new BadRequestException(`La fecha de ${field} no es válida (debe estar entre el año pasado y dentro de cinco años)`);
    }
    return date;
  }

  /**
   * Cambia la suscripción de una empresa. Exige el permiso `billing:manage` y confirmar la identidad
   * (los dos los comprueba la política, no este código).
   */
  async change(actor: Actor, sudoActive: boolean, orgId: string, dto: UpdateSubscriptionDto) {
    await this.authz.enforceRoute(actor, 'billing:manage', sudoActive);

    const org = await this.prisma.organization.findUnique({ where: { id: orgId }, select: { id: true, name: true } });
    if (!org) throw new NotFoundException('Organización no encontrada');

    const current = await this.prisma.subscription.findUnique({ where: { orgId }, include: { plan: true } });
    const plan = dto.planCode
      ? await this.prisma.plan.findUnique({ where: { code: dto.planCode } })
      : (current?.plan ?? null);
    if (!plan) throw new NotFoundException(dto.planCode ? 'Plan no encontrado' : 'Indica el plan que quieres asignar');

    const seats = dto.seatsPurchased ?? current?.seatsPurchased ?? plan.minSeats;
    if (seats < plan.minSeats) throw new BadRequestException(`El plan ${plan.name} necesita al menos ${plan.minSeats} puestos`);
    if (plan.maxSeats !== null && seats > plan.maxSeats) throw new BadRequestException(`El plan ${plan.name} admite como máximo ${plan.maxSeats} puestos`);

    const status = dto.status ?? current?.status ?? 'TRIALING';
    const planChanged = current?.planId !== plan.id;

    // Fechas: `undefined` deja la que había, `null` la vacía.
    const trialEndsAt =
      dto.trialEndsAt === undefined
        ? status === 'TRIALING' && !current?.trialEndsAt && plan.trialDays
          ? new Date(Date.now() + plan.trialDays * 24 * 60 * 60_000) // prueba recién empezada: se calcula sola
          : (current?.trialEndsAt ?? null)
        : dto.trialEndsAt === null
          ? null
          : this.parseDate(dto.trialEndsAt, 'fin de la prueba');
    const currentPeriodEnd =
      dto.currentPeriodEnd === undefined
        ? (current?.currentPeriodEnd ?? null)
        : dto.currentPeriodEnd === null
          ? null
          : this.parseDate(dto.currentPeriodEnd, 'vencimiento');

    // La nota se conserva si no viene en la petición; vacía borra la que hubiera.
    const note = dto.note === undefined ? (current?.note ?? null) : dto.note || null;
    const priceCentsPerSeat = planChanged ? plan.priceCentsPerSeat : (current?.priceCentsPerSeat ?? plan.priceCentsPerSeat);

    // Las dos fotos que guarda el historial: todo lo que una persona necesita para entender el cambio.
    const before = current
      ? {
          planCode: current.plan.code,
          status: current.status,
          seatsPurchased: current.seatsPurchased,
          priceCentsPerSeat: current.priceCentsPerSeat,
          trialEndsAt: current.trialEndsAt?.toISOString() ?? null,
          currentPeriodEnd: current.currentPeriodEnd?.toISOString() ?? null,
          note: current.note ?? null,
        }
      : null;
    const after = {
      planCode: plan.code,
      status,
      seatsPurchased: seats,
      priceCentsPerSeat,
      trialEndsAt: trialEndsAt?.toISOString() ?? null,
      currentPeriodEnd: currentPeriodEnd?.toISOString() ?? null,
      note,
    };
    const fields = before ? (Object.keys(after) as (keyof typeof after)[]).filter((k) => before[k] !== after[k]) : (Object.keys(after) as (keyof typeof after)[]);

    const data = {
      planId: plan.id,
      status,
      seatsPurchased: seats,
      trialEndsAt,
      currentPeriodEnd,
      cancelledAt: status === 'CANCELLED' ? (current?.cancelledAt ?? new Date()) : null,
      note,
      // El precio se vuelve a copiar del catálogo SOLO al cambiar de plan: dentro del mismo plan se respeta lo pactado.
      ...(planChanged && { priceCentsPerSeat: plan.priceCentsPerSeat, minChargeCents: plan.minChargeCents }),
    };

    await this.prisma.subscription.upsert({
      where: { orgId },
      update: data,
      create: {
        orgId,
        planId: plan.id,
        status,
        seatsPurchased: seats,
        priceCentsPerSeat: plan.priceCentsPerSeat,
        minChargeCents: plan.minChargeCents,
        trialEndsAt,
        currentPeriodEnd,
        ...(status === 'CANCELLED' && { cancelledAt: new Date() }),
        note,
      },
    });

    // El titular del cambio: lo más importante que se tocó. El detalle completo va en `before`/`after`.
    const action = !current
      ? 'PLAN_ASSIGNED'
      : planChanged
        ? 'PLAN_CHANGED'
        : fields.includes('status')
          ? 'STATUS_CHANGED'
          : fields.includes('seatsPurchased')
            ? 'SEATS_CHANGED'
            : fields.includes('trialEndsAt') || fields.includes('currentPeriodEnd')
              ? 'DATES_CHANGED'
              : fields.includes('note')
                ? 'NOTE_CHANGED'
                : 'NO_CHANGES';
    await this.prisma.subscriptionEvent.create({ data: { orgId, actorId: actor.id, action, before: before ?? undefined, after } });
    await this.audit.record({
      type: 'ORG_SUBSCRIPTION_CHANGED',
      outcome: 'SUCCESS',
      userId: actor.id,
      orgId,
      metadata: { action, planCode: plan.code, status, seatsPurchased: seats, ...(fields.length > 0 && { fields }) },
    });

    return (await this.entitlements.summary(orgId))!;
  }

  /** El historial de una empresa, lo más reciente primero. */
  async history(orgId: string) {
    const rows = await this.prisma.subscriptionEvent.findMany({ where: { orgId }, orderBy: { createdAt: 'desc' }, take: 100 });
    const ids = [...new Set(rows.map((r) => r.actorId).filter((id): id is string => !!id))];
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    const byId = new Map(users.map((u) => [u.id, u.name]));
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      action: r.action,
      actor: r.actorId ? (byId.get(r.actorId) ?? 'Cuenta eliminada') : 'Plataforma',
      before: r.before,
      after: r.after,
    }));
  }
}
