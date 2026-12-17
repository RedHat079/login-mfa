import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { generate } from 'otplib';
import { DomainVerifier } from '../src/org/domain-verifier.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { Role } from '../src/generated/prisma/enums.js';
import { createTestApp, enterStaffPortal, FakeBrowser, setPlan, signUpVerified, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Plantillas de simulación (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('sim');
  const usedEmails: string[] = [];
  const userIds: string[] = [];
  const password = 'clave-de-prueba-segura-123';
  const run = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  let seq = 0;
  const newDomain = () => `d${run}x${++seq}.example`;

  /** DNS de mentira: dominio → valor del registro TXT que "publicó" su dueño. */
  const dns = new Map<string, string>();

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const verifier = app.get(DomainVerifier);
    verifier.isVerified = async (domain, token) => dns.get(domain) === `loginmfa-verify=${token}`;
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
      await enterStaffPortal(app, browser, { email, password, secret, userId: user.id }); // el equipo entra por su puerta
    }
    return { email, userId: user.id, secret, browser };
  }

  /**
   * Activa el modo sudo de la cuenta. El flujo real (contraseña + código) ya lo prueba account.e2e-spec; aquí se
   * activa directamente porque ese endpoint tiene su propio límite (10 cada 15 min por IP) y estos tests lo repiten mucho.
   */
  async function sudo(u: U) {
    await prisma.session.updateMany({ where: { userId: u.userId }, data: { sudoUntil: new Date(Date.now() + 4 * 60_000) } });
  }

  let platform: U;
  const platformAdmin = async () => (platform ??= await makeUser('test.local', 'SECURITY_ADMIN'));

  async function approve(orgId: string, by?: U) {
    const admin = by ?? (await platformAdmin());
    await sudo(admin);
    const res = await admin.browser.post(`/api/admin/orgs/${orgId}/approve`, {});
    expect(res.status).toBe(204);
    await setPlan(app, orgId);
  }

  const orgIdOf = async (u: U) => (await prisma.membership.findUniqueOrThrow({ where: { userId: u.userId } })).orgId;

  type Org = { admin: U; orgId: string; domain: string; name: string };

  /** Organización activa con un dominio verificado y su administrador. */
  async function makeOrg(opts: { verified?: boolean; approved?: boolean } = {}): Promise<Org> {
    const { verified = true, approved = true } = opts;
    const domain = newDomain();
    const admin = await makeUser(domain);
    const name = `Empresa ${seq}`;
    expect((await admin.browser.post('/api/org', { name, acceptNotice: true })).status).toBe(204);
    const orgId = await orgIdOf(admin);
    if (approved) await approve(orgId);
    await sudo(admin);
    const added = await admin.browser.post('/api/org/domains', { domain });
    expect(added.status).toBe(200);
    if (verified) {
      dns.set(domain, added.body.record.value);
      expect((await admin.browser.post(`/api/org/domains/${added.body.id}/verify`, {})).status).toBe(200);
    }
    return { admin, orgId, domain, name };
  }

  const invite = async (org: Org, email: string, role = 'EMPLOYEE') => {
    await sudo(org.admin);
    return org.admin.browser.post('/api/org/members/invite', { email, role });
  };

  /** Una persona nueva, invitada con un rol y que ya aceptó. */
  async function join(org: Org, role: 'ORG_ADMIN' | 'CAMPAIGN_MANAGER' | 'REPORT_VIEWER' | 'EMPLOYEE' = 'EMPLOYEE'): Promise<U & { memberId: string }> {
    const u = await makeUser(org.domain);
    const inv = await invite(org, u.email, role);
    expect(inv.status).toBe(200);
    expect((await u.browser.post(`/api/org/my-invitations/${inv.body.id}/accept`, { acceptNotice: true })).status).toBe(204);
    const m = await prisma.membership.findUniqueOrThrow({ where: { userId: u.userId } });
    return { ...u, memberId: m.id };
  }


  const list = (u: U) => u.browser.get('/api/org/simulations/templates');
  const preview = (u: U, id: string) => u.browser.get(`/api/org/simulations/templates/${encodeURIComponent(id)}`);

  describe('plantillas de simulación', () => {
    it('sin sesión: 401', async () => {
      const anon = new FakeBrowser(app);
      expect((await anon.get('/api/org/simulations/templates')).status).toBe(401);
      expect((await anon.get('/api/org/simulations/templates/password-expiry')).status).toBe(401);
    });

    it('quien no pertenece a una organización: 404', async () => {
      const u = await makeUser();
      expect((await list(u)).status).toBe(404);
      expect((await preview(u, 'password-expiry')).status).toBe(404);
    });

    it('el administrador ve el catálogo, con el asunto ya con el nombre de SU organización', async () => {
      const org = await makeOrg();
      const res = await list(org.admin);
      expect(res.status).toBe(200);
      expect(res.body.length).toBeGreaterThanOrEqual(8);
      const alert = res.body.find((t: { id: string }) => t.id === 'new-login-alert');
      expect(alert.subject).toContain(org.name);
      expect(alert.subject).not.toContain('{{');
      for (const t of res.body) expect(Object.keys(t).sort()).toEqual(['category', 'categoryLabel', 'difficulty', 'id', 'sender', 'subject', 'title']);
    });

    it('la vista previa trae el correo y las señales, con la marca de simulacro y sin ningún marcador sin resolver', async () => {
      const org = await makeOrg();
      const res = await preview(org.admin, 'shared-document');
      expect(res.status).toBe(200);
      expect(res.body.footer).toContain('Simulacro de entrenamiento');
      expect(res.body.footer).toContain(org.name);
      expect(res.body.flags.length).toBeGreaterThanOrEqual(3);
      expect(res.body.paragraphs.join(' ')).toContain(org.name);
      expect(JSON.stringify(res.body)).not.toContain('{{');
    });

    it('la vista previa NO trae enlaces: lo que se ve no se puede usar para atacar', async () => {
      const org = await makeOrg();
      const all = (await list(org.admin)).body;
      for (const t of all) {
        const body = JSON.stringify((await preview(org.admin, t.id)).body);
        expect(body).not.toMatch(/https?:/i);
        expect(body).not.toContain('html');
        expect(body).not.toContain('simulacro.invalid');
      }
    });

    it('una plantilla que no existe: 404, también con caracteres raros', async () => {
      const org = await makeOrg();
      for (const id of ['no-existe', '..%2F..%2Fetc', '%00', 'PASSWORD-EXPIRY']) expect((await preview(org.admin, id)).status).toBe(404);
    });

    it('permisos por rol: administrador y gestor de campañas sí; lector de reportes y empleado no', async () => {
      const org = await makeOrg();
      const mgr = await join(org, 'CAMPAIGN_MANAGER');
      const viewer = await join(org, 'REPORT_VIEWER');
      const emp = await join(org);
      for (const u of [org.admin, mgr]) {
        expect((await list(u)).status).toBe(200);
        expect((await preview(u, 'mailbox-full')).status).toBe(200);
      }
      for (const u of [viewer, emp]) {
        expect((await list(u)).status).toBe(403);
        expect((await preview(u, 'mailbox-full')).status).toBe(403);
      }
    });

    it('no pide modo sudo (es solo lectura)', async () => {
      const org = await makeOrg();
      await prisma.session.updateMany({ where: { userId: org.admin.userId }, data: { sudoUntil: null } });
      expect((await list(org.admin)).status).toBe(200);
    });

    it('organización pendiente o suspendida: 409', async () => {
      const pending = await makeOrg({ approved: false });
      expect((await list(pending.admin)).status).toBe(409);
      const org = await makeOrg();
      await prisma.organization.update({ where: { id: org.orgId }, data: { status: 'SUSPENDED' } });
      expect((await list(org.admin)).status).toBe(409);
      expect((await preview(org.admin, 'mailbox-full')).status).toBe(409);
    });

    it('cada organización ve su propio nombre, nunca el de otra', async () => {
      const a = await makeOrg();
      const b = await makeOrg();
      const pa = JSON.stringify((await preview(a.admin, 'shared-document')).body);
      const pb = JSON.stringify((await preview(b.admin, 'shared-document')).body);
      expect(pa).toContain(a.name);
      expect(pa).not.toContain(b.name);
      expect(pb).toContain(b.name);
      expect(pb).not.toContain(a.name);
    });

    it('un nombre de organización con símbolos raros sale como texto, sin marcadores ni HTML interpretado', async () => {
      const org = await makeOrg();
      await sudo(org.admin);
      expect((await org.admin.browser.post('/api/org/settings', { name: 'Acme {{link}} <b>x</b>' })).status).toBe(200);
      const res = await preview(org.admin, 'shared-document');
      expect(res.status).toBe(200);
      const body = JSON.stringify(res.body);
      expect(body).not.toContain('{{');
      expect(body).not.toContain('<b>');
    });
  });
});
