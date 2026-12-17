import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { generate } from 'otplib';
import { DomainVerifier } from '../src/org/domain-verifier.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { Role } from '../src/generated/prisma/enums.js';
import { createTestApp, enterStaffPortal, FakeBrowser, mailboxOf, setPlan, signUpVerified, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Organizaciones del servicio de capacitación (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('org');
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
  let platform2: U;
  const platformAdmin = async () => (platform ??= await makeUser('test.local', 'SECURITY_ADMIN'));
  const platformAdmin2 = async () => (platform2 ??= await makeUser('test.local', 'SECURITY_ADMIN'));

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

  const auditTypes = async (orgId: string) => (await prisma.auditEvent.findMany({ where: { orgId }, orderBy: { createdAt: 'asc' } })).map((e) => e.type);
  const mailsTo = (email: string, subject: string) => mailboxOf(app).to(email).filter((m) => m.subject === subject);

  // ─────────────────────────────────────────────────────────────

  describe('solicitar una organización', () => {
    it('quien no tiene organización ve su pantalla vacía', async () => {
      const u = await makeUser();
      const res = await u.browser.get('/api/org');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ membership: null, org: null, plan: null, invitations: [] });
    });

    it('queda pendiente, la persona es su administrador, con el aviso aceptado, y queda auditado', async () => {
      const u = await makeUser(newDomain());
      const res = await u.browser.post('/api/org', { name: '  Mi Empresa  ', acceptNotice: true });
      expect(res.status).toBe(204);
      const org = await prisma.organization.findFirstOrThrow({ where: { requestedById: u.userId } });
      expect(org).toMatchObject({ name: 'Mi Empresa', status: 'PENDING', resultsVisibility: 'AGGREGATE', noticeRevision: 1 });
      const m = await prisma.membership.findUniqueOrThrow({ where: { userId: u.userId } });
      expect(m).toMatchObject({ role: 'ORG_ADMIN', orgId: org.id, noticeRevision: 1 });
      expect(m.noticeAcceptedAt).not.toBeNull();
      expect(await auditTypes(org.id)).toEqual(['ORG_REQUESTED']);

      const view = (await u.browser.get('/api/org')).body;
      expect(view.org).toMatchObject({ name: 'Mi Empresa', status: 'PENDING', resultsVisibility: 'AGGREGATE' });
      expect(view.org.notice.join(' ')).toContain('Mi Empresa realiza entrenamiento contra el phishing');
      expect(view.org.notice.join(' ')).toContain('solo totales agregados');
      expect(view.membership).toMatchObject({ role: 'ORG_ADMIN', noticeCurrent: true });
    });

    it('sin aceptar el aviso, o con un nombre inválido, no se crea nada', async () => {
      const u = await makeUser();
      for (const body of [
        { name: 'Empresa', acceptNotice: false },
        { name: 'Empresa' },
        { name: 'ab', acceptNotice: true },
        { name: 'x'.repeat(81), acceptNotice: true },
        { name: 'Línea\nnueva', acceptNotice: true },
        { name: '   ', acceptNotice: true },
        { name: 'Empresa\u0000', acceptNotice: true },
      ]) {
        expect((await u.browser.post('/api/org', body)).status).toBe(400);
      }
      expect(await prisma.organization.count({ where: { requestedById: u.userId } })).toBe(0);
    });

    it('una persona solo puede estar en una organización', async () => {
      const u = await makeUser();
      expect((await u.browser.post('/api/org', { name: 'Primera', acceptNotice: true })).status).toBe(204);
      expect((await u.browser.post('/api/org', { name: 'Segunda', acceptNotice: true })).status).toBe(409);
      expect(await prisma.organization.count({ where: { requestedById: u.userId } })).toBe(1);
    });

    it('sin sesión completa no se puede ni ver ni solicitar (401)', async () => {
      const anon = new FakeBrowser(app);
      await anon.get('/api/auth/session');
      expect((await anon.get('/api/org')).status).toBe(401);
      expect((await anon.post('/api/org', { name: 'Empresa', acceptNotice: true })).status).toBe(401);
    });

    it('mientras está pendiente: puede preparar nombre y dominios, pero no invitar', async () => {
      const org = await makeOrg({ verified: false, approved: false });
      await sudo(org.admin);
      expect((await org.admin.browser.post('/api/org/settings', { name: 'Nombre mejor' })).status).toBe(200);
      const doms = (await org.admin.browser.get('/api/org/domains')).body;
      expect(doms).toHaveLength(1);
      const res = await org.admin.browser.post('/api/org/members/invite', { email: `x@${org.domain}`, role: 'EMPLOYEE' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ORG_NOT_ACTIVE');
    });

    it('la solicitud se puede cancelar mientras está pendiente, pero no una vez aprobada', async () => {
      const pending = await makeOrg({ verified: false, approved: false });
      expect((await pending.admin.browser.post('/api/org/cancel', {})).status).toBe(204);
      expect(await prisma.organization.count({ where: { id: pending.orgId } })).toBe(0);
      expect(await prisma.membership.count({ where: { userId: pending.admin.userId } })).toBe(0);
      // y la persona queda libre para pedir otra
      expect((await pending.admin.browser.post('/api/org', { name: 'Otra vez', acceptNotice: true })).status).toBe(204);

      const active = await makeOrg();
      const res = await active.admin.browser.post('/api/org/cancel', {});
      expect(res.status).toBe(409);
      expect(await prisma.organization.count({ where: { id: active.orgId } })).toBe(1);
    });
  });

  describe('aprobación por la plataforma', () => {
    it('la plataforma ve la solicitud con quién la pidió y sus dominios, pero no empleados', async () => {
      const org = await makeOrg({ approved: false });
      const admin = await platformAdmin();
      const list = (await admin.browser.get('/api/admin/orgs?status=PENDING')).body as Array<Record<string, any>>;
      const found = list.find((o) => o.id === org.orgId)!;
      expect(found).toMatchObject({ name: org.name, status: 'PENDING', memberCount: 1, requestedBy: { email: org.admin.email } });
      expect(found.domains).toEqual([{ domain: org.domain, verified: true }]);
      expect(Object.keys(found).sort()).toEqual(['createdAt', 'decidedAt', 'domains', 'id', 'memberCount', 'name', 'requestedBy', 'status', 'subscription']);
      expect(found.subscription).toBeNull(); // todavía sin aprobar: no tiene plan
    });

    it('SUPPORT solo mira (ve la lista y el historial); USER no tiene ningún acceso', async () => {
      const org = await makeOrg({ approved: false });
      const support = await makeUser('test.local', 'SUPPORT');
      const plain = await makeUser();
      // Soporte atiende a quien escribe: ve las empresas y su plan, pero no cambia nada.
      expect((await support.browser.get('/api/admin/orgs')).status).toBe(200);
      expect((await support.browser.get(`/api/admin/orgs/${org.orgId}/subscription/history`)).status).toBe(200);
      expect((await plain.browser.get('/api/admin/orgs')).status).toBe(403);
      for (const u of [support, plain]) {
        expect((await u.browser.post(`/api/admin/orgs/${org.orgId}/subscription`, { planCode: 'BASICO' })).status).toBe(403);
        expect((await u.browser.post(`/api/admin/orgs/${org.orgId}/approve`, {})).status).toBe(403);
        expect((await u.browser.post(`/api/admin/orgs/${org.orgId}/reject`, {})).status).toBe(403);
        expect((await u.browser.post(`/api/admin/orgs/${org.orgId}/suspend`, {})).status).toBe(403);
        expect((await u.browser.post(`/api/admin/orgs/${org.orgId}/reactivate`, {})).status).toBe(403);
      }
      expect((await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } })).status).toBe('PENDING');
    });

    it('aprobar exige confirmar identidad', async () => {
      const org = await makeOrg({ approved: false });
      const admin = await platformAdmin2();
      await prisma.session.updateMany({ where: { userId: admin.userId }, data: { sudoUntil: null } });
      const res = await admin.browser.post(`/api/admin/orgs/${org.orgId}/approve`, {});
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('REAUTH_REQUIRED');
      expect((await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } })).status).toBe('PENDING');
    });

    it('el equipo de la plataforma no puede solicitar una organización (separación de funciones)', async () => {
      const staff = await makeUser(newDomain(), 'SECURITY_ADMIN');
      const res = await staff.browser.post('/api/org', { name: 'Mía', acceptNotice: true });
      expect(res.status).toBe(403);
      expect(await prisma.membership.count({ where: { userId: staff.userId } })).toBe(0);
    });

    it('quien la solicitó NO puede aprobarla, aunque lo hicieran administrador de la plataforma por la base de datos', async () => {
      // Las vías normales (API y comando) ya impiden dar un rol de la plataforma a un miembro; aquí se salta esa
      // barrera a propósito para comprobar que la política de aprobación también lo frena por sí sola.
      const requester = await makeUser(newDomain());
      expect((await requester.browser.post('/api/org', { name: 'Mía', acceptNotice: true })).status).toBe(204);
      const orgId = await orgIdOf(requester);
      await prisma.user.update({ where: { id: requester.userId }, data: { role: 'SECURITY_ADMIN' } });
      await enterStaffPortal(app, requester.browser, { email: requester.email, password, secret: requester.secret, userId: requester.userId });
      await sudo(requester);
      const res = await requester.browser.post(`/api/admin/orgs/${orgId}/approve`, {});
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
      expect((await prisma.organization.findUniqueOrThrow({ where: { id: orgId } })).status).toBe('PENDING');
      const denial = (await prisma.auditEvent.findMany({ where: { userId: requester.userId, type: 'AUTHZ_DENIED' }, orderBy: { createdAt: 'desc' } }))[0];
      expect(denial.metadata).toMatchObject({ permission: 'org:approve', reason: 'same-person' });
      // otra persona sí
      await approve(orgId);
      expect((await prisma.organization.findUniqueOrThrow({ where: { id: orgId } })).status).toBe('ACTIVE');
    });

    it('aprobar activa, avisa por correo, queda auditado y no se puede aprobar dos veces', async () => {
      const org = await makeOrg({ approved: false });
      await approve(org.orgId);
      const row = await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } });
      expect(row.status).toBe('ACTIVE');
      expect(row.decidedById).toBe((await platformAdmin()).userId);
      expect(row.decidedAt).not.toBeNull();
      expect(mailsTo(org.admin.email, 'Tu organización fue aprobada')).toHaveLength(1);
      expect(await auditTypes(org.orgId)).toContain('ORG_APPROVED');
      const again = await (await platformAdmin()).browser.post(`/api/admin/orgs/${org.orgId}/approve`, {});
      expect(again.status).toBe(409);
    });

    it('rechazar borra la solicitud, avisa con el motivo y deja el rastro en la auditoría', async () => {
      const org = await makeOrg({ approved: false });
      const admin = await platformAdmin();
      const res = await admin.browser.post(`/api/admin/orgs/${org.orgId}/reject`, { reason: 'No pudimos verificar la empresa' });
      expect(res.status).toBe(204);
      expect(await prisma.organization.count({ where: { id: org.orgId } })).toBe(0);
      expect(await prisma.membership.count({ where: { userId: org.admin.userId } })).toBe(0);
      const mail = mailsTo(org.admin.email, 'Tu solicitud de organización no fue aprobada');
      expect(mail).toHaveLength(1);
      expect(mail[0].text).toContain('No pudimos verificar la empresa');
      const event = await prisma.auditEvent.findFirstOrThrow({ where: { orgId: org.orgId, type: 'ORG_REJECTED' } });
      expect(event.metadata).toMatchObject({ name: org.name, reason: 'No pudimos verificar la empresa' });
      // una activa no se rechaza (para eso está suspender)
      const active = await makeOrg();
      expect((await admin.browser.post(`/api/admin/orgs/${active.orgId}/reject`, {})).status).toBe(409);
    });

    it('un id que no existe o no es un UUID', async () => {
      const admin = await platformAdmin();
      await sudo(admin);
      expect((await admin.browser.post('/api/admin/orgs/00000000-0000-4000-8000-000000000000/approve', {})).status).toBe(404);
      expect((await admin.browser.post('/api/admin/orgs/no-es-uuid/approve', {})).status).toBe(400);
    });

    it('suspender y reactivar: avisan, exigen identidad y solo valen desde el estado correcto', async () => {
      const org = await makeOrg();
      const admin = await platformAdmin();
      await prisma.session.updateMany({ where: { userId: admin.userId }, data: { sudoUntil: null } });
      const noSudo = await admin.browser.post(`/api/admin/orgs/${org.orgId}/suspend`, { reason: 'x' });
      expect(noSudo.body.code).toBe('REAUTH_REQUIRED');
      await sudo(admin);
      expect((await admin.browser.post(`/api/admin/orgs/${org.orgId}/reactivate`, {})).status).toBe(409); // no está suspendida
      expect((await admin.browser.post(`/api/admin/orgs/${org.orgId}/suspend`, { reason: 'Uso indebido' })).status).toBe(204);
      expect((await admin.browser.post(`/api/admin/orgs/${org.orgId}/suspend`, {})).status).toBe(409); // ya suspendida
      const mail = mailsTo(org.admin.email, 'Tu organización fue suspendida');
      expect(mail).toHaveLength(1);
      expect(mail[0].text).toContain('Uso indebido');
      expect((await admin.browser.post(`/api/admin/orgs/${org.orgId}/reactivate`, {})).status).toBe(204);
      expect(mailsTo(org.admin.email, 'Tu organización fue reactivada')).toHaveLength(1);
      expect(await auditTypes(org.orgId)).toEqual(expect.arrayContaining(['ORG_SUSPENDED', 'ORG_REACTIVATED']));
    });

    it('una organización suspendida: solo lectura y salir; no se puede invitar ni cambiar nada', async () => {
      const org = await makeOrg();
      const employee = await join(org);
      const admin = await platformAdmin();
      await sudo(admin);
      await admin.browser.post(`/api/admin/orgs/${org.orgId}/suspend`, { reason: 'Prueba' });

      expect((await employee.browser.get('/api/org')).body.org.status).toBe('SUSPENDED');
      const inv = await invite(org, `nuevo@${org.domain}`);
      expect(inv.status).toBe(409);
      expect(inv.body.code).toBe('ORG_NOT_ACTIVE');
      await sudo(org.admin);
      expect((await org.admin.browser.post('/api/org/settings', { name: 'Otro nombre' })).status).toBe(409);
      expect((await org.admin.browser.post('/api/org/domains', { domain: newDomain() })).status).toBe(409);
      expect((await org.admin.browser.delete(`/api/org/members/${employee.memberId}`)).status).toBe(409);
      expect((await org.admin.browser.get('/api/org/members')).status).toBe(200); // leer sí
      expect((await employee.browser.post('/api/org/leave', {})).status).toBe(204); // salir sí
    });
  });

  describe('dominios', () => {
    it('añadir exige confirmar identidad, normaliza y devuelve el registro DNS', async () => {
      const org = await makeOrg({ verified: false });
      await prisma.session.updateMany({ where: { userId: org.admin.userId }, data: { sudoUntil: null } });
      const noSudo = await org.admin.browser.post('/api/org/domains', { domain: 'otra.example' });
      expect(noSudo.body.code).toBe('REAUTH_REQUIRED');
      await sudo(org.admin);
      const d = newDomain();
      const res = await org.admin.browser.post('/api/org/domains', { domain: `  ${d.toUpperCase()}. ` });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ domain: d, verified: false });
      expect(res.body.record).toMatchObject({ host: `_loginmfa-verify.${d}`, type: 'TXT' });
      expect(res.body.record.value).toMatch(/^loginmfa-verify=[0-9a-f]{32}$/);
      expect(await auditTypes(org.orgId)).toContain('ORG_DOMAIN_ADDED');
    });

    it('rechaza dominios inválidos, proveedores públicos y repetidos', async () => {
      const org = await makeOrg({ verified: false });
      await sudo(org.admin);
      for (const bad of ['gmail.com', 'Outlook.com', 'localhost', 'https://x.com', 'a b.com', '', '192.168.0.1', 'ana@x.com']) {
        expect((await org.admin.browser.post('/api/org/domains', { domain: bad })).status).toBe(400);
      }
      expect((await org.admin.browser.post('/api/org/domains', { domain: org.domain })).status).toBe(409); // ya está
    });

    it('máximo 5 dominios por organización', async () => {
      const org = await makeOrg({ verified: false });
      await sudo(org.admin);
      for (let i = 0; i < 4; i++) expect((await org.admin.browser.post('/api/org/domains', { domain: newDomain() })).status).toBe(200);
      const sixth = await org.admin.browser.post('/api/org/domains', { domain: newDomain() });
      expect(sixth.status).toBe(409);
      expect(await prisma.orgDomain.count({ where: { orgId: org.orgId } })).toBe(5);
    });

    it('verificar: sin el registro DNS falla (422); con él, queda verificado y deja de mostrar el registro', async () => {
      const org = await makeOrg({ verified: false });
      await sudo(org.admin);
      const listed = (await org.admin.browser.get('/api/org/domains')).body[0];
      expect(listed).toMatchObject({ verified: false });
      const early = await org.admin.browser.post(`/api/org/domains/${listed.id}/verify`, {});
      expect(early.status).toBe(422);
      expect(early.body.code).toBe('DNS_NOT_FOUND');
      // un registro con un código equivocado tampoco sirve
      dns.set(org.domain, 'loginmfa-verify=otro-codigo');
      expect((await org.admin.browser.post(`/api/org/domains/${listed.id}/verify`, {})).status).toBe(422);
      dns.set(org.domain, listed.record.value);
      expect((await org.admin.browser.post(`/api/org/domains/${listed.id}/verify`, {})).status).toBe(200);
      const after = (await org.admin.browser.get('/api/org/domains')).body[0];
      expect(after).toMatchObject({ verified: true, record: null });
      expect(await auditTypes(org.orgId)).toContain('ORG_DOMAIN_VERIFIED');
      // volver a verificar no hace daño
      expect((await org.admin.browser.post(`/api/org/domains/${listed.id}/verify`, {})).status).toBe(200);
    });

    it('un dominio verificado pertenece a UNA sola organización en toda la plataforma', async () => {
      const a = await makeOrg();
      const b = await makeOrg({ verified: false });
      await sudo(b.admin);
      // la otra empresa puede reclamarlo en su lista, pero no puede verificarlo
      const claimed = await b.admin.browser.post('/api/org/domains', { domain: a.domain });
      expect(claimed.status).toBe(200);
      dns.set(a.domain, claimed.body.record.value); // incluso si "publicara" su propio código
      const res = await b.admin.browser.post(`/api/org/domains/${claimed.body.id}/verify`, {});
      expect(res.status).toBe(409);
      expect((await prisma.orgDomain.findUniqueOrThrow({ where: { id: claimed.body.id } })).verifiedAt).toBeNull();
      // y la dueña conserva el suyo
      const dnsForA = (await prisma.orgDomain.findFirstOrThrow({ where: { orgId: a.orgId, domain: a.domain } })).verifiedAt;
      expect(dnsForA).not.toBeNull();
    });

    it('quitar un dominio queda auditado', async () => {
      const org = await makeOrg();
      await sudo(org.admin);
      const id = (await org.admin.browser.get('/api/org/domains')).body[0].id;
      expect((await org.admin.browser.delete(`/api/org/domains/${id}`)).status).toBe(204);
      expect(await prisma.orgDomain.count({ where: { orgId: org.orgId } })).toBe(0);
      expect(await auditTypes(org.orgId)).toContain('ORG_DOMAIN_REMOVED');
      expect((await org.admin.browser.delete(`/api/org/domains/${id}`)).status).toBe(404);
    });
  });

  describe('invitaciones y pertenencia', () => {
    it('invitar exige confirmar identidad y manda un correo; la invitación aparece SOLO en la sesión del invitado', async () => {
      const org = await makeOrg();
      const guest = await makeUser(org.domain);
      await prisma.session.updateMany({ where: { userId: org.admin.userId }, data: { sudoUntil: null } });
      const noSudo = await org.admin.browser.post('/api/org/members/invite', { email: guest.email, role: 'EMPLOYEE' });
      expect(noSudo.body.code).toBe('REAUTH_REQUIRED');

      const res = await invite(org, guest.email);
      expect(res.status).toBe(200);
      const mails = mailsTo(guest.email, 'Te invitaron a una organización');
      expect(mails).toHaveLength(1);
      expect(mails[0].text).toContain(org.name);
      expect(mails[0].text).toContain('/org'); // lleva a la pantalla, sin ningún enlace secreto
      expect(mails[0].text).not.toContain(res.body.id);
      expect(await auditTypes(org.orgId)).toContain('ORG_MEMBER_INVITED');

      const view = (await guest.browser.get('/api/org')).body;
      expect(view.invitations).toHaveLength(1);
      expect(view.invitations[0]).toMatchObject({ id: res.body.id, orgName: org.name, role: 'EMPLOYEE' });
      expect(view.invitations[0].notice.join(' ')).toContain(`${org.name} realiza entrenamiento`);
      // otra persona no ve nada de esto
      const stranger = await makeUser(org.domain);
      expect((await stranger.browser.get('/api/org')).body.invitations).toEqual([]);
    });

    it('solo se invita a correos de un dominio verificado de la organización', async () => {
      const org = await makeOrg();
      for (const email of ['alguien@gmail.com', `alguien@otro-${org.domain}`, `alguien@sub.${org.domain}`, 'sin-arroba', `a@${org.domain}\nbcc: x@y.com`]) {
        const res = await invite(org, email);
        expect(res.status).toBe(400);
      }
      expect(await prisma.orgInvitation.count({ where: { orgId: org.orgId } })).toBe(0);
      // un dominio añadido pero NO verificado tampoco vale
      await sudo(org.admin);
      const pendingDomain = newDomain();
      await org.admin.browser.post('/api/org/domains', { domain: pendingDomain });
      expect((await invite(org, `alguien@${pendingDomain}`)).body.code).toBe('DOMAIN_NOT_VERIFIED');
    });

    it('el rol de la invitación debe existir', async () => {
      const org = await makeOrg();
      for (const role of ['OWNER', 'SUPERADMIN', '', 'employee']) {
        expect((await invite(org, `x@${org.domain}`, role)).status).toBe(400);
      }
    });

    it('aceptar exige aceptar el aviso; al aceptar queda la revisión y la fecha, y la invitación no se reutiliza', async () => {
      const org = await makeOrg();
      const guest = await makeUser(org.domain);
      const inv = (await invite(org, guest.email, 'REPORT_VIEWER')).body;
      expect((await guest.browser.post(`/api/org/my-invitations/${inv.id}/accept`, {})).status).toBe(400);
      expect((await guest.browser.post(`/api/org/my-invitations/${inv.id}/accept`, { acceptNotice: false })).status).toBe(400);
      expect(await prisma.membership.count({ where: { userId: guest.userId } })).toBe(0);

      expect((await guest.browser.post(`/api/org/my-invitations/${inv.id}/accept`, { acceptNotice: true })).status).toBe(204);
      const m = await prisma.membership.findUniqueOrThrow({ where: { userId: guest.userId } });
      expect(m).toMatchObject({ role: 'REPORT_VIEWER', orgId: org.orgId, noticeRevision: 1 });
      expect(m.noticeAcceptedAt).not.toBeNull();
      expect(await auditTypes(org.orgId)).toContain('ORG_MEMBER_JOINED');
      expect((await guest.browser.get('/api/org')).body.membership).toMatchObject({ role: 'REPORT_VIEWER', noticeCurrent: true });
      expect((await guest.browser.post(`/api/org/my-invitations/${inv.id}/accept`, { acceptNotice: true })).status).toBe(404); // ya usada
    });

    it('nadie más puede aceptar ni rechazar una invitación ajena: 404 igual que si no existiera', async () => {
      const org = await makeOrg();
      const guest = await makeUser(org.domain);
      const thief = await makeUser(org.domain); // del mismo dominio, otro correo
      const inv = (await invite(org, guest.email)).body;
      const fake = '00000000-0000-4000-8000-000000000000';
      const stolen = await thief.browser.post(`/api/org/my-invitations/${inv.id}/accept`, { acceptNotice: true });
      const missing = await thief.browser.post(`/api/org/my-invitations/${fake}/accept`, { acceptNotice: true });
      expect(stolen.status).toBe(404);
      expect(stolen.body).toEqual(missing.body);
      expect((await thief.browser.post(`/api/org/my-invitations/${inv.id}/decline`, {})).status).toBe(404);
      expect(await prisma.membership.count({ where: { orgId: org.orgId, userId: thief.userId } })).toBe(0);
      expect((await prisma.orgInvitation.findUniqueOrThrow({ where: { id: inv.id } })).revokedAt).toBeNull();
    });

    it('caducada, retirada o con la organización suspendida: no se puede aceptar', async () => {
      const org = await makeOrg();
      const accept = (u: U, id: string) => u.browser.post(`/api/org/my-invitations/${id}/accept`, { acceptNotice: true });

      const expired = await makeUser(org.domain);
      const e = (await invite(org, expired.email)).body;
      await prisma.orgInvitation.update({ where: { id: e.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await accept(expired, e.id)).status).toBe(404);

      const revoked = await makeUser(org.domain);
      const r = (await invite(org, revoked.email)).body;
      await sudo(org.admin);
      expect((await org.admin.browser.delete(`/api/org/invitations/${r.id}`)).status).toBe(204);
      expect((await accept(revoked, r.id)).status).toBe(404);
      expect(await auditTypes(org.orgId)).toContain('ORG_INVITE_REVOKED');
      expect((await org.admin.browser.delete(`/api/org/invitations/${r.id}`)).status).toBe(404);

      const dropped = await makeUser(org.domain);
      const dd = (await invite(org, dropped.email)).body;
      await sudo(org.admin);
      const domainId = (await org.admin.browser.get('/api/org/domains')).body[0].id;
      await org.admin.browser.delete(`/api/org/domains/${domainId}`); // el dominio ya no está verificado
      expect((await accept(dropped, dd.id)).status).toBe(404);
    });

    it('con la organización suspendida la invitación no se ve ni se puede aceptar (y vuelve al reactivarla)', async () => {
      const org = await makeOrg();
      const guest = await makeUser(org.domain);
      const inv = (await invite(org, guest.email)).body;
      const platformAdm = await platformAdmin();
      await sudo(platformAdm);
      expect((await platformAdm.browser.post(`/api/admin/orgs/${org.orgId}/suspend`, {})).status).toBe(204);
      expect((await guest.browser.get('/api/org')).body.invitations).toEqual([]);
      expect((await guest.browser.post(`/api/org/my-invitations/${inv.id}/accept`, { acceptNotice: true })).status).toBe(404);
      expect(await prisma.membership.count({ where: { userId: guest.userId } })).toBe(0);
      expect((await platformAdm.browser.post(`/api/admin/orgs/${org.orgId}/reactivate`, {})).status).toBe(204);
      expect((await guest.browser.get('/api/org')).body.invitations).toHaveLength(1);
      expect((await guest.browser.post(`/api/org/my-invitations/${inv.id}/accept`, { acceptNotice: true })).status).toBe(204);
    });

    it('reinvitar anula la invitación anterior (nunca hay dos vivas para el mismo correo)', async () => {
      const org = await makeOrg();
      const guest = await makeUser(org.domain);
      const first = (await invite(org, guest.email)).body;
      const second = (await invite(org, guest.email, 'CAMPAIGN_MANAGER')).body;
      expect(second.id).not.toBe(first.id);
      expect((await guest.browser.post(`/api/org/my-invitations/${first.id}/accept`, { acceptNotice: true })).status).toBe(404);
      expect((await guest.browser.post(`/api/org/my-invitations/${second.id}/accept`, { acceptNotice: true })).status).toBe(204);
      expect((await prisma.membership.findUniqueOrThrow({ where: { userId: guest.userId } })).role).toBe('CAMPAIGN_MANAGER');
    });

    it('invitar a quien ya es miembro: 409; quien ya está en otra organización no puede aceptar (409)', async () => {
      const org = await makeOrg();
      const member = await join(org);
      expect((await invite(org, member.email)).status).toBe(409);

      const other = await makeOrg();
      const busy = await makeUser(other.domain);
      expect((await busy.browser.post('/api/org', { name: 'Ocupada', acceptNotice: true })).status).toBe(204);
      // el correo de `busy` es del dominio de `other`; se le invita desde `other`
      const inv = (await invite(other, busy.email)).body;
      const res = await busy.browser.post(`/api/org/my-invitations/${inv.id}/accept`, { acceptNotice: true });
      expect(res.status).toBe(409);
    });

    it('rechazar una invitación', async () => {
      const org = await makeOrg();
      const guest = await makeUser(org.domain);
      const inv = (await invite(org, guest.email)).body;
      expect((await guest.browser.post(`/api/org/my-invitations/${inv.id}/decline`, {})).status).toBe(204);
      expect((await guest.browser.get('/api/org')).body.invitations).toEqual([]);
      expect((await guest.browser.post(`/api/org/my-invitations/${inv.id}/accept`, { acceptNotice: true })).status).toBe(404);
    });

    it('tope de invitaciones por hora: la número 31 se rechaza (429)', async () => {
      const org = await makeOrg();
      await sudo(org.admin);
      let last = 0;
      for (let i = 0; i < 31; i++) {
        last = (await org.admin.browser.post('/api/org/members/invite', { email: `masa${i}@${org.domain}`, role: 'EMPLOYEE' })).status;
      }
      expect(last).toBe(429);
      expect(await prisma.orgInvitation.count({ where: { orgId: org.orgId } })).toBe(30);
    });
  });

  describe('qué puede hacer cada rol de la organización', () => {
    it('EMPLOYEE y REPORT_VIEWER: ven su organización y nada más', async () => {
      const org = await makeOrg();
      for (const role of ['EMPLOYEE', 'REPORT_VIEWER'] as const) {
        const u = await join(org, role);
        expect((await u.browser.get('/api/org')).status).toBe(200);
        for (const path of ['/api/org/members', '/api/org/domains', '/api/org/audit']) {
          const res = await u.browser.get(path);
          expect(res.status).toBe(403);
          expect(res.body.code).toBe('FORBIDDEN');
        }
        await sudo(u);
        expect((await u.browser.post('/api/org/members/invite', { email: `x@${org.domain}`, role: 'EMPLOYEE' })).status).toBe(403);
        expect((await u.browser.post('/api/org/settings', { name: 'Hackeada' })).status).toBe(403);
        expect((await u.browser.post('/api/org/domains', { domain: newDomain() })).status).toBe(403);
        expect((await u.browser.post(`/api/org/members/${(await prisma.membership.findFirstOrThrow({ where: { orgId: org.orgId, role: 'ORG_ADMIN' } })).id}/role`, { role: 'EMPLOYEE' })).status).toBe(403);
      }
      expect((await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } })).name).toBe(org.name);
      // los intentos quedan registrados
      const denied = await prisma.auditEvent.count({ where: { orgId: org.orgId, type: 'AUTHZ_DENIED' } });
      expect(denied).toBeGreaterThanOrEqual(10);
    });

    it('CAMPAIGN_MANAGER ve la lista de miembros pero no las invitaciones pendientes ni puede gestionar nada', async () => {
      const org = await makeOrg();
      const pending = await makeUser(org.domain);
      await invite(org, pending.email);
      const manager = await join(org, 'CAMPAIGN_MANAGER');
      const res = await manager.browser.get('/api/org/members');
      expect(res.status).toBe(200);
      expect(res.body.members.length).toBeGreaterThanOrEqual(2);
      expect(res.body.invitations).toEqual([]);
      expect((await manager.browser.get('/api/org/domains')).status).toBe(403);
      expect((await manager.browser.get('/api/org/audit')).status).toBe(403);
      await sudo(manager);
      expect((await manager.browser.post('/api/org/members/invite', { email: `x@${org.domain}`, role: 'EMPLOYEE' })).status).toBe(403);
    });

    it('los administradores ven miembros e invitaciones, sin datos sensibles', async () => {
      const org = await makeOrg();
      const guest = await makeUser(org.domain);
      await invite(org, guest.email);
      const emp = await join(org);
      const res = await org.admin.browser.get('/api/org/members');
      expect(res.status).toBe(200);
      expect(res.body.members).toHaveLength(2);
      expect(Object.keys(res.body.members[0]).sort()).toEqual(['archiveReason', 'archived', 'archivedAt', 'email', 'id', 'joinedAt', 'name', 'noticeCurrent', 'role', 'you']);
      expect(res.body.members.find((m: any) => m.you).email).toBe(org.admin.email);
      expect(res.body.invitations).toHaveLength(1);
      expect(JSON.stringify(res.body)).not.toContain(emp.userId); // el id de la cuenta no sale
    });

    it('cambiar el rol: exige identidad, queda auditado y no se puede sobre uno mismo', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      await prisma.session.updateMany({ where: { userId: org.admin.userId }, data: { sudoUntil: null } });
      expect((await org.admin.browser.post(`/api/org/members/${emp.memberId}/role`, { role: 'CAMPAIGN_MANAGER' })).body.code).toBe('REAUTH_REQUIRED');
      await sudo(org.admin);
      expect((await org.admin.browser.post(`/api/org/members/${emp.memberId}/role`, { role: 'CAMPAIGN_MANAGER' })).status).toBe(204);
      expect((await prisma.membership.findUniqueOrThrow({ where: { id: emp.memberId } })).role).toBe('CAMPAIGN_MANAGER');
      const event = await prisma.auditEvent.findFirstOrThrow({ where: { orgId: org.orgId, type: 'ORG_MEMBER_ROLE_CHANGED' } });
      expect(event.metadata).toMatchObject({ from: 'EMPLOYEE', to: 'CAMPAIGN_MANAGER', memberUserId: emp.userId });
      // roles inventados
      for (const role of ['OWNER', 'ROOT', '']) expect((await org.admin.browser.post(`/api/org/members/${emp.memberId}/role`, { role })).status).toBe(400);
      // sobre uno mismo
      const mine = (await prisma.membership.findUniqueOrThrow({ where: { userId: org.admin.userId } })).id;
      const self = await org.admin.browser.post(`/api/org/members/${mine}/role`, { role: 'EMPLOYEE' });
      expect(self.status).toBe(400);
      expect(self.body.code).toBe('SELF_TARGET');
    });

    it('quitar a un miembro: avisa por correo, queda auditado y no se puede quitar a uno mismo', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      await sudo(org.admin);
      expect((await org.admin.browser.delete(`/api/org/members/${emp.memberId}`)).status).toBe(204);
      expect(await prisma.membership.count({ where: { userId: emp.userId } })).toBe(0);
      expect(mailsTo(emp.email, 'Ya no perteneces a una organización')).toHaveLength(1);
      expect(await auditTypes(org.orgId)).toContain('ORG_MEMBER_REMOVED');
      expect((await emp.browser.get('/api/org')).body.membership).toBeNull(); // pierde el acceso al instante
      expect((await emp.browser.get('/api/org/members')).status).toBe(404);
      const mine = (await prisma.membership.findUniqueOrThrow({ where: { userId: org.admin.userId } })).id;
      expect((await org.admin.browser.delete(`/api/org/members/${mine}`)).body.code).toBe('SELF_TARGET');
    });

    it('un administrador degradado pierde sus permisos al instante (el rol se lee de la base en cada petición)', async () => {
      const org = await makeOrg();
      const second = await join(org, 'ORG_ADMIN');
      expect((await second.browser.get('/api/org/domains')).status).toBe(200);
      await sudo(org.admin);
      expect((await org.admin.browser.post(`/api/org/members/${second.memberId}/role`, { role: 'EMPLOYEE' })).status).toBe(204);
      expect((await second.browser.get('/api/org/domains')).status).toBe(403);
    });
  });

  describe('la organización nunca se queda sin administrador', () => {
    it('no se puede salir ni degradar ni quitar al último administrador', async () => {
      const org = await makeOrg();
      const leave = await org.admin.browser.post('/api/org/leave', {});
      expect(leave.status).toBe(409);
      expect(leave.body.code).toBe('LAST_ADMIN');

      // con dos administradores, uno puede quitar al otro... pero no al que queda
      const second = await join(org, 'ORG_ADMIN');
      await sudo(org.admin);
      expect((await org.admin.browser.delete(`/api/org/members/${second.memberId}`)).status).toBe(204);
      expect(await prisma.membership.count({ where: { orgId: org.orgId, role: 'ORG_ADMIN' } })).toBe(1);
    });

    it('dos administradores quitándose el rol A LA VEZ no pueden dejar la organización vacía', async () => {
      const org = await makeOrg();
      const b = await join(org, 'ORG_ADMIN');
      const aId = (await prisma.membership.findUniqueOrThrow({ where: { userId: org.admin.userId } })).id;
      await sudo(org.admin);
      await sudo(b);
      const results = await Promise.all([
        org.admin.browser.post(`/api/org/members/${b.memberId}/role`, { role: 'EMPLOYEE' }),
        b.browser.post(`/api/org/members/${aId}/role`, { role: 'EMPLOYEE' }),
      ]);
      expect(results.filter((r) => r.status === 204)).toHaveLength(1);
      expect(await prisma.membership.count({ where: { orgId: org.orgId, role: 'ORG_ADMIN' } })).toBe(1);
    });

    it('lo mismo con salir y quitar a la vez', async () => {
      const org = await makeOrg();
      const b = await join(org, 'ORG_ADMIN');
      await sudo(org.admin);
      const results = await Promise.all([org.admin.browser.post('/api/org/leave', {}), b.browser.post('/api/org/leave', {})]);
      expect(results.filter((r) => r.status === 204)).toHaveLength(1);
      expect(await prisma.membership.count({ where: { orgId: org.orgId, role: 'ORG_ADMIN' } })).toBe(1);
    });
  });

  describe('ciclo de vida del empleado (fase 6)', () => {
    const seatsUsed = async (u: U) => ((await u.browser.get('/api/org')).body.plan?.seatsUsed as number) ?? null;
    const archive = async (org: Org, memberId: string, reason?: string) => {
      await sudo(org.admin);
      return org.admin.browser.post(`/api/org/members/${memberId}/archive`, reason === undefined ? {} : { reason });
    };

    it('dar de baja: pierde el acceso, libera su puesto, avisa por correo y conserva su historial', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      expect(await seatsUsed(org.admin)).toBe(2);

      expect((await archive(org, emp.memberId, 'Dejó la empresa en diciembre')).status).toBe(204);

      // La fila se queda (su historial sigue siendo suyo), pero marcada y sin ocupar puesto.
      const row = await prisma.membership.findUniqueOrThrow({ where: { userId: emp.userId } });
      expect(row.archivedAt).toBeTruthy();
      expect(row.archiveReason).toBe('Dejó la empresa en diciembre');
      expect(row.role).toBe('EMPLOYEE'); // conserva el rol para cuando vuelva
      expect(await seatsUsed(org.admin)).toBe(1);

      expect(mailsTo(emp.email, 'Tu acceso a una organización está desactivado')).toHaveLength(1);
      expect(await auditTypes(org.orgId)).toContain('ORG_MEMBER_ARCHIVED');

      // Sale en la lista, aparte y con su motivo.
      const list = (await org.admin.browser.get('/api/org/members')).body.members as Array<Record<string, any>>;
      expect(list.find((m) => m.email === emp.email)).toMatchObject({ archived: true, archiveReason: 'Dejó la empresa en diciembre' });
      expect(list[list.length - 1].email).toBe(emp.email); // las bajas van al final
    });

    it('quien está de baja solo puede mirar su situación y salirse', async () => {
      const org = await makeOrg();
      const manager = await join(org, 'CAMPAIGN_MANAGER');
      expect((await manager.browser.get('/api/org/members')).status).toBe(200);
      expect((await archive(org, manager.memberId)).status).toBe(204);

      // Ve su pantalla, y dice con todas las letras que está de baja.
      const mine = await manager.browser.get('/api/org');
      expect(mine.status).toBe(200);
      expect(mine.body.membership).toMatchObject({ role: 'CAMPAIGN_MANAGER', archived: true, permissions: ['myorg:read', 'myorg:leave'] });
      expect(mine.body.membership.archivedAt).toBeTruthy();
      expect(mine.body.org.name).toBe(org.name);

      // Todo lo demás se le niega con un mensaje claro (no con un "no tienes permiso" a secas).
      const denied = await manager.browser.get('/api/org/members');
      expect(denied.status).toBe(409);
      expect(denied.body.code).toBe('MEMBERSHIP_ARCHIVED');
      await sudo(manager);
      expect((await manager.browser.post('/api/org/simulations/campaigns', { name: 'Campaña de prueba', templateId: 'password-expiry', windowHours: 2 })).body.code).toBe('MEMBERSHIP_ARCHIVED');
      // Pero no queda atrapado: puede salirse por su cuenta.
      expect((await manager.browser.post('/api/org/leave', {})).status).toBe(204);
      expect(await prisma.membership.count({ where: { userId: manager.userId } })).toBe(0);
    });

    it('reactivar: recupera el acceso y su rol, y vuelve a ocupar puesto', async () => {
      const org = await makeOrg();
      const emp = await join(org, 'REPORT_VIEWER');
      expect((await archive(org, emp.memberId)).status).toBe(204);
      expect((await emp.browser.get('/api/org/training/report')).status).toBe(409);

      await sudo(org.admin);
      expect((await org.admin.browser.post(`/api/org/members/${emp.memberId}/reactivate`, {})).status).toBe(204);
      const row = await prisma.membership.findUniqueOrThrow({ where: { userId: emp.userId } });
      expect({ archivedAt: row.archivedAt, archivedById: row.archivedById, archiveReason: row.archiveReason }).toEqual({ archivedAt: null, archivedById: null, archiveReason: null });
      expect((await emp.browser.get('/api/org/training/report')).status).toBe(200); // su rol seguía ahí
      expect(await seatsUsed(org.admin)).toBe(2);
      expect(mailsTo(emp.email, 'Tu acceso a una organización se reactivó')).toHaveLength(1);
      expect(await auditTypes(org.orgId)).toContain('ORG_MEMBER_REACTIVATED');

      // Repetir cualquiera de las dos cosas no hace nada raro.
      expect((await org.admin.browser.post(`/api/org/members/${emp.memberId}/reactivate`, {})).status).toBe(409);
      expect((await archive(org, emp.memberId)).status).toBe(204);
      expect((await archive(org, emp.memberId)).status).toBe(409);
    });

    it('no se da de baja a uno mismo ni al último administrador, y hace falta confirmar la identidad', async () => {
      const org = await makeOrg();
      const second = await join(org, 'ORG_ADMIN');
      const mine = (await prisma.membership.findUniqueOrThrow({ where: { userId: org.admin.userId } })).id;

      await prisma.session.updateMany({ where: { userId: org.admin.userId }, data: { sudoUntil: null } });
      expect((await org.admin.browser.post(`/api/org/members/${second.memberId}/archive`, {})).body.code).toBe('REAUTH_REQUIRED');

      await sudo(org.admin);
      expect((await org.admin.browser.post(`/api/org/members/${mine}/archive`, {})).body.code).toBe('SELF_TARGET');
      // Con dos administradores se puede dar de baja a uno; al que queda, no.
      expect((await org.admin.browser.post(`/api/org/members/${second.memberId}/archive`, {})).status).toBe(204);
      const otro = await join(org);
      await sudo(otro);
      expect((await otro.browser.post(`/api/org/members/${mine}/archive`, {})).status).toBe(403); // ni siquiera es suyo ese permiso
      // Y el último administrador no se puede dar de baja ni aunque lo pida otro administrador reactivado.
      await sudo(org.admin);
      expect((await org.admin.browser.post(`/api/org/members/${second.memberId}/reactivate`, {})).status).toBe(204);
      await sudo(second);
      expect((await second.browser.post(`/api/org/members/${mine}/archive`, {})).status).toBe(204); // ahora sí: quedan dos
      const quedan = await prisma.membership.count({ where: { orgId: org.orgId, role: 'ORG_ADMIN', archivedAt: null } });
      expect(quedan).toBe(1);
      const last = (await prisma.membership.findFirstOrThrow({ where: { orgId: org.orgId, role: 'ORG_ADMIN', archivedAt: null } })).id;
      expect((await second.browser.post(`/api/org/members/${last}/archive`, {})).body.code).toBe('SELF_TARGET');
    });

    it('a quien está de baja se le reactiva, no se le vuelve a invitar', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      expect((await archive(org, emp.memberId)).status).toBe(204);
      const again = await invite(org, emp.email);
      expect(again.status).toBe(409);
      expect(again.body.message).toContain('de baja');
    });

    it('una baja no cuenta en el informe de capacitación ni entra en el público de una campaña nueva', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      await join(org);
      await join(org); // cuatro personas en total: el mínimo para una campaña son tres

      const before = (await org.admin.browser.get('/api/org/training/report')).body;
      expect(before.members).toEqual({ total: 4, included: 4, withoutNotice: 0 });
      expect((await archive(org, emp.memberId)).status).toBe(204);
      const after = (await org.admin.browser.get('/api/org/training/report')).body;
      expect(after.members).toEqual({ total: 3, included: 3, withoutNotice: 0 });

      // El público estimado de una campaña nueva deja fuera a quien está de baja.
      await sudo(org.admin);
      const campaign = await org.admin.browser.post('/api/org/simulations/campaigns', { name: 'Campaña de prueba', templateId: 'password-expiry', windowHours: 2 });
      expect(campaign.status).toBe(201);
      expect((await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.body.id } })).estimatedAudience).toBe(3);
    });

    it('traspasar la administración: el otro pasa a administrar y quien la entrega se queda con el rol que eligió', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      await sudo(org.admin);
      const res = await org.admin.browser.post(`/api/org/members/${emp.memberId}/transfer-admin`, { myNewRole: 'REPORT_VIEWER' });
      expect(res.status).toBe(204);

      expect((await prisma.membership.findUniqueOrThrow({ where: { userId: emp.userId } })).role).toBe('ORG_ADMIN');
      expect((await prisma.membership.findUniqueOrThrow({ where: { userId: org.admin.userId } })).role).toBe('REPORT_VIEWER');
      // El de antes ya no administra; el nuevo sí.
      await sudo(org.admin);
      expect((await org.admin.browser.get('/api/org/domains')).status).toBe(403);
      expect((await emp.browser.get('/api/org/domains')).status).toBe(200);
      expect(mailsTo(emp.email, 'Ahora administras una organización')).toHaveLength(1);
      const event = await prisma.auditEvent.findFirstOrThrow({ where: { orgId: org.orgId, type: 'ORG_ADMIN_TRANSFERRED' } });
      expect(event.metadata).toMatchObject({ toUserId: emp.userId, fromRole: 'EMPLOYEE', myNewRole: 'REPORT_VIEWER' });
    });

    it('el traspaso: no a uno mismo, no a quien está de baja, no quedándose de administrador y solo por quien administra', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      const otro = await join(org);
      const mine = (await prisma.membership.findUniqueOrThrow({ where: { userId: org.admin.userId } })).id;
      await sudo(org.admin);

      expect((await org.admin.browser.post(`/api/org/members/${mine}/transfer-admin`, { myNewRole: 'EMPLOYEE' })).body.code).toBe('SELF_TARGET');
      expect((await org.admin.browser.post(`/api/org/members/${emp.memberId}/transfer-admin`, { myNewRole: 'ORG_ADMIN' })).status).toBe(400);
      expect((await org.admin.browser.post(`/api/org/members/${emp.memberId}/transfer-admin`, {})).status).toBe(400);
      expect((await archive(org, otro.memberId)).status).toBe(204);
      await sudo(org.admin);
      expect((await org.admin.browser.post(`/api/org/members/${otro.memberId}/transfer-admin`, { myNewRole: 'EMPLOYEE' })).body.code).toBe('TARGET_ARCHIVED');
      // Un empleado no traspasa nada.
      await sudo(emp);
      expect((await emp.browser.post(`/api/org/members/${mine}/transfer-admin`, { myNewRole: 'EMPLOYEE' })).status).toBe(403);
      // Y la organización sigue con su administrador de siempre.
      expect((await prisma.membership.findUniqueOrThrow({ where: { userId: org.admin.userId } })).role).toBe('ORG_ADMIN');
    });

    it('a quien está de baja se le puede quitar definitivamente, aunque fuera administrador', async () => {
      const org = await makeOrg();
      const second = await join(org, 'ORG_ADMIN');
      expect((await archive(org, second.memberId)).status).toBe(204);
      await sudo(org.admin);
      expect((await org.admin.browser.delete(`/api/org/members/${second.memberId}`)).status).toBe(204);
      expect(await prisma.membership.count({ where: { userId: second.userId } })).toBe(0);
      expect(await auditTypes(org.orgId)).toContain('ORG_MEMBER_REMOVED');
    });
  });

  describe('salir de la organización', () => {
    it('cualquier miembro puede salir, queda auditado y puede unirse a otra', async () => {
      const a = await makeOrg();
      const emp = await join(a);
      expect((await emp.browser.post('/api/org/leave', {})).status).toBe(204);
      expect(await prisma.membership.count({ where: { userId: emp.userId } })).toBe(0);
      expect(await auditTypes(a.orgId)).toContain('ORG_MEMBER_LEFT');
      expect((await emp.browser.post('/api/org/leave', {})).status).toBe(404); // ya no pertenece a ninguna
      expect((await emp.browser.post('/api/org', { name: 'Su propia empresa', acceptNotice: true })).status).toBe(204);
    });
  });

  describe('aviso a los empleados', () => {
    it('cambiar la visibilidad de los resultados obliga a todos a volver a aceptar', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      expect((await emp.browser.get('/api/org')).body.membership.noticeCurrent).toBe(true);
      await sudo(org.admin);
      const res = await org.admin.browser.post('/api/org/settings', { resultsVisibility: 'NAMED' });
      expect(res.status).toBe(200);
      expect(res.body.noticeRevisionBumped).toBe(true);
      expect((await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } })).noticeRevision).toBe(2);

      const view = (await emp.browser.get('/api/org')).body;
      expect(view.membership.noticeCurrent).toBe(false);
      expect(view.org.notice.join(' ')).toContain('con tu nombre');
      expect((await org.admin.browser.get('/api/org')).body.membership.noticeCurrent).toBe(false); // también el administrador
      const list = (await org.admin.browser.get('/api/org/members')).body.members;
      expect(list.every((m: any) => m.noticeCurrent === false)).toBe(true);

      expect((await emp.browser.post('/api/org/notice/accept', {})).status).toBe(204);
      expect((await emp.browser.get('/api/org')).body.membership.noticeCurrent).toBe(true);
      expect((await prisma.membership.findUniqueOrThrow({ where: { id: emp.memberId } })).noticeRevision).toBe(2);
      expect(await auditTypes(org.orgId)).toEqual(expect.arrayContaining(['ORG_UPDATED', 'ORG_NOTICE_ACCEPTED']));
    });

    it('cambiar solo el nombre no obliga a nada; no cambiar nada tampoco', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      await sudo(org.admin);
      const named = await org.admin.browser.post('/api/org/settings', { name: 'Nombre nuevo' });
      expect(named.body.noticeRevisionBumped).toBe(false);
      expect((await emp.browser.get('/api/org')).body.membership.noticeCurrent).toBe(true);
      const same = await org.admin.browser.post('/api/org/settings', { name: 'Nombre nuevo', resultsVisibility: 'AGGREGATE' });
      expect(same.body.noticeRevisionBumped).toBe(false);
      expect(await prisma.auditEvent.count({ where: { orgId: org.orgId, type: 'ORG_UPDATED' } })).toBe(1);
      expect((await org.admin.browser.post('/api/org/settings', { resultsVisibility: 'TODOS' })).status).toBe(400);
    });

    it('cambiar los ajustes exige confirmar identidad', async () => {
      const org = await makeOrg();
      await prisma.session.updateMany({ where: { userId: org.admin.userId }, data: { sudoUntil: null } });
      expect((await org.admin.browser.post('/api/org/settings', { name: 'Otro' })).body.code).toBe('REAUTH_REQUIRED');
    });
  });

  describe('aislamiento entre organizaciones', () => {
    it('una empresa no puede ver ni tocar nada de otra, y lo intenta responde igual que un id inexistente', async () => {
      const a = await makeOrg();
      const b = await makeOrg();
      const bEmp = await join(b);
      const bGuest = await makeUser(b.domain);
      const bInv = (await invite(b, bGuest.email)).body;
      const bDomain = (await prisma.orgDomain.findFirstOrThrow({ where: { orgId: b.orgId } })).id;
      await sudo(a.admin);
      const fake = '00000000-0000-4000-8000-000000000000';

      const attempts: Array<[string, () => Promise<any>]> = [
        ['quitar miembro', () => a.admin.browser.delete(`/api/org/members/${bEmp.memberId}`)],
        ['cambiar rol', () => a.admin.browser.post(`/api/org/members/${bEmp.memberId}/role`, { role: 'ORG_ADMIN' })],
        ['verificar dominio', () => a.admin.browser.post(`/api/org/domains/${bDomain}/verify`, {})],
        ['quitar dominio', () => a.admin.browser.delete(`/api/org/domains/${bDomain}`)],
        ['retirar invitación', () => a.admin.browser.delete(`/api/org/invitations/${bInv.id}`)],
      ];
      const fakes: Array<() => Promise<any>> = [
        () => a.admin.browser.delete(`/api/org/members/${fake}`),
        () => a.admin.browser.post(`/api/org/members/${fake}/role`, { role: 'ORG_ADMIN' }),
        () => a.admin.browser.post(`/api/org/domains/${fake}/verify`, {}),
        () => a.admin.browser.delete(`/api/org/domains/${fake}`),
        () => a.admin.browser.delete(`/api/org/invitations/${fake}`),
      ];
      for (const [i, [name, attempt]] of attempts.entries()) {
        const real = await attempt();
        const none = await fakes[i]();
        expect([name, real.status]).toEqual([name, 404]);
        expect(real.body).toEqual(none.body);
      }
      // nada cambió en B
      expect((await prisma.membership.findUniqueOrThrow({ where: { id: bEmp.memberId } })).role).toBe('EMPLOYEE');
      expect(await prisma.orgDomain.count({ where: { id: bDomain } })).toBe(1);
      expect((await prisma.orgInvitation.findUniqueOrThrow({ where: { id: bInv.id } })).revokedAt).toBeNull();
    });

    it('las listas de cada administrador solo contienen a su gente', async () => {
      const a = await makeOrg();
      const b = await makeOrg();
      const aEmp = await join(a);
      const bEmp = await join(b);
      const aList = JSON.stringify((await a.admin.browser.get('/api/org/members')).body);
      expect(aList).toContain(aEmp.email);
      expect(aList).not.toContain(bEmp.email);
      expect(aList).not.toContain(b.admin.email);
      const aDomains = JSON.stringify((await a.admin.browser.get('/api/org/domains')).body);
      expect(aDomains).not.toContain(b.domain);
    });

    it('un empleado de A no puede aceptar una invitación de B aunque tenga el id (no es su correo)', async () => {
      const a = await makeOrg();
      const b = await makeOrg();
      const bGuest = await makeUser(b.domain);
      const inv = (await invite(b, bGuest.email)).body;
      const aEmp = await join(a);
      expect((await aEmp.browser.post(`/api/org/my-invitations/${inv.id}/accept`, { acceptNotice: true })).status).toBe(404);
    });

    it('los administradores de la plataforma no están en ninguna organización: no ven miembros ni registros internos', async () => {
      const org = await makeOrg();
      const employee = await join(org);
      for (const admin of [await platformAdmin(), await makeUser('test.local', 'OWNER')]) {
        // Su entrada (la del equipo) ni siquiera llega al área de organizaciones.
        expect((await admin.browser.get('/api/org/members')).status).toBe(403);
        expect((await admin.browser.get('/api/org/audit')).status).toBe(403);
        expect((await admin.browser.get('/api/org/domains')).status).toBe(403);
        const list = (await admin.browser.get('/api/admin/orgs')).body as Array<Record<string, unknown>>;
        const seen = JSON.stringify(list.find((o) => o.id === org.orgId));
        expect(seen).toContain(org.admin.email); // quien la solicitó sí se ve
        expect(seen).not.toContain(employee.email); // pero ningún empleado
      }
    });
  });

  describe('registro de actividad de la organización', () => {
    it('el administrador ve solo los eventos de su organización, sin IP ni navegador, y las decisiones como "Plataforma"', async () => {
      const a = await makeOrg();
      const b = await makeOrg();
      await join(a);
      await join(b);
      const res = await a.admin.browser.get('/api/org/audit');
      expect(res.status).toBe(200);
      const events = res.body as Array<Record<string, any>>;
      expect(events.length).toBeGreaterThanOrEqual(5);
      const types = events.map((e) => e.type);
      expect(types).toEqual(expect.arrayContaining(['ORG_REQUESTED', 'ORG_APPROVED', 'ORG_DOMAIN_ADDED', 'ORG_DOMAIN_VERIFIED', 'ORG_MEMBER_INVITED', 'ORG_MEMBER_JOINED']));
      expect(events.find((e) => e.type === 'ORG_APPROVED')!.actor).toBe('Plataforma');
      expect(events.find((e) => e.type === 'ORG_REQUESTED')!.actor).toMatch(/^Persona/);
      for (const e of events) {
        expect(Object.keys(e).sort()).toEqual(['actor', 'createdAt', 'id', 'metadata', 'outcome', 'type']);
      }
      const text = JSON.stringify(events);
      expect(text).not.toContain(b.admin.email);
      expect(text).not.toContain(b.domain);
      expect(text).not.toContain(a.admin.userId);
      // solo los tipos de organización: ni logins ni nada de la cuenta
      expect(types.every((t) => t.startsWith('ORG_'))).toBe(true);
    });

    it('se pagina por fecha', async () => {
      const org = await makeOrg();
      const all = (await org.admin.browser.get('/api/org/audit')).body as Array<{ createdAt: string }>;
      expect(all.length).toBeGreaterThanOrEqual(4);
      const older = (await org.admin.browser.get(`/api/org/audit?before=${encodeURIComponent(all[1].createdAt)}`)).body as Array<{ createdAt: string }>;
      expect(older.every((e) => new Date(e.createdAt) < new Date(all[1].createdAt))).toBe(true);
      expect(older.length).toBeLessThan(all.length);
      expect((await org.admin.browser.get('/api/org/audit?before=no-es-fecha')).status).toBe(400);
    });
  });
});
