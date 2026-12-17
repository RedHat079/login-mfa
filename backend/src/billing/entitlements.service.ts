import { HttpException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  decideEntitlement,
  periodStart,
  planFeatures,
  seatLimit,
  type BillingCapability,
  type EntitlementDecision,
  type PlanLimits,
  type SubscriptionState,
} from './entitlements.js';

/** Un plan y la suscripción de una empresa, tal como los necesita la política. */
type Loaded = { plan: PlanLimits; subscription: SubscriptionState; currency: string };

const conflict = (message: string, code: string) => new HttpException({ message, code }, 409);

/**
 * El ÚNICO sitio que responde "¿esta empresa puede hacer X?". Lo consultan las invitaciones, las campañas
 * y las pantallas: nadie hace cuentas por su lado.
 *
 * Los errores que devuelve son avisos que la persona necesita para entender qué pasa (como "confirma tu
 * identidad"), no violaciones de seguridad: por eso no se auditan.
 */
@Injectable()
export class EntitlementsService {
  constructor(private readonly prisma: PrismaService) {}

  /** El plan y la suscripción de la empresa. Null si todavía no tiene plan asignado. */
  async load(orgId: string): Promise<Loaded | null> {
    const row = await this.prisma.subscription.findUnique({ where: { orgId }, include: { plan: true } });
    if (!row) return null;
    return {
      plan: {
        code: row.plan.code,
        name: row.plan.name,
        priceCentsPerSeat: row.plan.priceCentsPerSeat,
        minSeats: row.plan.minSeats,
        minChargeCents: row.plan.minChargeCents,
        maxSeats: row.plan.maxSeats,
        seatOveragePercent: row.plan.seatOveragePercent,
        campaignsPerMonth: row.plan.campaignsPerMonth,
        trialDays: row.plan.trialDays,
        features: row.plan.features,
        sellable: row.plan.sellable,
      },
      subscription: {
        status: row.status,
        seatsPurchased: row.seatsPurchased,
        startedAt: row.startedAt,
        trialEndsAt: row.trialEndsAt,
        currentPeriodEnd: row.currentPeriodEnd,
      },
      currency: row.currency,
    };
  }

  /**
   * Puestos ocupados: miembros activos + invitaciones vivas (una invitación ya reserva su sitio).
   * Quien está de baja (fase 6) NO ocupa puesto: esa es la razón de ser de la baja reversible.
   */
  async seatsUsed(orgId: string, now = new Date()): Promise<number> {
    const [members, invitations] = await Promise.all([
      this.prisma.membership.count({ where: { orgId, archivedAt: null } }),
      this.prisma.orgInvitation.count({ where: { orgId, usedAt: null, revokedAt: null, expiresAt: { gt: now } } }),
    ]);
    return members + invitations;
  }

  /** Lo mismo para varias empresas a la vez (la lista de la plataforma, sin una consulta por fila). */
  async seatsUsedBulk(orgIds: string[], now = new Date()): Promise<Map<string, number>> {
    const used = new Map<string, number>(orgIds.map((id) => [id, 0]));
    if (orgIds.length === 0) return used;
    const [members, invitations] = await Promise.all([
      this.prisma.membership.groupBy({ by: ['orgId'], where: { orgId: { in: orgIds }, archivedAt: null }, _count: { _all: true } }),
      this.prisma.orgInvitation.groupBy({
        by: ['orgId'],
        where: { orgId: { in: orgIds }, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
        _count: { _all: true },
      }),
    ]);
    for (const row of [...members, ...invitations]) used.set(row.orgId, (used.get(row.orgId) ?? 0) + row._count._all);
    return used;
  }

  /** Campañas que cuentan para la cuota: las creadas en el periodo que no se cancelaron. */
  async campaignsInPeriod(orgId: string, since: Date): Promise<number> {
    return this.prisma.campaign.count({ where: { orgId, createdAt: { gte: since }, status: { not: 'CANCELLED' } } });
  }

  /**
   * ¿Puede la empresa hacer esto con su plan? Lanza el error adecuado si no.
   * Devuelve la decisión para que quien llama pueda pasar el aviso ("te queda 1 puesto") a la pantalla.
   */
  async assertCan(orgId: string, capability: BillingCapability, now = new Date()): Promise<EntitlementDecision> {
    const loaded = await this.load(orgId);
    const decision = decideEntitlement({
      plan: loaded?.plan ?? null,
      subscription: loaded?.subscription ?? null,
      capability,
      seatsUsed: capability === 'member:invite' ? await this.seatsUsed(orgId, now) : 0,
      campaignsInPeriod:
        capability === 'campaign:create' && loaded ? await this.campaignsInPeriod(orgId, periodStart(loaded.subscription, now)) : 0,
      now,
    });
    if (decision.allowed) return decision;

    switch (decision.reason) {
      case 'no-plan':
        throw conflict('Tu empresa todavía no tiene un plan asignado. Escríbenos para activarlo.', 'NO_PLAN');
      case 'trial-expired':
        throw conflict('Tu periodo de prueba terminó. Escríbenos para contratar un plan.', 'TRIAL_EXPIRED');
      case 'subscription-inactive':
        throw conflict('Tu suscripción no está activa. Escríbenos para reactivarla.', 'SUBSCRIPTION_INACTIVE');
      case 'seats-exhausted':
        throw conflict(
          `Tu plan cubre ${decision.limit} ${decision.limit === 1 ? 'persona' : 'personas'} y ya están ocupadas (incluidas las invitaciones sin aceptar). Amplía tu plan o retira alguna invitación.`,
          'SEATS_EXHAUSTED',
        );
      case 'campaign-quota':
        throw conflict(
          `Tu plan permite ${decision.limit} ${decision.limit === 1 ? 'campaña' : 'campañas'} por periodo y ya ${decision.limit === 1 ? 'la usaste' : 'las usaste'}.`,
          'CAMPAIGN_QUOTA',
        );
      default:
        throw conflict('Tu plan no incluye esta acción.', 'NOT_IN_PLAN');
    }
  }

  /** Resumen del plan para las pantallas (la empresa lo ve de solo lectura; la plataforma, en su panel). */
  async summary(orgId: string, now = new Date()) {
    const loaded = await this.load(orgId);
    if (!loaded) return null;
    const { plan, subscription, currency } = loaded;
    const limit = seatLimit(plan, subscription);
    const used = await this.seatsUsed(orgId, now);
    const since = periodStart(subscription, now);
    return {
      planCode: plan.code,
      planName: plan.name,
      status: subscription.status,
      priceCentsPerSeat: plan.priceCentsPerSeat,
      minChargeCents: plan.minChargeCents,
      currency,
      seatsPurchased: subscription.seatsPurchased,
      seatsUsed: used,
      /** Lo que de verdad cabe todavía (lo contratado más el margen, sin pasar del tope del plan). */
      seatsLimit: limit,
      seatsAvailable: Math.max(0, limit - used),
      seatsFull: used >= subscription.seatsPurchased,
      startedAt: subscription.startedAt,
      trialEndsAt: subscription.trialEndsAt,
      currentPeriodEnd: subscription.currentPeriodEnd,
      campaignsPerMonth: plan.campaignsPerMonth,
      campaignsUsed: await this.campaignsInPeriod(orgId, since),
      periodStart: since,
      features: planFeatures(plan),
    };
  }
}
