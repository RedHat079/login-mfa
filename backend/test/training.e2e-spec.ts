import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { generate } from 'otplib';
import { DomainVerifier } from '../src/org/domain-verifier.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { Role } from '../src/generated/prisma/enums.js';
import { createTestApp, enterStaffPortal, FakeBrowser, setPlan, signUpVerified, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Capacitación (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('trn');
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

  const auditTypes = async (orgId: string) => (await prisma.auditEvent.findMany({ where: { orgId }, orderBy: { createdAt: 'asc' } })).map((e) => e.type);

  const lessonId = 'phishing-basics';
  const other = 'email-check';
  /** Respuestas correctas, leídas del propio contenido (el cliente real nunca las conoce). */
  const correctAnswers = async (id: string) => (await import('../src/training/content/index.js')).findLesson(id)!.quiz.map((q) => q.correct);
  const wrongAnswers = async (id: string) => (await import('../src/training/content/index.js')).findLesson(id)!.quiz.map((q) => (q.correct + 1) % q.options.length);
  const take = (u: U, id: string, answers: unknown) => u.browser.post(`/api/training/lessons/${id}/quiz`, { answers });
  const assign = async (org: Org, id = lessonId, dueAt?: string) => {
    await sudo(org.admin);
    return org.admin.browser.post('/api/org/training/assign', { lessonId: id, ...(dueAt && { dueAt }) });
  };
  const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

  // ─────────────────────────────────────────────────────────────

  describe('biblioteca y lecciones', () => {
    it('sin sesión: 401', async () => {
      const anon = new FakeBrowser(app);
      expect((await anon.get('/api/training/lessons')).status).toBe(401);
      expect((await anon.get(`/api/training/lessons/${lessonId}`)).status).toBe(401);
      expect((await anon.post(`/api/training/lessons/${lessonId}/quiz`, { answers: [] })).status).toBe(401);
    });

    it('cualquier persona con sesión ve las lecciones, sin empezar y sin asignar', async () => {
      const u = await makeUser();
      const res = await u.browser.get('/api/training/lessons');
      expect(res.status).toBe(200);
      expect(res.body.length).toBeGreaterThanOrEqual(6);
      for (const l of res.body) expect(l).toMatchObject({ status: 'NOT_STARTED', bestScore: null, attempts: 0, assigned: false, overdue: false });
    });

    it('la lección no revela respuestas correctas ni explicaciones', async () => {
      const u = await makeUser();
      const res = await u.browser.get(`/api/training/lessons/${lessonId}`);
      expect(res.status).toBe(200);
      expect(res.body.quiz.length).toBeGreaterThan(0);
      const json = JSON.stringify(res.body);
      expect(json).not.toContain('correct');
      expect(json).not.toContain('explanation');
    });

    it('una lección que no existe: 404', async () => {
      const u = await makeUser();
      expect((await u.browser.get('/api/training/lessons/no-existe')).status).toBe(404);
      expect((await take(u, 'no-existe', [0])).status).toBe(404);
    });
  });

  describe('cuestionarios', () => {
    it('todo correcto: aprueba, devuelve explicaciones y guarda el progreso', async () => {
      const u = await makeUser();
      const res = await take(u, lessonId, await correctAnswers(lessonId));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ score: 100, passed: true, status: 'PASSED', bestScore: 100, attempts: 1 });
      expect(res.body.results.every((r: { correct: boolean; explanation: string }) => r.correct && r.explanation.length > 0)).toBe(true);
      const list = (await u.browser.get('/api/training/lessons')).body.find((l: { id: string }) => l.id === lessonId);
      expect(list).toMatchObject({ status: 'PASSED', bestScore: 100, attempts: 1 });
    });

    it('todo mal: no aprueba, queda en curso, y las explicaciones salen igual', async () => {
      const u = await makeUser();
      const res = await take(u, lessonId, await wrongAnswers(lessonId));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ score: 0, passed: false, status: 'IN_PROGRESS', attempts: 1 });
      expect(res.body.results.every((r: { explanation: string }) => r.explanation.length > 0)).toBe(true);
    });

    it('la mejor nota no baja y aprobar no se pierde por un intento posterior malo', async () => {
      const u = await makeUser();
      await take(u, lessonId, await wrongAnswers(lessonId));
      expect((await take(u, lessonId, await correctAnswers(lessonId))).body).toMatchObject({ bestScore: 100, attempts: 2, status: 'PASSED' });
      const again = await take(u, lessonId, await wrongAnswers(lessonId));
      expect(again.body).toMatchObject({ score: 0, bestScore: 100, attempts: 3, status: 'PASSED' });
    });

    it('respuestas mal formadas: 400 y no cuentan como intento', async () => {
      const u = await makeUser();
      const n = (await correctAnswers(lessonId)).length;
      for (const bad of ['hola', [], [0], Array.from({ length: n + 1 }, () => 0), Array.from({ length: n }, () => 99), Array.from({ length: n }, () => -1), Array.from({ length: n }, () => '0'), Array.from({ length: n }, () => 0.5), Array.from({ length: 51 }, () => 0)]) {
        expect((await take(u, lessonId, bad)).status).toBe(400);
      }
      expect(await prisma.lessonProgress.count({ where: { userId: u.userId } })).toBe(0);
    });

    it('un envío sin lista de respuestas: 400', async () => {
      const u = await makeUser();
      expect((await u.browser.post(`/api/training/lessons/${lessonId}/quiz`, {})).status).toBe(400);
    });

    it('envíos a la vez no pierden intentos', async () => {
      const u = await makeUser();
      const answers = await wrongAnswers(lessonId);
      const rs = await Promise.all([1, 2, 3, 4, 5].map(() => take(u, lessonId, answers)));
      expect(rs.every((r) => r.status === 200)).toBe(true);
      const p = await prisma.lessonProgress.findUniqueOrThrow({ where: { userId_lessonId: { userId: u.userId, lessonId } } });
      expect(p.attempts).toBe(5);
    });

    it('si la lección cambia de versión, lo aprobado queda desactualizado y se reinicia al repetir', async () => {
      const u = await makeUser();
      await take(u, lessonId, await correctAnswers(lessonId));
      await prisma.lessonProgress.update({ where: { userId_lessonId: { userId: u.userId, lessonId } }, data: { lessonVersion: 0 } });
      const list = (await u.browser.get('/api/training/lessons')).body.find((l: { id: string }) => l.id === lessonId);
      expect(list).toMatchObject({ status: 'OUTDATED', bestScore: null, attempts: 0 });
      const res = await take(u, lessonId, await wrongAnswers(lessonId));
      expect(res.body).toMatchObject({ status: 'IN_PROGRESS', attempts: 1, bestScore: 0 });
    });

    it('el progreso de una persona no afecta a otra', async () => {
      const a = await makeUser();
      const b = await makeUser();
      await take(a, lessonId, await correctAnswers(lessonId));
      const list = (await b.browser.get('/api/training/lessons')).body.find((l: { id: string }) => l.id === lessonId);
      expect(list.status).toBe('NOT_STARTED');
    });
  });

  describe('asignar lecciones (organización)', () => {
    it('quien no pertenece a una organización no puede ver ni asignar: 404', async () => {
      const u = await makeUser();
      expect((await u.browser.get('/api/org/training/assignments')).status).toBe(404);
      await sudo(u);
      expect((await u.browser.post('/api/org/training/assign', { lessonId })).status).toBe(404);
      expect((await u.browser.get('/api/org/training/report')).status).toBe(404);
    });

    it('el administrador asigna con fecha, queda auditado, y el empleado la ve como asignada', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      const due = days(10);
      expect((await assign(org, lessonId, due)).status).toBe(204);
      const row = await prisma.trainingAssignment.findUniqueOrThrow({ where: { orgId_lessonId: { orgId: org.orgId, lessonId } } });
      expect(row.dueAt?.toISOString()).toBe(due);
      expect(await auditTypes(org.orgId)).toContain('TRAINING_ASSIGNED');
      const mine = (await emp.browser.get('/api/training/lessons')).body.find((l: { id: string }) => l.id === lessonId);
      expect(mine).toMatchObject({ assigned: true, overdue: false });
      expect(new Date(mine.dueAt).toISOString()).toBe(due);
      const list = (await org.admin.browser.get('/api/org/training/assignments')).body;
      expect(list.find((l: { id: string }) => l.id === lessonId)).toMatchObject({ assigned: true });
      expect(list.find((l: { id: string }) => l.id === other)).toMatchObject({ assigned: false });
    });

    it('asignar dos veces la misma lección actualiza, no duplica', async () => {
      const org = await makeOrg();
      await assign(org, lessonId, days(5));
      await assign(org, lessonId, days(20));
      expect(await prisma.trainingAssignment.count({ where: { orgId: org.orgId } })).toBe(1);
    });

    it('requiere modo sudo', async () => {
      const org = await makeOrg();
      await prisma.session.updateMany({ where: { userId: org.admin.userId }, data: { sudoUntil: null } });
      const res = await org.admin.browser.post('/api/org/training/assign', { lessonId });
      expect(res.status).toBe(403);
      expect(await prisma.trainingAssignment.count({ where: { orgId: org.orgId } })).toBe(0);
    });

    it.each([
      ['lección inexistente', { lessonId: 'no-existe' }, 404],
      ['identificador con caracteres raros', { lessonId: '../x' }, 400],
      ['sin lección', {}, 400],
      ['fecha pasada', { lessonId, dueAt: new Date(Date.now() - 1000).toISOString() }, 400],
      ['fecha a más de un año', { lessonId, dueAt: days(400) }, 400],
      ['fecha que no es fecha', { lessonId, dueAt: 'mañana' }, 400],
    ])('rechaza: %s', async (_n, body, status) => {
      const org = await makeOrg();
      await sudo(org.admin);
      expect((await org.admin.browser.post('/api/org/training/assign', body)).status).toBe(status);
      expect(await prisma.trainingAssignment.count({ where: { orgId: org.orgId } })).toBe(0);
    });

    it('con organización pendiente no se puede asignar', async () => {
      const org = await makeOrg({ approved: false });
      expect((await assign(org)).status).toBe(409);
    });

    it('permisos por rol: gestor de campañas asigna; visor y empleado no', async () => {
      const org = await makeOrg();
      const mgr = await join(org, 'CAMPAIGN_MANAGER');
      const viewer = await join(org, 'REPORT_VIEWER');
      const emp = await join(org);
      await sudo(mgr);
      expect((await mgr.browser.post('/api/org/training/assign', { lessonId })).status).toBe(204);
      for (const u of [viewer, emp]) {
        await sudo(u);
        expect((await u.browser.post('/api/org/training/assign', { lessonId: other })).status).toBe(403);
        expect((await u.browser.delete(`/api/org/training/assign/${lessonId}`)).status).toBe(403);
      }
      expect((await emp.browser.get('/api/org/training/assignments')).status).toBe(403);
      expect((await emp.browser.get('/api/org/training/report')).status).toBe(403);
      expect((await viewer.browser.get('/api/org/training/assignments')).status).toBe(200);
      expect((await viewer.browser.get('/api/org/training/report')).status).toBe(200);
    });

    it('quitar la asignación: auditado; si no estaba asignada, 404; no toca otras organizaciones', async () => {
      const a = await makeOrg();
      const b = await makeOrg();
      await assign(a);
      await assign(b);
      await sudo(a.admin);
      expect((await a.admin.browser.delete(`/api/org/training/assign/${lessonId}`)).status).toBe(204);
      expect((await a.admin.browser.delete(`/api/org/training/assign/${lessonId}`)).status).toBe(404);
      expect(await auditTypes(a.orgId)).toContain('TRAINING_UNASSIGNED');
      expect(await prisma.trainingAssignment.count({ where: { orgId: b.orgId } })).toBe(1);
    });

    it('una organización suspendida o pendiente no muestra asignaciones a sus miembros', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      await assign(org);
      await prisma.organization.update({ where: { id: org.orgId }, data: { status: 'SUSPENDED' } });
      const mine = (await emp.browser.get('/api/training/lessons')).body.find((l: { id: string }) => l.id === lessonId);
      expect(mine).toMatchObject({ assigned: false, dueAt: null });
      await prisma.organization.update({ where: { id: org.orgId }, data: { status: 'ACTIVE' } });
      expect((await emp.browser.get('/api/training/lessons')).body.find((l: { id: string }) => l.id === lessonId).assigned).toBe(true);
    });

    it('una asignación vencida se marca atrasada, salvo que ya la aprobó', async () => {
      const org = await makeOrg();
      const late = await join(org);
      const done = await join(org);
      await assign(org, lessonId, days(5));
      await prisma.trainingAssignment.updateMany({ where: { orgId: org.orgId }, data: { dueAt: new Date(Date.now() - 86_400_000) } });
      await take(done, lessonId, await correctAnswers(lessonId));
      const get = async (u: U) => (await u.browser.get('/api/training/lessons')).body.find((l: { id: string }) => l.id === lessonId);
      expect((await get(late)).overdue).toBe(true);
      expect((await get(done)).overdue).toBe(false);
    });

    it('la lista de lecciones asignables de una organización no muestra las asignaciones de otra', async () => {
      const a = await makeOrg();
      const b = await makeOrg();
      await assign(a, lessonId, days(5));
      const list = (await b.admin.browser.get('/api/org/training/assignments')).body;
      expect(list.find((l: { id: string }) => l.id === lessonId)).toMatchObject({ assigned: false, dueAt: null });
    });

    it('las asignaciones de otra organización no se ven', async () => {
      const a = await makeOrg();
      const b = await makeOrg();
      const empB = await join(b);
      await assign(a);
      const mine = (await empB.browser.get('/api/training/lessons')).body.find((l: { id: string }) => l.id === lessonId);
      expect(mine.assigned).toBe(false);
    });
  });

  describe('reporte de la organización', () => {
    it('totales con menos de 3 personas: no se enseña ninguna cifra ni nombre', async () => {
      const org = await makeOrg(); // solo el administrador (1 persona con aviso)
      const emp = await join(org); // 2 personas
      await assign(org);
      await take(emp, lessonId, await correctAnswers(lessonId));
      const res = await org.admin.browser.get('/api/org/training/report');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ visibility: 'AGGREGATE', hidden: true, members: { total: 2, included: 2, withoutNotice: 0 } });
      expect(res.body.lessons).toEqual([{ id: lessonId, title: expect.any(String), dueAt: null }]);
      expect(res.body.people).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toContain(emp.email);
    });

    it('totales con 3 o más: cifras correctas y nunca nombres ni correos', async () => {
      const org = await makeOrg();
      const e1 = await join(org);
      const e2 = await join(org);
      await assign(org);
      await take(e1, lessonId, await correctAnswers(lessonId));
      await take(e2, lessonId, await wrongAnswers(lessonId));
      const res = await org.admin.browser.get('/api/org/training/report');
      expect(res.body).toMatchObject({ hidden: false, members: { total: 3, included: 3 } });
      expect(res.body.lessons[0]).toMatchObject({ id: lessonId, passed: 1, pending: 2, overdue: 0, percent: 33 });
      expect(res.body.people).toBeUndefined();
      const json = JSON.stringify(res.body);
      for (const u of [org.admin, e1, e2]) expect(json).not.toContain(u.email);
    });

    it('solo muestra lecciones asignadas por la organización (no el resto del progreso)', async () => {
      const org = await makeOrg();
      const e1 = await join(org);
      const e2 = await join(org);
      await assign(org, lessonId);
      await take(e1, other, await correctAnswers(other));
      await take(e2, other, await correctAnswers(other));
      const res = await org.admin.browser.get('/api/org/training/report');
      expect(res.body.lessons.map((l: { id: string }) => l.id)).toEqual([lessonId]);
      expect(res.body.lessons[0].passed).toBe(0);
      expect(JSON.stringify(res.body)).not.toContain(other);
    });

    it('lo atrasado se cuenta solo para quien no aprobó', async () => {
      const org = await makeOrg();
      const e1 = await join(org);
      await join(org);
      await assign(org, lessonId, days(3));
      await prisma.trainingAssignment.updateMany({ where: { orgId: org.orgId }, data: { dueAt: new Date(Date.now() - 86_400_000) } });
      await take(e1, lessonId, await correctAnswers(lessonId));
      const res = await org.admin.browser.get('/api/org/training/report');
      expect(res.body.lessons[0]).toMatchObject({ passed: 1, pending: 2, overdue: 2 });
    });

    it('una aprobación de una versión anterior no cuenta', async () => {
      const org = await makeOrg();
      const e1 = await join(org);
      await join(org);
      await assign(org);
      await take(e1, lessonId, await correctAnswers(lessonId));
      await prisma.lessonProgress.updateMany({ where: { userId: e1.userId }, data: { lessonVersion: 0 } });
      expect((await org.admin.browser.get('/api/org/training/report')).body.lessons[0].passed).toBe(0);
    });

    it('con visibilidad nominal salen nombres y notas, aun con poca gente', async () => {
      const org = await makeOrg();
      const emp = await join(org);
      await sudo(org.admin);
      expect((await org.admin.browser.post('/api/org/settings', { resultsVisibility: 'NAMED' })).status).toBe(200);
      // El cambio sube la revisión del aviso: hasta que cada quien lo acepte de nuevo, no cuenta.
      let res = await org.admin.browser.get('/api/org/training/report');
      expect(res.body).toMatchObject({ visibility: 'NAMED', members: { included: 0, withoutNotice: 2 } });
      expect(res.body.people).toEqual([]);
      expect((await org.admin.browser.post('/api/org/notice/accept', {})).status).toBe(204);
      expect((await emp.browser.post('/api/org/notice/accept', {})).status).toBe(204);
      await assign(org);
      await take(emp, lessonId, await wrongAnswers(lessonId));
      await take(emp, lessonId, await correctAnswers(lessonId));
      res = await org.admin.browser.get('/api/org/training/report');
      expect(res.body).toMatchObject({ hidden: false, members: { included: 2, withoutNotice: 0 } });
      const me = res.body.people.find((p: { email: string }) => p.email === emp.email);
      expect(me.lessons).toEqual([{ id: lessonId, passed: true, bestScore: 100, attempts: 2 }]);
      const admin = res.body.people.find((p: { email: string }) => p.email === org.admin.email);
      expect(admin.lessons).toEqual([{ id: lessonId, passed: false, bestScore: null, attempts: 0 }]);
    });

    it('quien no ha aceptado el aviso vigente no cuenta ni se nombra', async () => {
      const org = await makeOrg();
      const e1 = await join(org);
      await join(org); // tercera persona, con el aviso al día
      await assign(org);
      await take(e1, lessonId, await correctAnswers(lessonId));
      await prisma.membership.update({ where: { userId: e1.userId }, data: { noticeRevision: 0 } });
      const res = await org.admin.browser.get('/api/org/training/report');
      expect(res.body.members).toEqual({ total: 3, included: 2, withoutNotice: 1 });
      expect(res.body.hidden).toBe(true);
    });

    it('quien sale de la organización deja de contar', async () => {
      const org = await makeOrg();
      const e1 = await join(org);
      const e2 = await join(org);
      await join(org);
      await assign(org);
      await take(e1, lessonId, await correctAnswers(lessonId));
      await take(e2, lessonId, await correctAnswers(lessonId));
      expect((await org.admin.browser.get('/api/org/training/report')).body.lessons[0].passed).toBe(2);
      expect((await e1.browser.post('/api/org/leave', {})).status).toBe(204);
      const res = await org.admin.browser.get('/api/org/training/report');
      expect(res.body.members.total).toBe(3);
      expect(res.body.lessons[0].passed).toBe(1);
    });

    it('cada consulta del reporte queda auditada, con la visibilidad y cuántas personas', async () => {
      const org = await makeOrg();
      await org.admin.browser.get('/api/org/training/report');
      const ev = await prisma.auditEvent.findFirstOrThrow({ where: { orgId: org.orgId, type: 'ORG_REPORT_READ' } });
      expect(ev.userId).toBe(org.admin.userId);
      expect(ev.metadata).toMatchObject({ visibility: 'AGGREGATE', included: 1 });
    });

    it('aislamiento: el reporte de una organización no incluye a nadie de otra', async () => {
      const a = await makeOrg();
      const b = await makeOrg();
      const bEmps = [await join(b), await join(b)];
      await join(a);
      await join(a);
      await assign(a);
      await assign(b);
      for (const e of bEmps) await take(e, lessonId, await correctAnswers(lessonId));
      const res = await a.admin.browser.get('/api/org/training/report');
      expect(res.body.members.total).toBe(3);
      expect(res.body.lessons[0].passed).toBe(0);
    });
  });
});
