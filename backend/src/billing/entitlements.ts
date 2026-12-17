// Derechos de cada plan: QUÉ puede hacer una empresa según lo que tiene contratado.
// Igual que authz/policy.ts y org/org-policy.ts, este archivo es PURO (sin base de datos ni HTTP): es el
// único punto de decisión, y por eso se puede probar entero, plan por plan y límite por límite.
//
// Importante: los permisos (quién eres) y los derechos (qué cubre tu plan) son cosas distintas y se
// comprueban las dos. Primero el permiso, después el plan. Los topes de la plataforma (simulation/campaigns/
// rules.ts: campañas abiertas, personas por campaña, correos al día) mandan siempre: un plan puede apretar
// más, nunca aflojar.

/** Funciones que un plan puede incluir. Lo que no figure en el plan se NIEGA (denegado por defecto). */
export const PLAN_FEATURES = ['groups', 'csvImport', 'trends', 'autoRetraining', 'sso', 'scim', 'api', 'auditExport', 'prioritySupport'] as const;
export type PlanFeature = (typeof PLAN_FEATURES)[number];

export const SUBSCRIPTION_STATUSES = ['TRIALING', 'ACTIVE', 'GRACE', 'SUSPENDED', 'CANCELLED'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** Lo que la fila `Plan` de la base de datos dice. Nada de esto está escrito en el código. */
export type PlanLimits = {
  code: string;
  name: string;
  priceCentsPerSeat: number;
  minSeats: number;
  minChargeCents: number;
  /** Tope duro de personas (null = sin tope). Manda sobre el margen. */
  maxSeats: number | null;
  /** Margen permitido por encima de lo contratado, en %. */
  seatOveragePercent: number;
  /** Campañas por periodo (null = sin límite, 0 = ninguna). */
  campaignsPerMonth: number | null;
  trialDays: number | null;
  /** Tal cual viene de la base de datos (JSON): se normaliza al leerlo. */
  features: unknown;
  sellable: boolean;
};

export type SubscriptionState = {
  status: SubscriptionStatus;
  seatsPurchased: number;
  startedAt: Date;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
};

/** Acciones que dependen del plan (no de los permisos). */
export type BillingCapability = 'member:invite' | 'campaign:create';

export type EntitlementReason =
  | 'allowed'
  | 'no-plan' // la empresa todavía no tiene plan asignado
  | 'trial-expired' // la prueba venció
  | 'subscription-inactive' // suspendida o dada de baja (fase 4 de la hoja de ruta)
  | 'seats-exhausted' // se pasó de los puestos contratados más el margen
  | 'campaign-quota' // ya usó las campañas del periodo
  | 'capability-not-in-plan'; // el plan no incluye esta acción (por ejemplo, campañas en el plan Personal)

export type EntitlementDecision = {
  allowed: boolean;
  reason: EntitlementReason;
  /** El tope que se aplicó (puestos o campañas), si lo hay. */
  limit?: number;
  /** Cuánto se lleva usado de ese tope. */
  used?: number;
  /** Para invitar: con esta persona se alcanza o se pasa lo contratado. Se avisa, pero se permite. */
  seatsFull?: boolean;
};

const deny = (reason: EntitlementReason, extra: Partial<EntitlementDecision> = {}): EntitlementDecision => ({ allowed: false, reason, ...extra });

/** ¿El plan incluye esta función? Lo que no figure, o no sea exactamente `true`, se niega. */
export function planFeature(plan: Pick<PlanLimits, 'features'>, feature: PlanFeature): boolean {
  const map = plan.features;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return false;
  return (map as Record<string, unknown>)[feature] === true;
}

/** Todas las funciones del plan, como mapa completo (las que no figuran, en false). */
export function planFeatures(plan: Pick<PlanLimits, 'features'>): Record<PlanFeature, boolean> {
  return Object.fromEntries(PLAN_FEATURES.map((f) => [f, planFeature(plan, f)])) as Record<PlanFeature, boolean>;
}

/**
 * Cuántas personas caben de verdad: lo contratado más el margen, pero nunca más que el tope duro del plan.
 * Por eso en el plan de prueba (tope 10, margen 0) diez son diez.
 */
export function seatLimit(plan: Pick<PlanLimits, 'maxSeats' | 'seatOveragePercent'>, subscription: Pick<SubscriptionState, 'seatsPurchased'>): number {
  const purchased = Math.max(0, Math.trunc(subscription.seatsPurchased));
  const margin = Math.floor((purchased * Math.max(0, plan.seatOveragePercent)) / 100);
  const withMargin = purchased + margin;
  return plan.maxSeats === null ? withMargin : Math.min(withMargin, Math.max(0, plan.maxSeats));
}

/**
 * Desde cuándo se cuentan las campañas del periodo. En una PRUEBA se cuenta desde que empezó (si no, una
 * prueba a caballo entre dos meses daría el doble de campañas); en el resto, desde el 1 del mes en curso.
 */
export function periodStart(subscription: Pick<SubscriptionState, 'status' | 'startedAt'>, now: Date): Date {
  if (subscription.status === 'TRIALING') return subscription.startedAt;
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export type EntitlementInput = {
  plan: PlanLimits | null;
  subscription: SubscriptionState | null;
  capability: BillingCapability;
  /** Puestos ya ocupados: miembros + invitaciones vivas. */
  seatsUsed: number;
  /** Campañas creadas en el periodo (sin contar las canceladas). */
  campaignsInPeriod: number;
  now: Date;
};

export function decideEntitlement({ plan, subscription, capability, seatsUsed, campaignsInPeriod, now }: EntitlementInput): EntitlementDecision {
  if (!plan || !subscription) return deny('no-plan');

  // Estados que cortan todo lo que suma (invitar, lanzar campañas). Ver y frenar nunca pasa por aquí.
  if (subscription.status === 'CANCELLED' || subscription.status === 'SUSPENDED') return deny('subscription-inactive');
  if (subscription.status === 'TRIALING' && subscription.trialEndsAt && subscription.trialEndsAt.getTime() <= now.getTime()) {
    return deny('trial-expired');
  }

  if (capability === 'member:invite') {
    const limit = seatLimit(plan, subscription);
    const used = Math.max(0, Math.trunc(seatsUsed));
    if (used >= limit) return deny('seats-exhausted', { limit, used });
    // Avisar al llegar al 100% de lo contratado: la invitación sale, pero el margen se está consumiendo.
    return { allowed: true, reason: 'allowed', limit, used, seatsFull: used + 1 >= subscription.seatsPurchased };
  }

  // campaign:create
  const quota = plan.campaignsPerMonth;
  if (quota === null) return { allowed: true, reason: 'allowed' };
  if (quota <= 0) return deny('capability-not-in-plan', { limit: 0, used: campaignsInPeriod });
  if (campaignsInPeriod >= quota) return deny('campaign-quota', { limit: quota, used: campaignsInPeriod });
  return { allowed: true, reason: 'allowed', limit: quota, used: campaignsInPeriod };
}
