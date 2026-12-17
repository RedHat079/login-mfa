import { decideEntitlement, periodStart, planFeature, planFeatures, seatLimit, type PlanLimits, type SubscriptionState } from './entitlements.js';

// Los cinco planes TAL COMO los inserta la migración 20261218100000_billing_plans, escritos a mano:
// si alguien cambia un precio o un tope en la migración sin querer, estos tests no cuadran.
// (Que la base de datos tenga de verdad estas filas lo comprueba test/billing.e2e-spec.ts.)
const PLANS: Record<string, PlanLimits> = {
  PERSONAL: { code: 'PERSONAL', name: 'Personal', priceCentsPerSeat: 0, minSeats: 1, minChargeCents: 0, maxSeats: 1, seatOveragePercent: 0, campaignsPerMonth: 0, trialDays: null, features: {}, sellable: true },
  PRUEBA: { code: 'PRUEBA', name: 'Prueba', priceCentsPerSeat: 0, minSeats: 1, minChargeCents: 0, maxSeats: 10, seatOveragePercent: 0, campaignsPerMonth: 1, trialDays: 14, features: {}, sellable: true },
  BASICO: { code: 'BASICO', name: 'Básico', priceCentsPerSeat: 100, minSeats: 10, minChargeCents: 2500, maxSeats: null, seatOveragePercent: 10, campaignsPerMonth: 1, trialDays: null, features: {}, sellable: true },
  PROFESIONAL: {
    code: 'PROFESIONAL', name: 'Profesional', priceCentsPerSeat: 175, minSeats: 10, minChargeCents: 0, maxSeats: null, seatOveragePercent: 10, campaignsPerMonth: null, trialDays: null,
    features: { groups: true, csvImport: true, trends: true, autoRetraining: true }, sellable: false,
  },
  EMPRESA: {
    code: 'EMPRESA', name: 'Empresa', priceCentsPerSeat: 275, minSeats: 100, minChargeCents: 0, maxSeats: null, seatOveragePercent: 10, campaignsPerMonth: null, trialDays: null,
    features: { groups: true, csvImport: true, trends: true, autoRetraining: true, sso: true, scim: true, api: true, auditExport: true, prioritySupport: true }, sellable: false,
  },
};

const NOW = new Date('2026-12-17T15:00:00.000Z');

const sub = (over: Partial<SubscriptionState> = {}): SubscriptionState => ({
  status: 'ACTIVE',
  seatsPurchased: 10,
  startedAt: new Date('2026-12-01T00:00:00.000Z'),
  trialEndsAt: null,
  currentPeriodEnd: null,
  ...over,
});

const invite = (plan: PlanLimits, subscription: SubscriptionState, seatsUsed: number) =>
  decideEntitlement({ plan, subscription, capability: 'member:invite', seatsUsed, campaignsInPeriod: 0, now: NOW });

const campaign = (plan: PlanLimits, subscription: SubscriptionState, campaignsInPeriod: number) =>
  decideEntitlement({ plan, subscription, capability: 'campaign:create', seatsUsed: 0, campaignsInPeriod, now: NOW });

