import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { generate } from 'otplib';
import { DomainVerifier } from '../src/org/domain-verifier.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { Role } from '../src/generated/prisma/enums.js';
import { FakeBrowser, createTestApp, enterStaffPortal, setPlan, signUpVerified, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
// Planes y suscripciones (fase 5): que la app RESPETE lo contratado, y que solo quien debe pueda cambiarlo.
describe('Planes y suscripciones (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('bill');
  const usedEmails: string[] = [];
  const userIds: string[] = [];
  const password = 'clave-de-prueba-segura-123';
  const run = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  let seq = 0;
  const newDomain = () => `b${run}x${++seq}.example`;
  const dns = new Map<string, string>();

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    app.get(DomainVerifier).isVerified = async (domain, token) => dns.get(domain) === `loginmfa-verify=${token}`;
  });

  afterAll(async () => {
    const orgIds = (await prisma.organization.findMany({ where: { requestedById: { in: userIds } }, select: { id: true } })).map((o) => o.id);
    await prisma.subscriptionEvent.deleteMany({ where: { orgId: { in: orgIds } } });
    await prisma.organization.deleteMany({ where: { requestedById: { in: userIds } } });
    await prisma.auditEvent.deleteMany({ where: { OR: [{ userId: { in: userIds } }, { orgId: { in: orgIds } }] } });
    await prisma.loginAttempt.deleteMany({ where: { emailHash: { in: usedEmails.map((e) => createHash('sha256').update(e).digest('hex')) } } });
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  type U = { email: string; userId: string; secret: string; browser: FakeBrowser };

  async function makeUser(domain = 'test.local', role: Role = 'USER'): Promise<U> {
    const email = emails.next().replace('@test.local', `@${domain}`);
    usedEmails.push(email);
    const browser = new FakeBrowser(app);
    await signUpVerified(app, browser, { name: `Persona ${seq}`, email, password });
    const secret: string = (await browser.post('/api/auth/mfa/setup')).body.manualKey;
    expect((await browser.post('/api/auth/mfa/enable', { code: await generate({ secret }) })).status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    userIds.push(user.id);
    if (role !== 'USER') {
      await prisma.user.update({ where: { id: user.id }, data: { role } });
      await enterStaffPortal(app, browser, { email, password, secret, userId: user.id });
    }
    return { email, userId: user.id, secret, browser };
  }

  const sudo = async (u: U) => {
    await prisma.session.updateMany({ where: { userId: u.userId }, data: { sudoUntil: new Date(Date.now() + 4 * 60_000) } });
  };

  let platform: U;
  const platformAdmin = async () => (platform ??= await makeUser('test.local', 'SECURITY_ADMIN'));

  type Org = { admin: U; orgId: string; domain: string; name: string };

  /** Empresa aprobada con dominio verificado. Al aprobarla, la plataforma le da la prueba automáticamente. */
  async function makeOrg(): Promise<Org> {
    const domain = newDomain();
    const admin = await makeUser(domain);
    const name = `Empresa ${seq}`;
    expect((await admin.browser.post('/api/org', { name, acceptNotice: true })).status).toBe(204);
    const orgId = (await prisma.membership.findUniqueOrThrow({ where: { userId: admin.userId } })).orgId;
    const plat = await platformAdmin();
    await sudo(plat);
    expect((await plat.browser.post(`/api/admin/orgs/${orgId}/approve`, {})).status).toBe(204);
    await sudo(admin);
    const added = await admin.browser.post('/api/org/domains', { domain });
    dns.set(domain, added.body.record.value);
    expect((await admin.browser.post(`/api/org/domains/${added.body.id}/verify`, {})).status).toBe(200);
    return { admin, orgId, domain, name };
  }

  /** La plataforma cambia el plan de una empresa. */
  async function assign(orgId: string, body: object, by?: U) {
    const plat = by ?? (await platformAdmin());
    await sudo(plat);
    return plat.browser.post(`/api/admin/orgs/${orgId}/subscription`, body);
  }

  const invite = async (org: Org, email: string, role = 'EMPLOYEE') => {
    await sudo(org.admin);
    return org.admin.browser.post('/api/org/members/invite', { email, role });
  };

  describe('el catálogo', () => {
    it('tiene los cinco planes con sus precios y límites (lo que puso la migración)', async () => {
      const plat = await platformAdmin();
      const plans = (await plat.browser.get('/api/admin/plans')).body as Array<Record<string, any>>;
      expect(plans.map((p) => p.code)).toEqual(['PERSONAL', 'PRUEBA', 'BASICO', 'PROFESIONAL', 'EMPRESA']);
      expect(plans.find((p) => p.code === 'BASICO')).toMatchObject({
        name: 'Básico',
        priceCentsPerSeat: 100,
        minSeats: 10,
        minChargeCents: 2500,
        maxSeats: null,
        campaignsPerMonth: 1,
        sellable: true,
      });
      expect(plans.find((p) => p.code === 'PRUEBA')).toMatchObject({ maxSeats: 10, campaignsPerMonth: 1, trialDays: 14, priceCentsPerSeat: 0 });
      // Lo que todavía no existe no se vende, aunque figure en el catálogo.
      for (const code of ['PROFESIONAL', 'EMPRESA']) expect(plans.find((p) => p.code === code)!.sellable).toBe(false);
      expect(plans.find((p) => p.code === 'PERSONAL')!.features).toEqual(expect.objectContaining({ groups: false, sso: false }));
    });
  });

  describe('al aprobar una empresa empieza su prueba', () => {
    it('14 días, 10 puestos, y queda en el historial', async () => {
      const org = await makeOrg();
      const sub = await prisma.subscription.findUniqueOrThrow({ where: { orgId: org.orgId }, include: { plan: true } });
      expect(sub.plan.code).toBe('PRUEBA');
      expect(sub.status).toBe('TRIALING');
      expect(sub.seatsPurchased).toBe(10);
      const days = (sub.trialEndsAt!.getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(13.9);
      expect(days).toBeLessThan(14.1);

      const history = (await (await platformAdmin()).browser.get(`/api/admin/orgs/${org.orgId}/subscription/history`)).body as Array<Record<string, any>>;
      expect(history[0]).toMatchObject({ action: 'TRIAL_STARTED', after: { planCode: 'PRUEBA', seatsPurchased: 10 } });
    });

    it('el administrador de la empresa ve su plan; el empleado, no', async () => {
      const org = await makeOrg();
      const mine = (await org.admin.browser.get('/api/org')).body;
      expect(mine.plan).toMatchObject({
        planCode: 'PRUEBA',
        planName: 'Prueba',
        status: 'TRIALING',
        seatsPurchased: 10,
        seatsUsed: 1, // él mismo
        seatsAvailable: 9,
        campaignsPerMonth: 1,
        campaignsUsed: 0,
      });

      const employee = await makeUser(org.domain);
      const inv = await invite(org, employee.email);
      expect((await employee.browser.post(`/api/org/my-invitations/${inv.body.id}/accept`, { acceptNotice: true })).status).toBe(204);
      expect((await employee.browser.get('/api/org')).body.plan).toBeNull();
    });
  });

  describe('puestos', () => {
    it('la invitación que completa lo contratado avisa, el margen deja pasar y después se bloquea', async () => {
      const org = await makeOrg();
      // Básico con 10 puestos: caben 11 (10 + 10% de margen). El administrador ya ocupa uno.
      expect((await assign(org.orgId, { planCode: 'BASICO', seatsPurchased: 10 })).status).toBe(201);

      // Invitaciones 2 a 9: queda sitio de sobra, sin aviso.
      for (let i = 2; i <= 9; i++) {
        const res = await invite(org, `p${i}@${org.domain}`);
        expect(res.status).toBe(200);
        expect(res.body.seats).toEqual({ used: i, limit: 11, full: false });
      }
      // La décima completa los 10 contratados: sale, pero avisa.
      const tenth = await invite(org, `p10@${org.domain}`);
      expect(tenth.body.seats).toEqual({ used: 10, limit: 11, full: true });
      // La undécima entra en el margen.
      const eleventh = await invite(org, `p11@${org.domain}`);
      expect(eleventh.body.seats).toEqual({ used: 11, limit: 11, full: true });
      // La duodécima ya no cabe.
      const twelfth = await invite(org, `p12@${org.domain}`);
      expect(twelfth.status).toBe(409);
      expect(twelfth.body.code).toBe('SEATS_EXHAUSTED');
      expect(twelfth.body.message).toContain('11 personas');
      expect(await prisma.orgInvitation.count({ where: { orgId: org.orgId, revokedAt: null } })).toBe(10);

      // Retirar una invitación libera su puesto.
      await sudo(org.admin);
      expect((await org.admin.browser.delete(`/api/org/invitations/${eleventh.body.id}`)).status).toBe(204);
      expect((await invite(org, `p13@${org.domain}`)).status).toBe(200);
    });

    it('en la prueba no hay margen: diez son diez', async () => {
      const org = await makeOrg(); // prueba con 10 puestos
      for (let i = 2; i <= 10; i++) expect((await invite(org, `t${i}@${org.domain}`)).status).toBe(200);
      const over = await invite(org, `t11@${org.domain}`);
      expect(over.status).toBe(409);
      expect(over.body.code).toBe('SEATS_EXHAUSTED');
      expect(over.body.message).toContain('10 personas');
    });

    it('con la prueba vencida no se invita a nadie más', async () => {
      const org = await makeOrg();
      await prisma.subscription.update({ where: { orgId: org.orgId }, data: { trialEndsAt: new Date(Date.now() - 60_000) } });
      const res = await invite(org, `tarde@${org.domain}`);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('TRIAL_EXPIRED');
      // Y al ampliarla desde el panel, vuelve a funcionar.
      expect((await assign(org.orgId, { trialEndsAt: new Date(Date.now() + 7 * 86_400_000).toISOString() })).status).toBe(201);
      expect((await invite(org, `tarde@${org.domain}`)).status).toBe(200);
    });

    it('una empresa sin plan no puede invitar', async () => {
      const org = await makeOrg();
      await prisma.subscription.delete({ where: { orgId: org.orgId } });
      const res = await invite(org, `sinplan@${org.domain}`);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('NO_PLAN');
    });
  });

  describe('campañas según el plan', () => {
    /** Empresa lista para lanzar campañas: 3 empleados con el aviso aceptado (el mínimo del simulacro). */
    async function orgWithPeople(): Promise<Org> {
      const org = await makeOrg();
      for (let i = 0; i < 3; i++) {
        const u = await makeUser(org.domain);
        const inv = await invite(org, u.email);
        expect(inv.status).toBe(200);
        expect((await u.browser.post(`/api/org/my-invitations/${inv.body.id}/accept`, { acceptNotice: true })).status).toBe(204);
      }
      return org;
    }

    const createCampaign = async (org: Org, name: string) => {
      await sudo(org.admin);
      return org.admin.browser.post('/api/org/simulations/campaigns', { name, templateId: 'password-expiry', windowHours: 2 });
    };

    it('Básico permite una campaña por periodo: la segunda se rechaza', async () => {
      const org = await orgWithPeople();
      expect((await assign(org.orgId, { planCode: 'BASICO', seatsPurchased: 10 })).status).toBe(201);

      expect((await createCampaign(org, 'Primera')).status).toBe(201);
      const second = await createCampaign(org, 'Segunda');
      expect(second.status).toBe(409);
      expect(second.body.code).toBe('CAMPAIGN_QUOTA');
      expect(await prisma.campaign.count({ where: { orgId: org.orgId } })).toBe(1);

      // Y el administrador lo ve en su pantalla.
      expect((await org.admin.browser.get('/api/org')).body.plan).toMatchObject({ campaignsPerMonth: 1, campaignsUsed: 1 });
    });

    it('con un plan sin límite se pueden encadenar', async () => {
      const org = await orgWithPeople();
      await setPlan(app, org.orgId); // PROFESIONAL: sin límite de campañas
      expect((await createCampaign(org, 'Una')).status).toBe(201);
      expect((await createCampaign(org, 'Dos')).status).toBe(201);
      expect((await org.admin.browser.get('/api/org')).body.plan).toMatchObject({ planCode: 'PROFESIONAL', campaignsPerMonth: null, campaignsUsed: 2 });
    });

    it('en prueba y sin dominio verificado no sale ninguna campaña', async () => {
      // Sin dominio verificado no hay a quién invitar, así que nunca hay gente elegible: la campaña no se crea.
      const domain = newDomain();
      const admin = await makeUser(domain);
      expect((await admin.browser.post('/api/org', { name: `Empresa ${seq}`, acceptNotice: true })).status).toBe(204);
      const orgId = (await prisma.membership.findUniqueOrThrow({ where: { userId: admin.userId } })).orgId;
      const plat = await platformAdmin();
      await sudo(plat);
      expect((await plat.browser.post(`/api/admin/orgs/${orgId}/approve`, {})).status).toBe(204);
      expect((await prisma.subscription.findUniqueOrThrow({ where: { orgId }, include: { plan: true } })).plan.code).toBe('PRUEBA');

      await sudo(admin);
      const res = await admin.browser.post('/api/org/simulations/campaigns', { name: 'Sin dominio', templateId: 'password-expiry', windowHours: 2 });
      expect(res.status).toBe(409);
      expect(await prisma.campaign.count({ where: { orgId } })).toBe(0);
    });
  });

  describe('quién puede cambiar un plan', () => {
    it('Soporte no puede, y el intento queda registrado', async () => {
      const org = await makeOrg();
      const support = await makeUser('test.local', 'SUPPORT');
      await sudo(support);
      const res = await support.browser.post(`/api/admin/orgs/${org.orgId}/subscription`, { planCode: 'EMPRESA', seatsPurchased: 100 });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
      // El plan no cambió...
      expect((await prisma.subscription.findUniqueOrThrow({ where: { orgId: org.orgId }, include: { plan: true } })).plan.code).toBe('PRUEBA');
      // ...y el intento está en la auditoría.
      const denied = await prisma.auditEvent.findFirst({
        where: { userId: support.userId, type: 'AUTHZ_DENIED' },
        orderBy: { createdAt: 'desc' },
      });
      expect(denied?.metadata).toMatchObject({ permission: 'billing:manage', reason: 'no-permission' });
    });

    it('sin confirmar la identidad tampoco (aunque tenga el permiso)', async () => {
      const org = await makeOrg();
      const plat = await platformAdmin();
      await prisma.session.updateMany({ where: { userId: plat.userId }, data: { sudoUntil: null } });
      const res = await plat.browser.post(`/api/admin/orgs/${org.orgId}/subscription`, { planCode: 'BASICO' });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('REAUTH_REQUIRED');
    });

    it('el administrador de la empresa no puede cambiarse el plan a sí mismo', async () => {
      const org = await makeOrg();
      await sudo(org.admin);
      // Esa ruta es del área de la plataforma: desde la entrada de miembros no existe para él.
      expect((await org.admin.browser.post(`/api/admin/orgs/${org.orgId}/subscription`, { planCode: 'EMPRESA' })).status).toBe(403);
      expect((await prisma.subscription.findUniqueOrThrow({ where: { orgId: org.orgId }, include: { plan: true } })).plan.code).toBe('PRUEBA');
    });
  });

  describe('cambiar el plan desde el panel', () => {
    it('guarda el cambio, copia el precio del nuevo plan y lo deja todo registrado', async () => {
      const org = await makeOrg();
      const res = await assign(org.orgId, {
        planCode: 'BASICO',
        seatsPurchased: 25,
        status: 'ACTIVE',
        currentPeriodEnd: new Date(Date.now() + 365 * 86_400_000).toISOString(),
        note: 'Pagó por transferencia',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ planCode: 'BASICO', status: 'ACTIVE', seatsPurchased: 25, seatsLimit: 27, priceCentsPerSeat: 100, minChargeCents: 2500 });

      const sub = await prisma.subscription.findUniqueOrThrow({ where: { orgId: org.orgId } });
      expect(sub.note).toBe('Pagó por transferencia');
      expect(sub.priceCentsPerSeat).toBe(100);

      const history = (await (await platformAdmin()).browser.get(`/api/admin/orgs/${org.orgId}/subscription/history`)).body as Array<Record<string, any>>;
      expect(history[0]).toMatchObject({
        action: 'PLAN_CHANGED',
        before: { planCode: 'PRUEBA', seatsPurchased: 10 },
        after: { planCode: 'BASICO', seatsPurchased: 25, status: 'ACTIVE' },
      });
      expect(history[0].actor).toBeTruthy();

      // La empresa lo ve en su registro de actividad, y sin nombre de quien lo hizo.
      const activity = (await org.admin.browser.get('/api/org/audit')).body as Array<Record<string, any>>;
      expect(activity.find((e) => e.type === 'ORG_SUBSCRIPTION_CHANGED')).toMatchObject({ actor: 'Plataforma' });
    });

    it('dentro del mismo plan no se vuelve a copiar el precio (se respeta lo pactado)', async () => {
      const org = await makeOrg();
      expect((await assign(org.orgId, { planCode: 'BASICO', seatsPurchased: 10 })).status).toBe(201);
      await prisma.subscription.update({ where: { orgId: org.orgId }, data: { priceCentsPerSeat: 80 } }); // descuento pactado
      expect((await assign(org.orgId, { seatsPurchased: 12 })).status).toBe(201);
      expect((await prisma.subscription.findUniqueOrThrow({ where: { orgId: org.orgId } })).priceCentsPerSeat).toBe(80);
    });

    it('el historial guarda qué cambió exactamente: nota y precio incluidos, y distingue la nota del guardado en vano', async () => {
      const org = await makeOrg();
      const plat = await platformAdmin();
      const historyOf = async () => (await plat.browser.get(`/api/admin/orgs/${org.orgId}/subscription/history`)).body as Array<Record<string, any>>;

      expect((await assign(org.orgId, { planCode: 'BASICO', seatsPurchased: 10, status: 'ACTIVE', note: 'Factura 0001' })).status).toBe(201);
      const [cambio] = await historyOf();
      expect(cambio).toMatchObject({
        action: 'PLAN_CHANGED',
        before: { planCode: 'PRUEBA', status: 'TRIALING', seatsPurchased: 10, priceCentsPerSeat: 0, note: null },
        after: { planCode: 'BASICO', status: 'ACTIVE', seatsPurchased: 10, priceCentsPerSeat: 100, note: 'Factura 0001' },
      });

      // Solo la nota: ni el plan ni los puestos se mueven, y el titular lo dice.
      expect((await assign(org.orgId, { planCode: 'BASICO', seatsPurchased: 10, status: 'ACTIVE', note: 'Factura 0002' })).status).toBe(201);
      expect((await historyOf())[0]).toMatchObject({ action: 'NOTE_CHANGED', before: { note: 'Factura 0001' }, after: { note: 'Factura 0002' } });

      // Guardar lo mismo queda registrado, pero reconoce que no cambió nada (y no pierde la nota).
      expect((await assign(org.orgId, { planCode: 'BASICO', seatsPurchased: 10, status: 'ACTIVE', note: 'Factura 0002' })).status).toBe(201);
      const [sinCambios] = await historyOf();
      expect(sinCambios.action).toBe('NO_CHANGES');
      expect(sinCambios.before).toEqual(sinCambios.after);
      expect((await prisma.subscription.findUniqueOrThrow({ where: { orgId: org.orgId } })).note).toBe('Factura 0002');
    });

    it('rechaza lo que no tiene sentido: plan inexistente, puestos por debajo del mínimo y fechas absurdas', async () => {
      const org = await makeOrg();
      expect((await assign(org.orgId, { planCode: 'REGALADO' })).status).toBe(404);
      expect((await assign(org.orgId, { planCode: 'BASICO', seatsPurchased: 5 })).status).toBe(400);
      expect((await assign(org.orgId, { planCode: 'PRUEBA', seatsPurchased: 11 })).status).toBe(400); // tope del plan
      expect((await assign(org.orgId, { planCode: 'BASICO', seatsPurchased: 10, currentPeriodEnd: '2226-01-01T00:00:00.000Z' })).status).toBe(400);
      expect((await assign(org.orgId, { planCode: 'BASICO', seatsPurchased: 0 })).status).toBe(400);
      expect((await assign('00000000-0000-4000-8000-000000000000', { planCode: 'BASICO', seatsPurchased: 10 })).status).toBe(404);
      // Nada de eso cambió el plan de prueba.
      expect((await prisma.subscription.findUniqueOrThrow({ where: { orgId: org.orgId }, include: { plan: true } })).plan.code).toBe('PRUEBA');
    });

    it('la lista de la plataforma enseña plan, puestos y vencimiento', async () => {
      const org = await makeOrg();
      await invite(org, `listado@${org.domain}`);
      expect((await assign(org.orgId, { planCode: 'BASICO', seatsPurchased: 10, status: 'ACTIVE' })).status).toBe(201);
      const list = (await (await platformAdmin()).browser.get('/api/admin/orgs?status=ACTIVE')).body as Array<Record<string, any>>;
      expect(list.find((o) => o.id === org.orgId)!.subscription).toMatchObject({
        planCode: 'BASICO',
        planName: 'Básico',
        status: 'ACTIVE',
        seatsPurchased: 10,
        seatsUsed: 2, // el administrador y la invitación sin aceptar
        seatsLimit: 11,
        priceCentsPerSeat: 100,
        currency: 'USD',
      });
    });
  });
});
