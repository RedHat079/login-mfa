import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { generate } from 'otplib';
import { DomainVerifier } from '../src/org/domain-verifier.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CampaignSenderService } from '../src/simulation/campaigns/sender.service.js';
import type { Role } from '../src/generated/prisma/enums.js';
import { createTestApp, enterStaffPortal, FakeBrowser, mailboxOf, setPlan, signUpVerified, testEmails, TestMailbox } from './helpers.js';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const HOUR = 3_600_000;

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Campañas de simulación (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let sender: CampaignSenderService;
  let mailbox: TestMailbox;
  const emails = testEmails('camp');
  const usedEmails: string[] = [];
  const userIds: string[] = [];
  const password = 'clave-de-prueba-segura-123';
  const run = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  let seq = 0;
  const newDomain = () => `c${run}x${++seq}.example`;
  const dns = new Map<string, string>();

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    sender = app.get(CampaignSenderService);
    mailbox = mailboxOf(app);
    app.get(DomainVerifier).isVerified = async (domain, token) => dns.get(domain) === `loginmfa-verify=${token}`;
  });

  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { requestedById: { in: userIds } } });
    const orgIds = (await prisma.auditEvent.findMany({ where: { userId: { in: userIds }, orgId: { not: null } }, select: { orgId: true }, distinct: ['orgId'] })).map((e) => e.orgId!);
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

  async function sudo(u: U) {
    await prisma.session.updateMany({ where: { userId: u.userId }, data: { sudoUntil: new Date(Date.now() + 4 * 60_000) } });
  }

  let platform: U;
  const platformAdmin = async () => (platform ??= await makeUser('test.local', 'SECURITY_ADMIN'));
  const orgIdOf = async (u: U) => (await prisma.membership.findUniqueOrThrow({ where: { userId: u.userId } })).orgId;

  type Org = { admin: U; orgId: string; domain: string; name: string; people: (U & { memberId: string })[] };

  async function join(org: { admin: U; domain: string }, role: 'ORG_ADMIN' | 'CAMPAIGN_MANAGER' | 'REPORT_VIEWER' | 'EMPLOYEE' = 'EMPLOYEE') {
    const u = await makeUser(org.domain);
    await sudo(org.admin);
    const inv = await org.admin.browser.post('/api/org/members/invite', { email: u.email, role });
    expect(inv.status).toBe(200);
    expect((await u.browser.post(`/api/org/my-invitations/${inv.body.id}/accept`, { acceptNotice: true })).status).toBe(204);
    const m = await prisma.membership.findUniqueOrThrow({ where: { userId: u.userId } });
    return { ...u, memberId: m.id };
  }

  /** Organización activa con dominio verificado, su administrador y `employees` empleados con el aviso aceptado. */
  async function makeOrg(employees = 4): Promise<Org> {
    const domain = newDomain();
    const admin = await makeUser(domain);
    const name = `Empresa ${seq}`;
    expect((await admin.browser.post('/api/org', { name, acceptNotice: true })).status).toBe(204);
    const orgId = await orgIdOf(admin);
    const plat = await platformAdmin();
    await sudo(plat);
    expect((await plat.browser.post(`/api/admin/orgs/${orgId}/approve`, {})).status).toBe(204);
    await setPlan(app, orgId);
    await sudo(admin);
    const added = await admin.browser.post('/api/org/domains', { domain });
    dns.set(domain, added.body.record.value);
    expect((await admin.browser.post(`/api/org/domains/${added.body.id}/verify`, {})).status).toBe(200);
    const org: Org = { admin, orgId, domain, name, people: [] };
    for (let i = 0; i < employees; i++) org.people.push(await join(org));
    return org;
  }

  const CAMPAIGNS = '/api/org/simulations/campaigns';
  const body = (over: object = {}) => ({ name: 'Campaña de prueba', templateId: 'password-expiry', windowHours: 2, ...over });

  async function create(u: U, over: object = {}) {
    await sudo(u);
    return u.browser.post(CAMPAIGNS, body(over));
  }
  async function approve(u: U, id: string) {
    await sudo(u);
    return u.browser.post(`${CAMPAIGNS}/${id}/approve`, {});
  }
  /** Campaña creada por el administrador y aprobada por un segundo administrador. */
  async function launch(org: Org, over: object = {}) {
    const second = await join(org, 'ORG_ADMIN');
    const made = await create(org.admin, over);
    expect(made.status).toBe(201);
    expect((await approve(second, made.body.id)).status).toBe(204);
    return { id: made.body.id as string, second };
  }
  /** Hace que todo lo programado venza y deja que el planificador envíe. */
  const sendAll = async (org: { orgId: string }) => {
    let total = 0;
    for (let i = 0; i < 40; i++) {
      const n = await sender.tick(new Date(Date.now() + 200 * HOUR), org.orgId);
      total += n;
      if (n === 0) break;
    }
    return total;
  };
  const targetsOf = (campaignId: string) => prisma.campaignTarget.findMany({ where: { campaignId }, orderBy: { scheduledAt: 'asc' } });
  const tokenFor = (email: string) => {
    const m = mailbox.to(email).at(-1);
    const t = /\/s\/([\w-]{32})/.exec(m?.text ?? '')?.[1];
    return t;
  };
  /** Como si el correo se hubiera enviado hace una hora: ningún clic "demasiado rápido". */
  const ageSent = (campaignId: string) => prisma.campaignTarget.updateMany({ where: { campaignId, status: 'SENT' }, data: { sentAt: new Date(Date.now() - HOUR) } });
  const human = () => new FakeBrowser(app, undefined, CHROME);
  // Igual que la página: primero una petición cualquiera a la API (entrega la cookie CSRF) y luego el POST.
  const visit = async (kind: 'click' | 'report', token: string, b: FakeBrowser) => {
    await b.get('/api/health');
    return b.post(`/api/sim/${kind}/${token}`);
  };
  const click = (token: string, b = human()) => visit('click', token, b);
  const report = (token: string, b = human()) => visit('report', token, b);

  describe('preparar una campaña', () => {
    it('sin sesión 401; sin organización 404', async () => {
      expect((await new FakeBrowser(app).get(CAMPAIGNS)).status).toBe(401);
      const lonely = await makeUser();
      expect((await lonely.browser.get(CAMPAIGNS)).status).toBe(404);
    });

    it('permisos por rol: administrador y gestor preparan; lector y empleado no; el lector sí puede leer', async () => {
      const org = await makeOrg(3);
      const mgr = await join(org, 'CAMPAIGN_MANAGER');
      const viewer = await join(org, 'REPORT_VIEWER');
      const emp = org.people[0]!;
      expect((await create(org.admin)).status).toBe(201);
      expect((await create(mgr)).status).toBe(201);
      expect((await create(viewer)).status).toBe(403);
      expect((await create(emp)).status).toBe(403);
      expect((await viewer.browser.get(CAMPAIGNS)).status).toBe(200);
      expect((await emp.browser.get(CAMPAIGNS)).status).toBe(403);
    });

    it('exige confirmar la identidad (sudo)', async () => {
      const org = await makeOrg(3);
      await prisma.session.updateMany({ where: { userId: org.admin.userId }, data: { sudoUntil: null } });
      const res = await org.admin.browser.post(CAMPAIGNS, body());
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('REAUTH_REQUIRED');
    });

    it('valida los datos: nombre, ventana, fecha y plantilla', async () => {
      const org = await makeOrg(3);
      for (const bad of [{ name: 'ab' }, { name: 'x'.repeat(81) }, { name: 'con <b>html</b>' }, { windowHours: 0 }, { windowHours: 169 }, { windowHours: 1.5 }, { windowHours: '2' }, { startAt: 'ayer' }, { startAt: new Date(Date.now() - 5 * 60_000).toISOString() }, { startAt: new Date(Date.now() + 31 * 24 * HOUR).toISOString() }]) {
        expect((await create(org.admin, bad)).status, JSON.stringify(bad)).toBe(400);
      }
      expect((await create(org.admin, { templateId: 'no-existe' })).status).toBe(404);
      expect((await create(org.admin, { templateId: '../x' })).status).toBe(400);
    });

    it('con menos de 3 personas disponibles no se crea', async () => {
      const org = await makeOrg(1); // con el administrador, 2 personas
      const res = await create(org.admin);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('NOT_ENOUGH_PEOPLE');
    });

    it('queda pendiente de aprobación: no hay destinatarios fijados y no sale ningún correo', async () => {
      const org = await makeOrg(3);
      const made = await create(org.admin);
      expect(made.status).toBe(201);
      const c = await prisma.campaign.findUniqueOrThrow({ where: { id: made.body.id } });
      expect(c.status).toBe('PENDING_APPROVAL');
      expect(c.estimatedAudience).toBe(4); // 3 empleados + el administrador
      expect(await targetsOf(c.id)).toHaveLength(0);
      const before = mailbox.sent.length;
      expect(await sender.tick(new Date(Date.now() + 200 * HOUR), org.orgId)).toBe(0);
      expect(mailbox.sent.length).toBe(before);
      const list = await org.admin.browser.get(CAMPAIGNS);
      expect(list.body[0]).toMatchObject({ id: c.id, status: 'PENDING_APPROVAL', audience: 4, createdByMe: true, template: expect.any(String) });
    });

    it('máximo 3 campañas abiertas a la vez', async () => {
      const org = await makeOrg(3);
      for (let i = 0; i < 3; i++) expect((await create(org.admin)).status).toBe(201);
      const res = await create(org.admin);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('TOO_MANY_CAMPAIGNS');
    });

    it('un dominio sin verificar o un aviso desactualizado dejan fuera a la persona', async () => {
      const org = await makeOrg(2); // con el administrador, justo 3
      await prisma.membership.update({ where: { id: org.people[0]!.memberId }, data: { noticeRevision: 0 } });
      expect((await create(org.admin)).body.code).toBe('NOT_ENOUGH_PEOPLE');
      await prisma.membership.update({ where: { id: org.people[0]!.memberId }, data: { noticeRevision: 1 } });
      expect((await create(org.admin)).status).toBe(201);
      await prisma.orgDomain.updateMany({ where: { orgId: org.orgId }, data: { verifiedAt: null, verifiedDomain: null } });
      expect((await create(org.admin)).body.code).toBe('NOT_ENOUGH_PEOPLE');
    });
  });

  describe('aprobar (doble aprobación)', () => {
    it('quien la preparó no puede aprobarla; el gestor tampoco; otro administrador sí', async () => {
      const org = await makeOrg(3);
      const mgr = await join(org, 'CAMPAIGN_MANAGER');
      const second = await join(org, 'ORG_ADMIN');
      const made = await create(org.admin);
      const own = await approve(org.admin, made.body.id);
      expect(own.status).toBe(403);
      expect(own.body.code).toBe('SECOND_PERSON_REQUIRED');
      expect((await approve(mgr, made.body.id)).status).toBe(403);
      expect(await prisma.campaignTarget.count({ where: { campaignId: made.body.id } })).toBe(0);
      expect((await approve(second, made.body.id)).status).toBe(204);
      const c = await prisma.campaign.findUniqueOrThrow({ where: { id: made.body.id } });
      expect(c).toMatchObject({ status: 'APPROVED', approvedById: second.userId });
    });

    it('exige identidad reciente y una campaña pendiente', async () => {
      const org = await makeOrg(3);
      const second = await join(org, 'ORG_ADMIN');
      const made = await create(org.admin);
      await prisma.session.updateMany({ where: { userId: second.userId }, data: { sudoUntil: null } });
      const noSudo = await second.browser.post(`${CAMPAIGNS}/${made.body.id}/approve`, {});
      expect(noSudo.status).toBe(403);
      expect(noSudo.body.code).toBe('REAUTH_REQUIRED');
      expect((await approve(second, made.body.id)).status).toBe(204);
      expect((await approve(second, made.body.id)).status).toBe(409);
    });

    it('dos aprobaciones a la vez: solo una pasa y no se duplican destinatarios', async () => {
      const org = await makeOrg(3);
      const a = await join(org, 'ORG_ADMIN');
      const b = await join(org, 'ORG_ADMIN');
      const made = await create(org.admin);
      await sudo(a);
      await sudo(b);
      const [r1, r2] = await Promise.all([a.browser.post(`${CAMPAIGNS}/${made.body.id}/approve`, {}), b.browser.post(`${CAMPAIGNS}/${made.body.id}/approve`, {})]);
      expect([r1.status, r2.status].toSorted((a, b) => a - b)).toEqual([204, 409]);
      expect(await prisma.campaignTarget.count({ where: { campaignId: made.body.id } })).toBe(6);
    });

    it('fija destinatarios y reparte los envíos dentro de la ventana', async () => {
      const org = await makeOrg(4);
      const { id } = await launch(org, { windowHours: 3 });
      const targets = await targetsOf(id);
      // Los 4 empleados + el administrador que la creó y el segundo (todos son miembros con aviso): 6 personas.
      expect(targets.length).toBe(6);
      const c = await prisma.campaign.findUniqueOrThrow({ where: { id } });
      for (const t of targets) {
        expect(t.status).toBe('SCHEDULED');
        expect(t.scheduledAt.getTime()).toBeGreaterThanOrEqual(c.startAt.getTime() - 1000);
        expect(t.scheduledAt.getTime()).toBeLessThanOrEqual(Math.max(c.startAt.getTime(), c.approvedAt!.getTime()) + 3 * HOUR);
      }
    });
  });

  describe('envío', () => {
    it('envía un correo por persona, solo a miembros de su dominio, con marca de simulacro y enlaces secretos', async () => {
      const org = await makeOrg(3);
      const { id, second } = await launch(org);
      const before = mailbox.sent.length;
      expect(await sender.tick(new Date(), org.orgId)).toBeLessThanOrEqual(5); // lo que ya venció: nada obliga a que haya salido algo
      await sendAll(org);
      const members = [org.admin, second, ...org.people];
      const sent = mailbox.sent.slice(before);
      expect(sent).toHaveLength(members.length);
      expect(new Set(sent.map((m) => m.to))).toEqual(new Set(members.map((m) => m.email)));
      for (const m of sent) {
        expect(m.to.endsWith(`@${org.domain}`)).toBe(true);
        expect(m.text).toContain('Simulacro de entrenamiento contra el phishing');
        expect(m.html).toContain('Simulacro de entrenamiento contra el phishing');
        expect(m.headers).toEqual({ 'X-Training-Simulation': 'yes' });
        expect(m.fromName).toBeTruthy();
        expect(m.text).toMatch(/\/s\/[\w-]{32}/);
        expect(m.text).toMatch(/\/r\/[\w-]{32}/);
        expect(m.text).toContain(org.name);
      }
      const targets = await targetsOf(id);
      expect(targets.every((t) => t.status === 'SENT' && t.sentAt && t.tokenHash)).toBe(true);
      expect((await prisma.campaign.findUniqueOrThrow({ where: { id } })).status).toBe('COMPLETED');
      // En la base solo hay el hash: el enlace del correo es la única copia del secreto.
      for (const m of sent) {
        const token = /\/s\/([\w-]{32})/.exec(m.text)![1]!;
        expect(targets.some((t) => t.tokenHash === createHash('sha256').update(token).digest('hex'))).toBe(true);
        expect(JSON.stringify(targets)).not.toContain(token);
      }
    });

    it('cada correo sale una sola vez aunque el planificador corra varias veces a la vez', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      const before = mailbox.sent.length;
      const later = new Date(Date.now() + 200 * HOUR);
      await Promise.all([sender.tick(later, org.orgId), sender.tick(later, org.orgId), sender.tick(later, org.orgId)]);
      await sendAll(org);
      expect(mailbox.sent.length - before).toBe(5);
      expect(await prisma.campaignTarget.count({ where: { campaignId: id, status: 'SENT' } })).toBe(5);
    });

    it('antes de su hora no sale nada', async () => {
      const org = await makeOrg(3);
      await launch(org, { startAt: new Date(Date.now() + 5 * 24 * HOUR).toISOString() });
      const before = mailbox.sent.length;
      expect(await sender.tick(new Date(), org.orgId)).toBe(0);
      expect(mailbox.sent.length).toBe(before);
    });

    it('justo antes de enviar se vuelven a comprobar las condiciones: salió, aviso viejo, cuenta desactivada o dominio sin verificar', async () => {
      const org = await makeOrg(4);
      const { id } = await launch(org);
      const [left, stale, disabled, ok] = org.people;
      await prisma.membership.delete({ where: { id: left!.memberId } });
      await prisma.membership.update({ where: { id: stale!.memberId }, data: { noticeRevision: 0 } });
      await prisma.user.update({ where: { id: disabled!.userId }, data: { disabledAt: new Date() } });
      const before = mailbox.sent.length;
      await sendAll(org);
      const targets = await targetsOf(id);
      const by = (u: U) => targets.find((t) => t.userId === u.userId)!;
      expect(by(left!)).toMatchObject({ status: 'SKIPPED', skipReason: 'left-org', tokenHash: null });
      expect(by(stale!)).toMatchObject({ status: 'SKIPPED', skipReason: 'notice-outdated' });
      expect(by(disabled!)).toMatchObject({ status: 'SKIPPED', skipReason: 'account-disabled' });
      expect(by(ok!).status).toBe('SENT');
      for (const u of [left!, stale!, disabled!]) expect(mailbox.sent.slice(before).some((m) => m.to === u.email)).toBe(false);
    });

    it('un dominio que deja de estar verificado detiene los envíos de esa organización', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      await prisma.orgDomain.updateMany({ where: { orgId: org.orgId }, data: { verifiedAt: null, verifiedDomain: null } });
      await sendAll(org);
      const targets = await targetsOf(id);
      expect(targets.every((t) => t.status === 'SKIPPED' && t.skipReason === 'domain-unverified')).toBe(true);
    });

    it('si el servidor de correo rechaza, queda FAILED y NO se reintenta', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      mailbox.failNext = true;
      const before = mailbox.sent.length;
      await sendAll(org);
      const targets = await targetsOf(id);
      expect(targets.filter((t) => t.status === 'FAILED')).toHaveLength(1);
      expect(targets.find((t) => t.status === 'FAILED')).toMatchObject({ skipReason: 'send-error', tokenHash: null });
      expect(mailbox.sent.length - before).toBe(targets.length - 1);
      await sendAll(org);
      expect(mailbox.sent.length - before).toBe(targets.length - 1);
    });

    it('un envío atascado mucho tiempo se da por fallido, no se reenvía', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      const [t] = await targetsOf(id);
      await prisma.campaignTarget.update({ where: { id: t!.id }, data: { status: 'SENDING', sentAt: new Date(Date.now() - 30 * 60_000), tokenHash: createHash('sha256').update(`atascado-${run}-${seq}`).digest('hex') } });
      const before = mailbox.sent.length;
      await sendAll(org);
      expect(await prisma.campaignTarget.findUniqueOrThrow({ where: { id: t!.id } })).toMatchObject({ status: 'FAILED', skipReason: 'timeout' });
      expect(mailbox.sent.length - before).toBe(4);
    });

    it('el interruptor global (SIMULATIONS_ENABLED=false) detiene todo', async () => {
      const org = await makeOrg(3);
      await launch(org);
      const spy = vi.spyOn(app.get(ConfigService), 'get').mockImplementation((key: string) => (key === 'SIMULATIONS_ENABLED' ? 'false' : process.env[key]));
      try {
        const before = mailbox.sent.length;
        expect(await sender.tick(new Date(Date.now() + 200 * HOUR), org.orgId)).toBe(0);
        expect(mailbox.sent.length).toBe(before);
      } finally {
        spy.mockRestore();
      }
    });

    it('tope diario por organización: lo que no cabe se aplaza, no se envía', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      // Otra campaña de la misma organización ya envió 2 correos "hoy" (la hora del test va 200 h adelantada).
      const other = await prisma.campaign.create({ data: { orgId: org.orgId, name: 'Antigua', templateId: 'password-expiry', templateVersion: 1, status: 'COMPLETED', createdById: org.admin.userId, startAt: new Date(), windowHours: 1, estimatedAudience: 3 } });
      const sentToday = new Date(Date.now() + 200 * HOUR - 1000);
      await prisma.campaignTarget.createMany({ data: org.people.slice(0, 2).map((p) => ({ campaignId: other.id, userId: p.userId, status: 'SENT' as const, scheduledAt: sentToday, sentAt: sentToday })) });
      const spy = vi.spyOn(app.get(ConfigService), 'get').mockImplementation((key: string) => (key === 'SIMULATIONS_DAILY_CAP' ? '4' : process.env[key]));
      try {
        const before = mailbox.sent.length;
        await sender.tick(new Date(Date.now() + 200 * HOUR), org.orgId);
        // Cupo 4, ya usados 2: solo salen 2 de los 5 y el resto se aplaza una hora.
        expect(mailbox.sent.length - before).toBe(2);
        const targets = await targetsOf(id);
        expect(targets.filter((t) => t.status === 'SENT')).toHaveLength(2);
        const waiting = targets.filter((t) => t.status === 'SCHEDULED');
        expect(waiting).toHaveLength(3);
        for (const t of waiting) expect(t.scheduledAt.getTime()).toBeGreaterThan(Date.now() + 100 * HOUR);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('seguimiento: clic y reporte', () => {
    async function sentCampaign(employees = 3) {
      const org = await makeOrg(employees);
      const { id, second } = await launch(org);
      await sendAll(org);
      await ageSent(id);
      const everyone = [org.admin, second, ...org.people];
      return { org, id, everyone, token: (u: U) => tokenFor(u.email)! };
    }

    it('un clic humano se cuenta una vez y enseña las señales de alarma', async () => {
      const { id, org, token } = await sentCampaign();
      const person = org.people[0]!;
      const res = await click(token(person));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ kind: 'click', orgName: org.name, title: expect.any(String), lessonId: expect.any(String) });
      expect(res.body.flags.length).toBeGreaterThanOrEqual(3);
      const first = (await targetsOf(id)).find((t) => t.userId === person.userId)!;
      expect(first.clickedAt).toBeTruthy();
      await new Promise((r) => setTimeout(r, 15));
      await click(token(person));
      const again = (await targetsOf(id)).find((t) => t.userId === person.userId)!;
      expect(again.clickedAt!.getTime()).toBe(first.clickedAt!.getTime());
      expect(again.botClicks).toBe(0);
    });

    it('los robots no cuentan: sin navegador, programas conocidos y clics instantáneos', async () => {
      const { id, org, token } = await sentCampaign();
      const [a, b, c] = org.people;
      for (const ua of ['curl/8.5.0', 'Mozilla/5.0 (compatible; Proofpoint URL Defense)']) {
        expect((await click(token(a!), new FakeBrowser(app, undefined, ua))).status).toBe(200);
      }
      let t = (await targetsOf(id)).find((x) => x.userId === a!.userId)!;
      expect(t.clickedAt).toBeNull();
      expect(t.botClicks).toBe(2);
      // Llega "al instante" de enviarse
      await prisma.campaignTarget.updateMany({ where: { campaignId: id, userId: b!.userId }, data: { sentAt: new Date() } });
      await click(token(b!));
      t = (await targetsOf(id)).find((x) => x.userId === b!.userId)!;
      expect(t).toMatchObject({ clickedAt: null, botClicks: 1 });
      // Un escáner tampoco "reporta" por la persona
      await report(token(c!), new FakeBrowser(app, undefined, 'python-requests/2.32'));
      t = (await targetsOf(id)).find((x) => x.userId === c!.userId)!;
      expect(t).toMatchObject({ reportedAt: null, botClicks: 1 });
    });

    it('un GET al enlace no cuenta nada (los filtros de correo solo hacen GET)', async () => {
      const { id, org, token } = await sentCampaign();
      const person = org.people[0]!;
      await human().get(`/api/sim/click/${token(person)}`);
      const t = (await targetsOf(id)).find((x) => x.userId === person.userId)!;
      expect(t).toMatchObject({ clickedAt: null, botClicks: 0 });
    });

    it('reportar queda anotado una vez, y el reporte es independiente del clic', async () => {
      const { id, org, token } = await sentCampaign();
      const person = org.people[1]!;
      const res = await report(token(person));
      expect(res.status).toBe(200);
      expect(res.body.kind).toBe('report');
      const t1 = (await targetsOf(id)).find((x) => x.userId === person.userId)!;
      expect(t1.reportedAt).toBeTruthy();
      expect(t1.clickedAt).toBeNull();
      await report(token(person));
      expect((await targetsOf(id)).find((x) => x.userId === person.userId)!.reportedAt!.getTime()).toBe(t1.reportedAt!.getTime());
    });

    it('enlaces desconocidos, mal formados o de un correo que no salió: 404 siempre igual', async () => {
      await sentCampaign();
      const other = await makeOrg(3);
      const l = await launch(other);
      const [unsent] = await targetsOf(l.id);
      // Un enlace que SÍ existe en la base pero de un correo que no salió (sigue programado): también 404.
      const unsentToken = `${run}`.padEnd(32, 'q').slice(0, 32);
      await prisma.campaignTarget.update({ where: { id: unsent!.id }, data: { tokenHash: createHash('sha256').update(unsentToken).digest('hex') } });
      for (const t of [unsentToken, 'x'.repeat(32), 'corto', 'a'.repeat(33), '../../etc/passwd', '%00', 'A'.repeat(32)]) {
        const r = await click(encodeURIComponent(t));
        expect(r.status, t).toBe(404);
        expect(r.body.message).toBe('Enlace no válido');
        expect((await report(encodeURIComponent(t))).status).toBe(404);
      }
    });

    it('la respuesta no revela nada de otras personas ni de la campaña más allá de lo que enseña el aprendizaje', async () => {
      const { org, token } = await sentCampaign();
      const res = await click(token(org.people[0]!));
      expect(Object.keys(res.body).sort()).toEqual(['category', 'flags', 'kind', 'lessonId', 'orgName', 'title']);
    });
  });

  describe('resultados y privacidad', () => {
    async function finished(visibility: 'AGGREGATE' | 'NAMED' = 'AGGREGATE') {
      const org = await makeOrg(4);
      if (visibility === 'NAMED') {
        await sudo(org.admin);
        const res = await org.admin.browser.post('/api/org/settings', { resultsVisibility: 'NAMED' });
        expect(res.status).toBe(200);
        for (const m of org.people) await prisma.membership.update({ where: { id: m.memberId }, data: { noticeRevision: 2 } });
        await prisma.membership.updateMany({ where: { orgId: org.orgId, role: 'ORG_ADMIN' }, data: { noticeRevision: 2 } });
      }
      const { id, second } = await launch(org);
      await sendAll(org);
      await ageSent(id);
      return { org, id, second };
    }

    it('totales: porcentajes sobre lo enviado, robots descartados aparte y NUNCA nombres', async () => {
      const { org, id } = await finished();
      await click(tokenFor(org.people[0]!.email)!);
      await click(tokenFor(org.people[1]!.email)!);
      await report(tokenFor(org.people[2]!.email)!);
      await click(tokenFor(org.people[3]!.email)!, new FakeBrowser(app, undefined, 'curl/8.5.0'));
      const res = await org.admin.browser.get(`${CAMPAIGNS}/${id}/results`);
      expect(res.status).toBe(200);
      expect(res.body.hidden).toBe(false);
      expect(res.body.totals).toMatchObject({ audience: 6, sent: 6, clicked: 2, reported: 1, botFiltered: 1, clickRate: 33, reportRate: 17 });
      expect(res.body.people).toBeNull();
      expect(JSON.stringify(res.body)).not.toContain('Persona');
    });

    it('con visibilidad «con nombre» salen las personas, pero nunca sus correos ni enlaces', async () => {
      const { org, id } = await finished('NAMED');
      await click(tokenFor(org.people[0]!.email)!);
      const res = await org.admin.browser.get(`${CAMPAIGNS}/${id}/results`);
      expect(res.status).toBe(200);
      expect(res.body.people.length).toBe(6);
      expect(res.body.people.some((p: { clicked: boolean }) => p.clicked)).toBe(true);
      const raw = JSON.stringify(res.body);
      expect(raw).not.toMatch(/@/);
      expect(raw).not.toMatch(/tokenHash|\/s\//);
    });

    it('con menos de 3 personas con el aviso al día no se enseña ninguna cifra', async () => {
      const { org, id } = await finished();
      await click(tokenFor(org.people[0]!.email)!);
      for (const m of org.people.slice(0, 3)) await prisma.membership.update({ where: { id: m.memberId }, data: { noticeRevision: 0 } });
      await prisma.membership.updateMany({ where: { orgId: org.orgId, role: 'ORG_ADMIN', userId: { not: org.admin.userId } }, data: { noticeRevision: 0 } });
      const res = await org.admin.browser.get(`${CAMPAIGNS}/${id}/results`);
      expect(res.body).toMatchObject({ hidden: true, totals: null, people: null, withoutNotice: 4 });
    });

    it('cada consulta de resultados queda en el registro de la organización', async () => {
      const { org, id } = await finished();
      await org.admin.browser.get(`${CAMPAIGNS}/${id}/results`);
      const ev = await prisma.auditEvent.findFirst({ where: { orgId: org.orgId, type: 'ORG_REPORT_READ', userId: org.admin.userId }, orderBy: { createdAt: 'desc' } });
      expect(ev?.metadata).toMatchObject({ campaignId: id, kind: 'campaign' });
    });

    it('lector de reportes sí lee los resultados; empleado no', async () => {
      const { org, id } = await finished();
      const viewer = await join(org, 'REPORT_VIEWER');
      expect((await viewer.browser.get(`${CAMPAIGNS}/${id}/results`)).status).toBe(200);
      expect((await org.people[0]!.browser.get(`${CAMPAIGNS}/${id}/results`)).status).toBe(403);
    });

    it('una persona no recibe otra simulación en menos de 3 días', async () => {
      const { org } = await finished();
      const again = await create(org.admin);
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('NOT_ENOUGH_PEOPLE');
    });
  });

  describe('frenar', () => {
    it('pausar detiene los envíos; reanudar (con sudo) no los suelta de golpe', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      const mgr = await join(org, 'CAMPAIGN_MANAGER');
      expect((await mgr.browser.post(`${CAMPAIGNS}/${id}/pause`, {})).status).toBe(204);
      const before = mailbox.sent.length;
      expect(await sender.tick(new Date(Date.now() + 200 * HOUR), org.orgId)).toBe(0);
      expect(mailbox.sent.length).toBe(before);
      expect((await mgr.browser.post(`${CAMPAIGNS}/${id}/pause`, {})).status).toBe(409);
      await prisma.session.updateMany({ where: { userId: mgr.userId }, data: { sudoUntil: null } });
      expect((await mgr.browser.post(`${CAMPAIGNS}/${id}/resume`, {})).status).toBe(403);
      await sudo(mgr);
      expect((await mgr.browser.post(`${CAMPAIGNS}/${id}/resume`, {})).status).toBe(204);
      const t0 = Date.now();
      for (const t of await targetsOf(id)) expect(t.scheduledAt.getTime()).toBeGreaterThan(t0 - 5000);
      expect((await mgr.browser.post(`${CAMPAIGNS}/${id}/resume`, {})).status).toBe(409);
    });

    it('cancelar descarta lo pendiente y no sale nada más; una campaña terminada no se puede cancelar', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      expect((await org.admin.browser.post(`${CAMPAIGNS}/${id}/cancel`, {})).status).toBe(204);
      const targets = await targetsOf(id);
      expect(targets.every((t) => t.status === 'SKIPPED' && t.skipReason === 'cancelled')).toBe(true);
      const before = mailbox.sent.length;
      await sendAll(org);
      expect(mailbox.sent.length).toBe(before);
      expect((await prisma.campaign.findUniqueOrThrow({ where: { id } })).status).toBe('CANCELLED');
      expect((await org.admin.browser.post(`${CAMPAIGNS}/${id}/cancel`, {})).status).toBe(409);
    });

    it('rechazar una campaña pendiente es cancelarla', async () => {
      const org = await makeOrg(3);
      const made = await create(org.admin);
      expect((await org.admin.browser.post(`${CAMPAIGNS}/${made.body.id}/cancel`, {})).status).toBe(204);
      expect((await approve(await join(org, 'ORG_ADMIN'), made.body.id)).status).toBe(409);
    });

    it('el freno de emergencia pausa todas las campañas de la organización y no pide confirmar identidad', async () => {
      const org = await makeOrg(3);
      const a = await launch(org);
      // Una persona no entra en dos campañas a la vez (regla de los 3 días): la segunda se inserta ya aprobada.
      const made = { body: { id: (await prisma.campaign.create({ data: { orgId: org.orgId, name: 'Otra', templateId: 'password-expiry', templateVersion: 1, status: 'APPROVED', createdById: org.admin.userId, startAt: new Date(), windowHours: 1, estimatedAudience: 3 } })).id } };
      await prisma.session.updateMany({ where: { userId: org.admin.userId }, data: { sudoUntil: null } });
      const res = await org.admin.browser.post(`${CAMPAIGNS}/emergency-stop`, {});
      expect(res.status).toBe(200);
      expect(res.body.paused).toBe(2);
      for (const id of [a.id, made.body.id]) expect((await prisma.campaign.findUniqueOrThrow({ where: { id } })).status).toBe('PAUSED');
      const before = mailbox.sent.length;
      expect(await sender.tick(new Date(Date.now() + 200 * HOUR), org.orgId)).toBe(0);
      expect(mailbox.sent.length).toBe(before);
    });

    it('con la organización suspendida no sale nada, y frenar sigue siendo posible', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      await prisma.organization.update({ where: { id: org.orgId }, data: { status: 'SUSPENDED' } });
      const before = mailbox.sent.length;
      expect(await sender.tick(new Date(Date.now() + 200 * HOUR), org.orgId)).toBe(0);
      expect(mailbox.sent.length).toBe(before);
      expect((await org.admin.browser.post(`${CAMPAIGNS}/${id}/pause`, {})).status).toBe(204);
      // pero preparar o aprobar no
      expect((await create(org.admin)).status).toBe(409);
    });

    it('quien no es gestor ni administrador no puede frenar', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      const viewer = await join(org, 'REPORT_VIEWER');
      for (const u of [viewer, org.people[0]!]) {
        expect((await u.browser.post(`${CAMPAIGNS}/${id}/pause`, {})).status).toBe(403);
        expect((await u.browser.post(`${CAMPAIGNS}/${id}/cancel`, {})).status).toBe(403);
        expect((await u.browser.post(`${CAMPAIGNS}/emergency-stop`, {})).status).toBe(403);
      }
    });
  });

  describe('aislamiento entre organizaciones', () => {
    it('otra organización recibe 404 en todo, igual que una campaña inexistente', async () => {
      const a = await makeOrg(3);
      const b = await makeOrg(3);
      const { id } = await launch(a);
      await sudo(b.admin);
      const ghost = '00000000-0000-4000-8000-000000000000';
      for (const [method, path] of [
        ['get', `${CAMPAIGNS}/${id}/results`],
        ['post', `${CAMPAIGNS}/${id}/approve`],
        ['post', `${CAMPAIGNS}/${id}/cancel`],
        ['post', `${CAMPAIGNS}/${id}/pause`],
        ['post', `${CAMPAIGNS}/${id}/resume`],
      ] as const) {
        const real = await (method === 'get' ? b.admin.browser.get(path) : b.admin.browser.post(path, {}));
        const fake = await (method === 'get' ? b.admin.browser.get(path.replace(id, ghost)) : b.admin.browser.post(path.replace(id, ghost), {}));
        expect(real.status, path).toBe(404);
        expect(real.body, path).toEqual(fake.body);
        await sudo(b.admin);
      }
      expect((await b.admin.browser.get(CAMPAIGNS)).body).toEqual([]);
      expect((await prisma.campaign.findUniqueOrThrow({ where: { id } })).status).toBe('APPROVED');
    });

    it('un identificador que no es un UUID: 404', async () => {
      const org = await makeOrg(3);
      for (const bad of ['no-es-uuid', '1', '%00']) expect((await org.admin.browser.get(`${CAMPAIGNS}/${bad}/results`)).status, bad).toBe(404);
    });

    it('freno de emergencia solo pausa las campañas propias', async () => {
      const a = await makeOrg(3);
      const b = await makeOrg(3);
      const la = await launch(a);
      const lb = await launch(b);
      expect((await a.admin.browser.post(`${CAMPAIGNS}/emergency-stop`, {})).body.paused).toBe(1);
      expect((await prisma.campaign.findUniqueOrThrow({ where: { id: la.id } })).status).toBe('PAUSED');
      expect((await prisma.campaign.findUniqueOrThrow({ where: { id: lb.id } })).status).toBe('APPROVED');
    });
  });

  describe('registro y datos', () => {
    it('cada paso queda en el registro de la organización', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      await org.admin.browser.post(`${CAMPAIGNS}/${id}/pause`, {});
      await sudo(org.admin);
      await org.admin.browser.post(`${CAMPAIGNS}/${id}/resume`, {});
      await org.admin.browser.post(`${CAMPAIGNS}/${id}/cancel`, {});
      const types = (await prisma.auditEvent.findMany({ where: { orgId: org.orgId, type: { in: ['CAMPAIGN_CREATED', 'CAMPAIGN_APPROVED', 'CAMPAIGN_PAUSED', 'CAMPAIGN_RESUMED', 'CAMPAIGN_CANCELLED'] } } })).map((e) => e.type);
      for (const t of ['CAMPAIGN_CREATED', 'CAMPAIGN_APPROVED', 'CAMPAIGN_PAUSED', 'CAMPAIGN_RESUMED', 'CAMPAIGN_CANCELLED']) expect(types).toContain(t);
      const log = await org.admin.browser.get('/api/org/audit');
      expect(log.status).toBe(200);
      expect(JSON.stringify(log.body)).toContain('CAMPAIGN_APPROVED');
    });

    it('descargar mis datos incluye lo que se anotó de mí en las simulaciones, y nunca el enlace secreto', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      await sendAll(org);
      await ageSent(id);
      const person = org.people[0]!;
      const token = tokenFor(person.email)!;
      await click(token);
      await sudo(person);
      const res = await person.browser.get('/api/account/export');
      expect(res.status).toBe(200);
      expect(res.body.simulations).toEqual([expect.objectContaining({ status: 'SENT', campaignName: 'Campaña de prueba', orgName: org.name, templateId: 'password-expiry', clickedAt: expect.any(String), reportedAt: null })]);
      const raw = JSON.stringify(res.body);
      expect(raw).not.toContain(token);
      expect(raw).not.toContain('tokenHash');
      expect(raw).not.toContain(createHash('sha256').update(token).digest('hex'));
    });

    it('eliminar mi cuenta borra mis envíos y clics; la campaña sigue', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      await sendAll(org);
      const person = org.people[0]!;
      await prisma.user.delete({ where: { id: person.userId } });
      expect(await prisma.campaignTarget.count({ where: { campaignId: id, userId: person.userId } })).toBe(0);
      expect(await prisma.campaign.count({ where: { id } })).toBe(1);
    });
  });
  describe('lagunas detectadas con mutaciones', () => {
    it('al reanudar, lo que venció durante la pausa se reparte en la hora siguiente y no sale de golpe', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      expect((await org.admin.browser.post(`${CAMPAIGNS}/${id}/pause`, {})).status).toBe(204);
      // Durante la pausa vencieron todos los envíos (hace entre 1 y 5 horas).
      for (const [i, t] of (await targetsOf(id)).entries()) await prisma.campaignTarget.update({ where: { id: t.id }, data: { scheduledAt: new Date(Date.now() - (i + 1) * HOUR) } });
      await sudo(org.admin);
      expect((await org.admin.browser.post(`${CAMPAIGNS}/${id}/resume`, {})).status).toBe(204);
      const now = Date.now();
      const after = await targetsOf(id);
      for (const t of after) {
        expect(t.scheduledAt.getTime()).toBeGreaterThan(now - 5_000);
        expect(t.scheduledAt.getTime()).toBeLessThan(now + HOUR + 5_000);
      }
      expect(new Set(after.map((t) => t.scheduledAt.getTime())).size).toBeGreaterThan(1);
      // Y aún no ha llegado su hora: un envío ahora mismo no manda nada.
      const before = mailbox.sent.length;
      expect(await sender.tick(new Date(Date.now() - 1000), org.orgId)).toBe(0);
      expect(mailbox.sent.length).toBe(before);
    });

    it('un correo de otro dominio o una cuenta desactivada no cuentan como destinatarios al preparar', async () => {
      const org = await makeOrg(3); // con el administrador, 4
      await prisma.user.update({ where: { id: org.people[0]!.userId }, data: { email: emails.next().replace('@test.local', '@otro-dominio.example') } });
      expect((await create(org.admin)).status).toBe(201);
      expect((await prisma.campaign.findFirstOrThrow({ where: { orgId: org.orgId } })).estimatedAudience).toBe(3);
      await prisma.user.update({ where: { id: org.people[1]!.userId }, data: { disabledAt: new Date() } });
      const res = await create(org.admin);
      expect(res.status).toBe(409); // quedan 2
      expect(res.body.code).toBe('NOT_ENOUGH_PEOPLE');
    });

    it('el descanso de 3 días: a los 2 días sigue sin poder recibir otra; a los 4 ya sí', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      await sendAll(org);
      const move = (days: number) => prisma.campaignTarget.updateMany({ where: { campaignId: id }, data: { scheduledAt: new Date(Date.now() - days * 24 * HOUR) } });
      await move(2);
      expect((await create(org.admin)).body.code).toBe('NOT_ENOUGH_PEOPLE');
      await move(4);
      expect((await create(org.admin)).status).toBe(201);
    });

    it('si la plantilla cambió de versión desde que se aprobó, esos envíos se omiten', async () => {
      const org = await makeOrg(3);
      const { id } = await launch(org);
      await prisma.campaign.update({ where: { id }, data: { templateVersion: 999 } });
      const before = mailbox.sent.length;
      await sendAll(org);
      expect(mailbox.sent.length).toBe(before);
      expect((await targetsOf(id)).every((t) => t.status === 'SKIPPED' && t.skipReason === 'template-gone')).toBe(true);
    });

    it('los enlaces públicos tienen límite de peticiones por IP', async () => {
      const b = human();
      let last = 0;
      for (let i = 0; i < 61; i++) last = (await b.post(`/api/sim/click/${'z'.repeat(32)}`)).status;
      expect(last).toBe(429);
    });
  });
});