describe('derechos del plan (entitlements)', () => {
  describe('cuántas personas caben', () => {
    it('lo contratado más el margen del plan', () => {
      expect(seatLimit(PLANS.BASICO, sub({ seatsPurchased: 10 }))).toBe(11); // 10 + 10%
      expect(seatLimit(PLANS.BASICO, sub({ seatsPurchased: 25 }))).toBe(27); // 25 + 2 (se redondea hacia abajo)
      expect(seatLimit(PLANS.EMPRESA, sub({ seatsPurchased: 100 }))).toBe(110);
    });

    it('el tope duro del plan manda sobre el margen: en la prueba, diez son diez', () => {
      expect(seatLimit(PLANS.PRUEBA, sub({ seatsPurchased: 10 }))).toBe(10);
      expect(seatLimit(PLANS.PERSONAL, sub({ seatsPurchased: 1 }))).toBe(1);
      // Aunque alguien contratara más puestos que el tope, el tope gana.
      expect(seatLimit(PLANS.PRUEBA, sub({ seatsPurchased: 50 }))).toBe(10);
    });

    it('sin margen configurado no hay margen', () => {
      expect(seatLimit({ ...PLANS.BASICO, seatOveragePercent: 0 }, sub({ seatsPurchased: 10 }))).toBe(10);
    });
  });

  describe('invitar personas', () => {
    it('deja invitar mientras quede sitio', () => {
      expect(invite(PLANS.BASICO, sub(), 5)).toEqual({ allowed: true, reason: 'allowed', limit: 11, used: 5, seatsFull: false });
    });

    it('avisa al alcanzar lo contratado, pero deja pasar (se está usando el margen)', () => {
      // Con 9 ocupados, la persona 10 completa los 10 contratados: sale con aviso.
      expect(invite(PLANS.BASICO, sub(), 9)).toEqual({ allowed: true, reason: 'allowed', limit: 11, used: 9, seatsFull: true });
      // La 11 también entra: es el margen.
      expect(invite(PLANS.BASICO, sub(), 10)).toEqual({ allowed: true, reason: 'allowed', limit: 11, used: 10, seatsFull: true });
    });

    it('bloquea al pasarse del margen', () => {
      expect(invite(PLANS.BASICO, sub(), 11)).toEqual({ allowed: false, reason: 'seats-exhausted', limit: 11, used: 11 });
    });

    it('en la prueba el tope es el del plan', () => {
      const prueba = sub({ status: 'TRIALING', seatsPurchased: 10, trialEndsAt: new Date('2026-12-31T00:00:00.000Z') });
      expect(invite(PLANS.PRUEBA, prueba, 9).allowed).toBe(true);
      expect(invite(PLANS.PRUEBA, prueba, 10)).toEqual({ allowed: false, reason: 'seats-exhausted', limit: 10, used: 10 });
    });
  });

  describe('campañas', () => {
    it('el plan sin campañas no deja crear ninguna', () => {
      expect(campaign(PLANS.PERSONAL, sub({ seatsPurchased: 1 }), 0)).toEqual({ allowed: false, reason: 'capability-not-in-plan', limit: 0, used: 0 });
    });

    it('una al periodo: la primera sí, la segunda no', () => {
      expect(campaign(PLANS.BASICO, sub(), 0)).toEqual({ allowed: true, reason: 'allowed', limit: 1, used: 0 });
      expect(campaign(PLANS.BASICO, sub(), 1)).toEqual({ allowed: false, reason: 'campaign-quota', limit: 1, used: 1 });
    });

    it('sin límite en los planes grandes', () => {
      expect(campaign(PLANS.PROFESIONAL, sub(), 99)).toEqual({ allowed: true, reason: 'allowed' });
      expect(campaign(PLANS.EMPRESA, sub({ seatsPurchased: 100 }), 99).allowed).toBe(true);
    });

    it('las canceladas no cuentan: eso lo decide la consulta, aquí solo llega el número', () => {
      expect(campaign(PLANS.BASICO, sub(), 0).allowed).toBe(true);
    });
  });

  describe('estado de la suscripción', () => {
    it.each(['SUSPENDED', 'CANCELLED'] as const)('%s no deja invitar ni lanzar campañas', (status) => {
      expect(invite(PLANS.BASICO, sub({ status }), 0)).toEqual({ allowed: false, reason: 'subscription-inactive' });
      expect(campaign(PLANS.BASICO, sub({ status }), 0)).toEqual({ allowed: false, reason: 'subscription-inactive' });
    });

    it('una prueba vigente funciona; una vencida, no', () => {
      expect(invite(PLANS.PRUEBA, sub({ status: 'TRIALING', trialEndsAt: new Date('2026-12-31T00:00:00.000Z') }), 0).allowed).toBe(true);
      expect(invite(PLANS.PRUEBA, sub({ status: 'TRIALING', trialEndsAt: new Date('2026-12-17T14:59:59.000Z') }), 0)).toEqual({
        allowed: false,
        reason: 'trial-expired',
      });
    });

    it('una prueba sin fecha de fin no vence sola', () => {
      expect(invite(PLANS.PRUEBA, sub({ status: 'TRIALING', trialEndsAt: null }), 0).allowed).toBe(true);
    });

    it('en gracia se sigue trabajando (el impago no corta a mitad de una campaña)', () => {
      expect(invite(PLANS.BASICO, sub({ status: 'GRACE' }), 0).allowed).toBe(true);
      expect(campaign(PLANS.BASICO, sub({ status: 'GRACE' }), 0).allowed).toBe(true);
    });

    it('sin plan asignado no se puede nada de esto', () => {
      expect(decideEntitlement({ plan: null, subscription: sub(), capability: 'member:invite', seatsUsed: 0, campaignsInPeriod: 0, now: NOW }).reason).toBe('no-plan');
      expect(decideEntitlement({ plan: PLANS.BASICO, subscription: null, capability: 'campaign:create', seatsUsed: 0, campaignsInPeriod: 0, now: NOW }).reason).toBe('no-plan');
    });
  });

  describe('desde cuándo se cuentan las campañas', () => {
    it('en una prueba, desde que empezó la prueba', () => {
      const started = new Date('2026-11-20T10:00:00.000Z');
      expect(periodStart({ status: 'TRIALING', startedAt: started }, NOW)).toEqual(started);
    });

    it('en el resto, desde el día 1 del mes', () => {
      expect(periodStart({ status: 'ACTIVE', startedAt: new Date('2026-01-01T00:00:00.000Z') }, NOW)).toEqual(new Date('2026-12-01T00:00:00.000Z'));
    });
  });

  describe('funciones incluidas en el plan', () => {
    it('lo que no figura se niega', () => {
      expect(planFeature(PLANS.BASICO, 'groups')).toBe(false);
      expect(planFeature(PLANS.PROFESIONAL, 'groups')).toBe(true);
      expect(planFeature(PLANS.PROFESIONAL, 'sso')).toBe(false);
      expect(planFeature(PLANS.EMPRESA, 'sso')).toBe(true);
    });

    it('solo un true exacto concede (un "sí", un 1 o un objeto raro no bastan)', () => {
      for (const value of ['true', 1, {}, [], 'sí'] as unknown[]) {
        expect(planFeature({ features: { groups: value } }, 'groups')).toBe(false);
      }
    });

    it('un plan con las funciones rotas o vacías no concede nada', () => {
      for (const features of [null, undefined, 'texto', 42, ['groups']] as unknown[]) {
        expect(planFeature({ features }, 'groups')).toBe(false);
      }
    });

    it('el mapa completo trae todas las funciones conocidas', () => {
      const map = planFeatures(PLANS.EMPRESA);
      expect(map).toEqual({ groups: true, csvImport: true, trends: true, autoRetraining: true, sso: true, scim: true, api: true, auditExport: true, prioritySupport: true });
      expect(planFeatures(PLANS.PERSONAL)).toEqual({
        groups: false, csvImport: false, trends: false, autoRetraining: false, sso: false, scim: false, api: false, auditExport: false, prioritySupport: false,
      });
    });
  });
});
