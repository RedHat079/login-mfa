import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { generate } from 'otplib';
import { DomainVerifier } from '../src/org/domain-verifier.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { Role } from '../src/generated/prisma/enums.js';
import { createTestApp, enterStaffPortal, FakeBrowser, mailboxOf, setPlan, signUpVerified, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Mis datos: descargar y eliminar la cuenta (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('dat');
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

  async function approve(orgId: string) {
    const admin = await platformAdmin();
    await sudo(admin);
    expect((await admin.browser.post(`/api/admin/orgs/${orgId}/approve`, {})).status).toBe(204);
    await setPlan(app, orgId);
  }
  const orgIdOf = async (u: U) => (await prisma.membership.findUniqueOrThrow({ where: { userId: u.userId } })).orgId;
  type Org = { admin: U; orgId: string; domain: string };
  async function makeOrg(): Promise<Org> {
    const domain = newDomain();
    const admin = await makeUser(domain);
    expect((await admin.browser.post('/api/org', { name: `Empresa ${seq}`, acceptNotice: true })).status).toBe(204);
    const orgId = await orgIdOf(admin);
    await approve(orgId);
    await sudo(admin);
    const added = await admin.browser.post('/api/org/domains', { domain });
    dns.set(domain, added.body.record.value);
    expect((await admin.browser.post(`/api/org/domains/${added.body.id}/verify`, {})).status).toBe(200);
    return { admin, orgId, domain };
  }
  const invite = async (org: Org, email: string, role = 'EMPLOYEE') => {
    await sudo(org.admin);
    return org.admin.browser.post('/api/org/members/invite', { email, role });
  };
  const login = (b: FakeBrowser, email: string, portal?: string) => b.post('/api/auth/login', { email, password, ...(portal && { portal }) });
  const fresh = async () => {
    const b = new FakeBrowser(app);
    await b.get('/api/auth/session');
    return b;
  };
  const resetStep = (u: U) => prisma.user.update({ where: { id: u.userId }, data: { mfaLastUsedStep: null } });

  // ─────────────────────────────────────────────────────────────

  const exportOf = (u: U) => u.browser.get('/api/account/export');
  const del = (u: U, confirm: unknown = 'ELIMINAR') => u.browser.post('/api/account/delete', { confirm });
  const exists = async (u: U) => (await prisma.user.count({ where: { id: u.userId } })) === 1;
  async function join(org: Org, role = 'EMPLOYEE'): Promise<U> {
    const u = await makeUser(org.domain);
    const inv = await invite(org, u.email, role);
    expect((await u.browser.post(`/api/org/my-invitations/${inv.body.id}/accept`, { acceptNotice: true })).status).toBe(204);
    return u;
  }

  describe('descargar mis datos', () => {
    it('sin sesión: 401; sin confirmar la identidad: 403 REAUTH_REQUIRED', async () => {
      expect((await (await fresh()).get('/api/account/export')).status).toBe(401);
      const u = await makeUser();
      const res = await exportOf(u);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('REAUTH_REQUIRED');
    });

    it('trae todo lo suyo, como archivo descargable que no se guarda en caché, y queda registrado', async () => {
      const u = await makeUser();
      await u.browser.post('/api/training/lessons/phishing-basics/quiz', { answers: [0, 0, 0, 0] });
      await sudo(u);
      const res = await exportOf(u);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="mis-datos-\d{4}-\d{2}-\d{2}\.json"$/);
      const d = res.body;
      expect(d.account).toMatchObject({ id: u.userId, email: u.email, role: 'USER', mfaEnabled: true, recoveryCodesLeft: 10 });
      expect(d.sessions.length).toBeGreaterThan(0);
      expect(d.sessions[0]).toHaveProperty('ip');
      expect(d.knownDevices.length).toBeGreaterThan(0);
      expect(d.training).toEqual([expect.objectContaining({ lessonId: 'phishing-basics', attempts: 1 })]);
      expect(d.activity.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['REGISTER', 'LOGIN_PASSWORD_OK']));
      expect(d.organization).toBeNull();
      expect(await prisma.auditEvent.count({ where: { userId: u.userId, type: 'ACCOUNT_EXPORTED' } })).toBe(1);
    });

    it('NUNCA incluye contraseña, secretos, hashes de tokens ni códigos', async () => {
      const u = await makeUser();
      await sudo(u);
      const dump = JSON.stringify((await exportOf(u)).body);
      expect(dump).not.toMatch(/passwordHash|mfaSecret|mfaPending|tokenHash|codeHash|argon2|mfaLastUsedStep/);
      expect(dump).not.toContain(u.secret);
    });

    it('incluye su organización e invitaciones, pero ningún dato de otras personas (ni siquiera siendo administrador)', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      await sudo(org.admin);
      const d = (await exportOf(org.admin)).body;
      expect(d.organization).toMatchObject({ role: 'ORG_ADMIN', org: { status: 'ACTIVE' } });
      const dump = JSON.stringify(d);
      expect(dump).not.toContain(emp.email);
      expect(dump).not.toContain(emp.userId);
      expect(dump).not.toContain(platform.userId); // quien aprobó su organización
      await sudo(emp);
      const e = (await exportOf(emp)).body;
      expect(e.invitations).toEqual([expect.objectContaining({ role: 'EMPLOYEE', usedAt: expect.any(String) })]);
      expect(JSON.stringify(e)).not.toContain(org.admin.email);
    });

    it('el equipo de la plataforma también puede descargar sus datos (desde su entrada)', async () => {
      const s = await makeUser('test.local', 'SUPPORT');
      await sudo(s);
      expect((await exportOf(s)).status).toBe(200);
    });
  });

  describe('eliminar mi cuenta', () => {
    it('sin confirmar la identidad: 403 y no se borra nada', async () => {
      const u = await makeUser();
      expect((await del(u)).status).toBe(403);
      expect(await exists(u)).toBe(true);
    });

    it.each([['sin confirmación', undefined], ['otra palabra', 'eliminar'], ['vacío', ''], ['con espacios', ' ELIMINAR ']])('%s: 400 y no se borra nada', async (_n, confirm) => {
      const u = await makeUser();
      await sudo(u);
      const res = await u.browser.post('/api/account/delete', confirm === undefined ? {} : { confirm });
      expect(res.status).toBe(400);
      expect(await exists(u)).toBe(true);
    });

    it('borra la cuenta y todos sus datos personales; la sesión se cierra en todos los dispositivos; llega un aviso', async () => {
      const u = await makeUser();
      await u.browser.post('/api/training/lessons/phishing-basics/quiz', { answers: [0, 0, 0, 0] });
      const other = await fresh();
      await resetStep(u);
      await login(other, u.email);
      await other.post('/api/auth/mfa/verify', { code: await generate({ secret: u.secret }) });
      expect((await other.get('/api/users/me')).status).toBe(200);
      await prisma.loginAttempt.create({ data: { emailHash: createHash('sha256').update(u.email).digest('hex'), failures: 2, lastFailureAt: new Date() } });

      await sudo(u);
      expect((await del(u)).status).toBe(204);

      expect(await exists(u)).toBe(false);
      for (const n of [
        await prisma.session.count({ where: { userId: u.userId } }),
        await prisma.knownDevice.count({ where: { userId: u.userId } }),
        await prisma.recoveryCode.count({ where: { userId: u.userId } }),
        await prisma.emailToken.count({ where: { userId: u.userId } }),
        await prisma.lessonProgress.count({ where: { userId: u.userId } }),
        await prisma.loginAttempt.count({ where: { emailHash: createHash('sha256').update(u.email).digest('hex') } }),
      ]) expect(n).toBe(0);
      expect(u.browser.cookies.has('__Host-sid')).toBe(false);
      expect((await u.browser.get('/api/users/me')).status).toBe(401);
      expect((await other.get('/api/users/me')).status).toBe(401);
      expect(mailboxOf(app).to(u.email).some((m) => m.subject === 'Tu cuenta fue eliminada')).toBe(true);
    });

    it('la traza de seguridad se conserva solo con el identificador (ya sin nombre ni correo detrás)', async () => {
      const u = await makeUser();
      await sudo(u);
      await del(u);
      const ev = await prisma.auditEvent.findFirstOrThrow({ where: { userId: u.userId, type: 'ACCOUNT_DELETED' } });
      expect(ev.metadata).toEqual({ orgDeleted: false });
      expect(await prisma.user.findUnique({ where: { id: u.userId } })).toBeNull();
    });

    it('con el mismo correo se puede crear una cuenta nueva, que empieza de cero', async () => {
      const u = await makeUser();
      await sudo(u);
      await del(u);
      const b = await fresh();
      expect((await b.post('/api/auth/register', { name: 'Otra vez', email: u.email, password })).status).toBe(202);
      const again = await prisma.user.findUniqueOrThrow({ where: { email: u.email } });
      userIds.push(again.id);
      expect(again.id).not.toBe(u.userId);
      expect(again.emailVerifiedAt).toBeNull();
    });

    it('el equipo de la plataforma no puede eliminarse a sí mismo: 409', async () => {
      const s = await makeUser('test.local', 'OWNER');
      await sudo(s);
      const res = await del(s);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('STAFF_CANNOT_SELF_DELETE');
      expect(await exists(s)).toBe(true);
    });

    it('el último administrador de una organización con más gente: 409 y no se borra nada', async () => {
      const org = await makeOrg();
      await join(org);
      await sudo(org.admin);
      const res = await del(org.admin);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('LAST_ORG_ADMIN');
      expect(await exists(org.admin)).toBe(true);
      expect(await prisma.organization.count({ where: { id: org.orgId } })).toBe(1);
    });

    it('con otro administrador, puede irse: la organización sigue', async () => {
      const org = await makeOrg();
      const second = await join(org, 'ORG_ADMIN');
      await sudo(org.admin);
      expect((await del(org.admin)).status).toBe(204);
      expect(await prisma.organization.count({ where: { id: org.orgId } })).toBe(1);
      expect((await prisma.membership.findUniqueOrThrow({ where: { userId: second.userId } })).role).toBe('ORG_ADMIN');
    });

    it('si es la única persona de su organización, la organización se elimina con la cuenta', async () => {
      const org = await makeOrg();
      await sudo(org.admin);
      await org.admin.browser.post('/api/org/training/assign', { lessonId: 'phishing-basics' });
      expect((await del(org.admin)).status).toBe(204);
      expect(await prisma.organization.count({ where: { id: org.orgId } })).toBe(0);
      expect(await prisma.orgDomain.count({ where: { orgId: org.orgId } })).toBe(0);
      expect(await prisma.trainingAssignment.count({ where: { orgId: org.orgId } })).toBe(0);
      const ev = await prisma.auditEvent.findFirstOrThrow({ where: { userId: org.admin.userId, type: 'ACCOUNT_DELETED' } });
      expect(ev).toMatchObject({ orgId: org.orgId, metadata: { orgDeleted: true } });
    });

    it('un empleado se va: su pertenencia, progreso e invitaciones desaparecen; la organización sigue', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      await sudo(emp);
      expect((await del(emp)).status).toBe(204);
      expect(await prisma.membership.count({ where: { userId: emp.userId } })).toBe(0);
      expect(await prisma.orgInvitation.count({ where: { email: emp.email } })).toBe(0);
      expect(await prisma.organization.count({ where: { id: org.orgId } })).toBe(1);
      expect((await org.admin.browser.get('/api/org/members')).body.members.some((m: { email: string }) => m.email === emp.email)).toBe(false);
    });

    it('las invitaciones pendientes a su correo se borran (son datos de esa persona)', async () => {
      const org = await makeOrg();
      const u = await makeUser(org.domain);
      await invite(org, u.email);
      await sudo(u);
      expect((await del(u)).status).toBe(204);
      expect(await prisma.orgInvitation.count({ where: { email: u.email } })).toBe(0);
    });
  });
});
