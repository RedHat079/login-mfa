import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { generate } from 'otplib';
import { grantRole } from '../src/authz/grant-role.js';
import { OrgService } from '../src/org/org.service.js';
import { DomainVerifier } from '../src/org/domain-verifier.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { Role } from '../src/generated/prisma/enums.js';
import { createTestApp, enterStaffPortal, FakeBrowser, setPlan, signUpVerified, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Perfiles y entradas (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('prf');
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
  const me = async (u: U) => (await u.browser.get('/api/users/me')).body;
  const login = (b: FakeBrowser, email: string, portal?: string) => b.post('/api/auth/login', { email, password, ...(portal && { portal }) });
  const fresh = async () => {
    const b = new FakeBrowser(app);
    await b.get('/api/auth/session');
    return b;
  };
  const resetStep = (u: U) => prisma.user.update({ where: { id: u.userId }, data: { mfaLastUsedStep: null } });

  // ─────────────────────────────────────────────────────────────

  describe('registro: para qué viene la persona', () => {
    it.each(['PERSONAL', 'ORGANIZATION', 'INVITED'])('guarda la intención %s, sin conceder nada', async (intent) => {
      const b = await fresh();
      const email = emails.next();
      usedEmails.push(email);
      expect((await b.post('/api/auth/register', { name: 'X', email, password, intent })).status).toBe(202);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      userIds.push(user.id);
      expect(user).toMatchObject({ signupIntent: intent, role: 'USER' });
      expect(await prisma.membership.count({ where: { userId: user.id } })).toBe(0);
    });

    it('sin intención: PERSONAL', async () => {
      const u = await makeUser();
      expect((await prisma.user.findUniqueOrThrow({ where: { id: u.userId } })).signupIntent).toBe('PERSONAL');
    });

    it('una intención inventada (o un intento de colarse como equipo) se rechaza con 400', async () => {
      const b = await fresh();
      for (const intent of ['STAFF', 'OWNER', 'ORG_ADMIN', '', 3]) {
        const email = emails.next();
        usedEmails.push(email);
        expect((await b.post('/api/auth/register', { name: 'X', email, password, intent })).status).toBe(400);
      }
    });

    it('re-registrar un correo sin verificar actualiza también la intención (gana el último)', async () => {
      const b = await fresh();
      const email = emails.next();
      usedEmails.push(email);
      await b.post('/api/auth/register', { name: 'X', email, password, intent: 'ORGANIZATION' });
      await b.post('/api/auth/register', { name: 'Y', email, password, intent: 'INVITED' });
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      userIds.push(user.id);
      expect(user.signupIntent).toBe('INVITED');
    });
  });

  describe('perfil (se deduce de datos reales)', () => {
    it('cuenta normal: PERSONAL, entrada de miembros', async () => {
      const u = await makeUser();
      expect((await me(u)).profile).toEqual({ kind: 'PERSONAL', portal: 'MEMBER', signupIntent: 'PERSONAL', pendingInvitations: 0, org: null });
    });

    it('administrador de organización: ORG_MANAGER con su organización y sus permisos', async () => {
      const org = await makeOrg();
      const p = (await me(org.admin)).profile;
      expect(p.kind).toBe('ORG_MANAGER');
      expect(p.org).toMatchObject({ status: 'ACTIVE', role: 'ORG_ADMIN', noticeCurrent: true });
      expect(p.org.permissions).toContain('training:assign');
    });

    it('invitación pendiente: se cuenta; al aceptarla pasa a EMPLOYEE con solo sus permisos', async () => {
      const org = await makeOrg();
      const u = await makeUser(org.domain);
      const inv = await invite(org, u.email);
      expect((await me(u)).profile).toMatchObject({ kind: 'PERSONAL', pendingInvitations: 1 });
      expect((await u.browser.post(`/api/org/my-invitations/${inv.body.id}/accept`, { acceptNotice: true })).status).toBe(204);
      const p = (await me(u)).profile;
      expect(p).toMatchObject({ kind: 'EMPLOYEE', pendingInvitations: 0 });
      expect([...p.org.permissions].sort((a: string, b: string) => a.localeCompare(b))).toEqual(['myorg:leave', 'myorg:read']);
    });

    it('las invitaciones de una organización suspendida no se cuentan', async () => {
      const org = await makeOrg();
      const u = await makeUser(org.domain);
      await invite(org, u.email);
      await prisma.organization.update({ where: { id: org.orgId }, data: { status: 'SUSPENDED' } });
      expect((await me(u)).profile.pendingInvitations).toBe(0);
    });

    it('equipo de la plataforma: STAFF, entrada del equipo, sin organización', async () => {
      const s = await makeUser('test.local', 'SUPPORT');
      expect((await me(s)).profile).toMatchObject({ kind: 'STAFF', portal: 'STAFF', org: null, pendingInvitations: 0 });
    });

    it('la intención de registro no cambia el perfil: decir "empresa" no te hace administrador', async () => {
      const u = await makeUser();
      await prisma.user.update({ where: { id: u.userId }, data: { signupIntent: 'ORGANIZATION' } });
      expect((await me(u)).profile).toMatchObject({ kind: 'PERSONAL', signupIntent: 'ORGANIZATION', org: null });
      expect((await u.browser.get('/api/org/members')).status).toBe(404);
    });
  });

  describe('dos entradas: miembros y equipo', () => {
    /** La respuesta a una contraseña mala: la puerta equivocada tiene que ser indistinguible. */
    const rejected = { statusCode: 401, message: 'Credenciales inválidas', error: 'Unauthorized' };

    it('una cuenta del equipo NO entra por la entrada de miembros, y la respuesta no lo delata (auditado)', async () => {
      const s = await makeUser('test.local', 'SECURITY_ADMIN');
      const browser = await fresh();
      const res = await login(browser, s.email);
      expect(res.status).toBe(401);
      expect(res.body).toEqual(rejected);
      expect((await browser.get('/api/users/me')).status).toBe(401);
      const ev = await prisma.auditEvent.findFirstOrThrow({ where: { userId: s.userId, type: 'LOGIN_FAILURE' }, orderBy: { createdAt: 'desc' } });
      expect(ev.metadata).toMatchObject({ reason: 'wrong_portal', portal: 'MEMBER' });
    });

    it('una cuenta normal NO entra por la entrada del equipo, con la misma respuesta', async () => {
      const u = await makeUser();
      const res = await login(await fresh(), u.email, 'STAFF');
      expect(res.status).toBe(401);
      expect(res.body).toEqual(rejected);
    });

    it('con la contraseña mal, las dos entradas responden lo mismo: no revelan quién es del equipo', async () => {
      const s = await makeUser('test.local', 'SECURITY_ADMIN');
      const u = await makeUser();
      const ghost = `nadie-${run}@test.local`; // propio de esta ejecución: otros tests no le suman intentos
      usedEmails.push(ghost);
      const bad = async (email: string, portal: string) => (await (await fresh()).post('/api/auth/login', { email, password: 'incorrecta-123456', portal }));
      const answers = await Promise.all([bad(s.email, 'MEMBER'), bad(s.email, 'STAFF'), bad(u.email, 'MEMBER'), bad(u.email, 'STAFF'), bad(ghost, 'STAFF')]);
      for (const r of answers) expect([r.status, r.body.message]).toEqual([401, 'Credenciales inválidas']);
    });

    it('una entrada inventada se rechaza con 400', async () => {
      const u = await makeUser();
      expect((await login(await fresh(), u.email, 'ADMIN')).status).toBe(400);
    });

    it('la entrada se conserva al completar el MFA', async () => {
      const s = await makeUser('test.local', 'SUPPORT');
      const b = await fresh();
      await resetStep(s);
      expect((await login(b, s.email, 'STAFF')).body).toEqual({ stage: 'MFA_PENDING' });
      expect((await b.get('/api/auth/session')).body).toEqual({ stage: 'MFA_PENDING', portal: 'STAFF' });
      expect((await b.post('/api/auth/mfa/verify', { code: await generate({ secret: s.secret }) })).status).toBe(200);
      expect((await b.get('/api/auth/session')).body).toEqual({ stage: 'AUTHENTICATED', portal: 'STAFF' });
      expect((await b.get('/api/admin/users')).status).toBe(200);
    });

    it('una sesión del equipo no usa el área de miembros (organización, capacitación, plantillas) y sí su cuenta', async () => {
      const s = await makeUser('test.local', 'OWNER');
      for (const path of ['/api/org', '/api/training/lessons', '/api/org/training/report', '/api/org/simulations/templates']) {
        const res = await s.browser.get(path);
        expect([path, res.status, res.body.code]).toEqual([path, 403, 'FORBIDDEN']);
      }
      expect((await s.browser.get('/api/account/security')).status).toBe(200);
      expect((await s.browser.get('/api/users/me')).status).toBe(200);
      const denied = await prisma.auditEvent.findMany({ where: { userId: s.userId, type: 'AUTHZ_DENIED' } });
      expect(denied.length).toBe(4);
      expect(denied.every((e) => (e.metadata as { reason: string }).reason === 'wrong-portal')).toBe(true);
    });

    it('una sesión de miembro no usa el área del equipo', async () => {
      const u = await makeUser();
      for (const path of ['/api/admin/users', '/api/admin/orgs', '/api/admin/audit', '/api/admin/mfa-resets']) {
        expect((await u.browser.get(path)).status).toBe(403);
      }
    });
  });

  describe('sesiones del equipo: más cortas', () => {
    it('duran 4 horas como máximo (miembros: 8)', async () => {
      const s = await makeUser('test.local', 'SUPPORT');
      const u = await makeUser();
      const exp = async (x: U) => (await prisma.session.findFirstOrThrow({ where: { userId: x.userId, stage: 'AUTHENTICATED' }, orderBy: { createdAt: 'desc' } })).expiresAt.getTime() - Date.now();
      const staffLeft = await exp(s);
      expect(staffLeft).toBeGreaterThan(4 * 3600_000 - 60_000);
      expect(staffLeft).toBeLessThanOrEqual(4 * 3600_000);
      expect(await exp(u)).toBeGreaterThan(7 * 3600_000);
    });

    it('caducan con 15 minutos sin actividad (las de miembros siguen vivas)', async () => {
      const s = await makeUser('test.local', 'SUPPORT');
      const u = await makeUser();
      const ago = new Date(Date.now() - 16 * 60_000);
      await prisma.session.updateMany({ where: { userId: { in: [s.userId, u.userId] } }, data: { lastSeenAt: ago } });
      expect((await s.browser.get('/api/users/me')).status).toBe(401);
      expect((await u.browser.get('/api/users/me')).status).toBe(200);
    });
  });

  describe('cambiar de mundo cierra las sesiones', () => {
    it('ascender a alguien al equipo (por la API) cierra sus sesiones de miembro', async () => {
      const owner = await makeUser('test.local', 'OWNER');
      const u = await makeUser();
      await sudo(owner);
      expect((await owner.browser.post(`/api/admin/users/${u.userId}/role`, { role: 'SUPPORT' })).status).toBe(200);
      expect((await u.browser.get('/api/users/me')).status).toBe(401);
      expect(await prisma.session.count({ where: { userId: u.userId } })).toBe(0);
    });

    it('aunque el rol cambie por otra vía (base de datos), la sesión de la otra entrada deja de valer', async () => {
      const u = await makeUser();
      await prisma.user.update({ where: { id: u.userId }, data: { role: 'SUPPORT' } });
      expect((await u.browser.get('/api/users/me')).status).toBe(401);
    });

    it('un miembro de una organización NO puede recibir un rol de la plataforma (API: 409; comando: error)', async () => {
      const owner = await makeUser('test.local', 'OWNER');
      const org = await makeOrg();
      await sudo(owner);
      const res = await owner.browser.post(`/api/admin/users/${org.admin.userId}/role`, { role: 'SUPPORT' });
      expect(res.status).toBe(409);
      await expect(grantRole(prisma, org.admin.email, 'OWNER')).rejects.toThrow(/organización/);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: org.admin.userId } })).role).toBe('USER');
      expect((await org.admin.browser.get('/api/users/me')).status).toBe(200); // su sesión no se tocó
    });

    it('el comando del servidor cierra las sesiones de quien recibe el rol', async () => {
      const u = await makeUser();
      await grantRole(prisma, u.email, 'SECURITY_ADMIN');
      expect(await prisma.session.count({ where: { userId: u.userId } })).toBe(0);
    });

    it('el equipo no puede aceptar una invitación (aunque se la hubieran enviado antes del ascenso)', async () => {
      const org = await makeOrg();
      const u = await makeUser(org.domain);
      const inv = await invite(org, u.email);
      await prisma.user.update({ where: { id: u.userId }, data: { role: 'SUPPORT' } });
      await enterStaffPortal(app, u.browser, { email: u.email, password, secret: u.secret, userId: u.userId });
      expect((await u.browser.post(`/api/org/my-invitations/${inv.body.id}/accept`, { acceptNotice: true })).status).toBe(403);
      expect(await prisma.membership.count({ where: { userId: u.userId } })).toBe(0);
    });

    it('segunda barrera: aunque una petición del equipo llegara al servicio, no puede unirse ni solicitar una organización', async () => {
      const org = await makeOrg();
      const u = await makeUser(org.domain);
      const inv = await invite(org, u.email);
      await prisma.user.update({ where: { id: u.userId }, data: { role: 'SUPPORT' } });
      const svc = app.get(OrgService);
      await expect(svc.acceptInvitation(u.userId, inv.body.id)).rejects.toMatchObject({ status: 403 });
      await expect(svc.create(u.userId, 'Empresa del equipo')).rejects.toMatchObject({ status: 403 });
      expect(await prisma.membership.count({ where: { userId: u.userId } })).toBe(0);
    });
  });
});
