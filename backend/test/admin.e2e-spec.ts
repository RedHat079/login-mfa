import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { generate } from 'otplib';
import { grantRole } from '../src/authz/grant-role.js';
import type { Role } from '../src/authz/policy.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { FakeBrowser, createTestApp, mailboxOf, signUpVerified, testEmails, enterStaffPortal } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Roles, permisos y administración de cuentas (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('admin');
  const password = 'clave-de-prueba-segura-123';
  const userIds: string[] = [];
  const usedEmails: string[] = [];

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.auditEvent.deleteMany({
      where: { OR: [{ userId: { in: userIds } }, ...userIds.map((id) => ({ metadata: { path: ['targetUserId'], equals: id } }))] },
    });
    // Solo los contadores de ESTE archivo: los demás corren en paralelo y usan los suyos.
    await prisma.loginAttempt.deleteMany({ where: { emailHash: { in: usedEmails.map((e) => createHash('sha256').update(e).digest('hex')) } } });
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  type U = { email: string; userId: string; secret: string; browser: FakeBrowser };

  /** Usuario completo (verificado, con MFA y sesión abierta) con el rol indicado. */
  async function makeUser(role: Role = 'USER', { mfa = true } = {}): Promise<U> {
    const email = emails.next();
    usedEmails.push(email);
    const browser = new FakeBrowser(app);
    await signUpVerified(app, browser, { name: `Usuario ${role}`, email, password });
    let secret = '';
    if (mfa) {
      secret = (await browser.post('/api/auth/mfa/setup')).body.manualKey;
      expect((await browser.post('/api/auth/mfa/enable', { code: await generate({ secret }) })).status).toBe(200);
    }
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    userIds.push(user.id);
    if (role !== 'USER') {
      await prisma.user.update({ where: { id: user.id }, data: { role } });
      await enterStaffPortal(app, browser, { email, password, secret, userId: user.id }); // el equipo entra por su puerta
    }
    return { email, userId: user.id, secret, browser };
  }

  /** Código TOTP válido de ahora (se "olvida" el último paso usado: equivale a esperar 30 s). */
  async function code(u: U) {
    await prisma.user.update({ where: { id: u.userId }, data: { mfaLastUsedStep: null } });
    return generate({ secret: u.secret });
  }

  /** Confirmar identidad (modo sudo) en el navegador dado. */
  async function sudo(u: U, browser = u.browser) {
    const res = await browser.post('/api/account/reauth', { password, code: await code(u) });
    expect(res.status).toBe(200);
  }

  /** Un dispositivo nuevo del mismo usuario, con sesión completa. */
  async function newDevice(u: U) {
    const b = new FakeBrowser(app);
    await b.get('/api/auth/session');
    const role = (await prisma.user.findUniqueOrThrow({ where: { id: u.userId } })).role;
    await b.post('/api/auth/login', { email: u.email, password, portal: role === 'USER' ? 'MEMBER' : 'STAFF' });
    expect((await b.post('/api/auth/mfa/verify', { code: await code(u) })).status).toBe(200);
    return b;
  }

  const denials = (userId: string) => prisma.auditEvent.findMany({ where: { userId, type: 'AUTHZ_DENIED' }, orderBy: { createdAt: 'asc' } });
  const roleOf = async (u: U) => (await prisma.user.findUniqueOrThrow({ where: { id: u.userId } })).role;

  describe('quién entra al área de administración', () => {
    it('sin sesión → 401', async () => {
      const res = await new FakeBrowser(app).get('/api/admin/users');
      expect(res.status).toBe(401);
    });

    it('con la sesión a medias (contraseña sin MFA), ni siquiera un OWNER entra → 401', async () => {
      const owner = await makeUser('OWNER');
      const halfway = new FakeBrowser(app);
      await halfway.get('/api/auth/session');
      await halfway.post('/api/auth/login', { email: owner.email, password });
      expect((await halfway.get('/api/admin/users')).status).toBe(401);
    });

    it('un USER recibe 403 en TODAS las rutas de administración, sin datos, y queda registrado', async () => {
      const user = await makeUser('USER');
      const other = await makeUser('USER');
      await sudo(user); // incluso con la identidad confirmada

      const id = other.userId;
      const responses = [
        await user.browser.get('/api/admin/users'),
        await user.browser.get(`/api/admin/users/${id}`),
        await user.browser.post(`/api/admin/users/${id}/disable`, {}),
        await user.browser.post(`/api/admin/users/${id}/enable`, {}),
        await user.browser.post(`/api/admin/users/${id}/revoke-sessions`, {}),
        await user.browser.post(`/api/admin/users/${id}/role`, { role: 'OWNER' }),
        await user.browser.get('/api/admin/audit'),
      ];
      for (const res of responses) {
        expect(res.status).toBe(403);
        expect(res.body).toEqual({ message: 'No tienes permiso para esta acción', code: 'FORBIDDEN' });
      }
      const logged = await denials(user.userId);
      expect(logged).toHaveLength(7);
      // Su sesión es de la entrada de miembros: la primera barrera (la entrada) ya lo para.
      expect(logged.every((e) => (e.metadata as { reason: string }).reason === 'wrong-portal')).toBe(true);
      expect(await roleOf(other)).toBe('USER');
    });

    it('el rol se lee de la BD en cada petición: quitarlo surte efecto en la misma sesión', async () => {
      const support = await makeUser('SUPPORT');
      expect((await support.browser.get('/api/admin/users')).status).toBe(200);
      await prisma.user.update({ where: { id: support.userId }, data: { role: 'USER' } }); // lo degradan
      // Su sesión era de la entrada del equipo y ya no cuadra con su rol: se cierra en esa misma petición.
      expect((await support.browser.get('/api/admin/users')).status).toBe(401);
      expect(await prisma.session.count({ where: { userId: support.userId } })).toBe(0);
    });

    it('/users/me informa el rol (solo para mostrar u ocultar opciones)', async () => {
      const u = await makeUser('SUPPORT');
      expect((await u.browser.get('/api/users/me')).body.role).toBe('SUPPORT');
    });

    it('no se puede obtener un rol por asignación masiva: el registro rechaza el campo', async () => {
      const b = new FakeBrowser(app);
      await b.get('/api/auth/session');
      const res = await b.post('/api/auth/register', { name: 'X', email: emails.next(), password, role: 'OWNER' });
      expect(res.status).toBe(400);
    });
  });

  describe('lectura (SUPPORT)', () => {
    let support: U;
    let users: U[];

    beforeAll(async () => {
      support = await makeUser('SUPPORT');
      users = [await makeUser('USER'), await makeUser('USER'), await makeUser('USER')];
    });

    it('lista usuarios sin ningún dato secreto', async () => {
      const res = await support.browser.get('/api/admin/users?limit=100');
      expect(res.status).toBe(200);
      const dump = JSON.stringify(res.body);
      expect(dump).not.toMatch(/passwordHash|mfaSecret|mfaPending|tokenHash|codeHash|argon2|mfaLastUsedStep/);
      const me = res.body.users.find((u: { id: string }) => u.id === support.userId);
      expect(me).toMatchObject({ email: support.email, role: 'SUPPORT', emailVerified: true, mfaEnabled: true, disabled: false });
      expect(Object.keys(me).sort()).toEqual(['createdAt', 'disabled', 'email', 'emailVerified', 'id', 'mfaEnabled', 'name', 'role']);
    });

    it('pagina con cursor sin repetir ni saltarse a nadie', async () => {
      // El cursor avanza: con límite 2, la segunda página no repite a nadie de la primera.
      const p1 = await support.browser.get('/api/admin/users?limit=2');
      const p2 = await support.browser.get(`/api/admin/users?limit=2&cursor=${p1.body.nextCursor}`);
      expect(p1.body.users).toHaveLength(2);
      const firstIds = new Set(p1.body.users.map((u: { id: string }) => u.id));
      for (const u of p2.body.users) expect(firstIds.has(u.id)).toBe(false);
      // Recorrido completo con páginas de 50: otros archivos de test crean cientos de usuarios a la vez y, de 2 en 2,
      // se agotaría el límite de peticiones por minuto de esta IP.
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res = await support.browser.get(`/api/admin/users?limit=50${cursor ? `&cursor=${cursor}` : ''}`);
        expect(res.status).toBe(200);
        expect(res.body.users.length).toBeLessThanOrEqual(50);
        seen.push(...res.body.users.map((u: { id: string }) => u.id));
        cursor = res.body.nextCursor;
      } while (cursor && ++pages < 200);
      expect(new Set(seen).size).toBe(seen.length);
      for (const u of [support, ...users]) expect(seen).toContain(u.userId);
    });

    it('busca por fragmento de correo', async () => {
      const res = await support.browser.get(`/api/admin/users?query=${encodeURIComponent(users[0].email.slice(0, 20))}`);
      expect(res.body.users.map((u: { id: string }) => u.id)).toContain(users[0].userId);
      expect(res.body.users.length).toBeLessThan(50);
    });

    it('valida la consulta: límite fuera de rango, cursor inválido o parámetros extra → 400', async () => {
      for (const q of ['limit=0', 'limit=101', 'limit=abc', 'cursor=no-es-uuid', 'rol=OWNER']) {
        expect((await support.browser.get(`/api/admin/users?${q}`)).status).toBe(400);
      }
    });

    it('el detalle incluye las sesiones activas; un id desconocido da 404 y uno mal formado 400', async () => {
      const res = await support.browser.get(`/api/admin/users/${users[0].userId}`);
      expect(res.status).toBe(200);
      expect(res.body.activeSessions).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|mfaSecret/);
      expect((await support.browser.get('/api/admin/users/00000000-0000-4000-8000-000000000000')).status).toBe(404);
      expect((await support.browser.get('/api/admin/users/xyz')).status).toBe(400);
    });

    it('cada consulta queda en la auditoría, SIN guardar lo que se buscó', async () => {
      const term = users[1].email.slice(0, 18);
      await support.browser.get(`/api/admin/users?query=${encodeURIComponent(term)}`);
      await support.browser.get(`/api/admin/users/${users[1].userId}`);
      const reads = await prisma.auditEvent.findMany({ where: { userId: support.userId, type: 'ADMIN_READ' } });
      expect(reads.length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(reads)).not.toContain(term);
      expect(reads.some((e) => (e.metadata as { targetUserId?: string }).targetUserId === users[1].userId)).toBe(true);
    });

    it('SUPPORT no puede leer el registro de auditoría (eso es de SECURITY_ADMIN)', async () => {
      expect((await support.browser.get('/api/admin/audit')).status).toBe(403);
    });
  });

  describe('desactivar y reactivar cuentas', () => {
    it('sin confirmar la identidad → 403 REAUTH_REQUIRED, y eso NO se registra como violación', async () => {
      const support = await makeUser('SUPPORT');
      const victim = await makeUser('USER');
      const res = await support.browser.post(`/api/admin/users/${victim.userId}/disable`, {});
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('REAUTH_REQUIRED');
      expect(await denials(support.userId)).toHaveLength(0);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: victim.userId } })).disabledAt).toBeNull();
    });

    it('la confirmación es de la SESIÓN: otro dispositivo del mismo administrador no la hereda', async () => {
      const support = await makeUser('SUPPORT');
      const victim = await makeUser('USER');
      await sudo(support);
      const other = await newDevice(support);
      expect((await other.post(`/api/admin/users/${victim.userId}/disable`, {})).body.code).toBe('REAUTH_REQUIRED');
      expect((await support.browser.post(`/api/admin/users/${victim.userId}/disable`, {})).status).toBe(200);
    });

    describe('efectos', () => {
      let support: U;
      let victim: U;
      let victimDevice: FakeBrowser;
      let res: Awaited<ReturnType<FakeBrowser['post']>>;

      beforeAll(async () => {
        support = await makeUser('SUPPORT');
        victim = await makeUser('USER');
        victimDevice = await newDevice(victim);
        await sudo(support);
        res = await support.browser.post(`/api/admin/users/${victim.userId}/disable`, { reason: 'Reporte de abuso #123' });
      });

      it('responde 200 con las sesiones cerradas', () => {
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ disabled: true, closedSessions: 2 });
      });

      it('cierra todas sus sesiones al instante', async () => {
        expect((await victim.browser.get('/api/users/me')).status).toBe(401);
        expect((await victimDevice.get('/api/users/me')).status).toBe(401);
      });

      it('no puede iniciar sesión: con la contraseña correcta recibe 403 ACCOUNT_DISABLED; con una incorrecta, el 401 de siempre', async () => {
        const b = new FakeBrowser(app);
        await b.get('/api/auth/session');
        const right = await b.post('/api/auth/login', { email: victim.email, password });
        expect(right.status).toBe(403);
        expect(right.body.code).toBe('ACCOUNT_DISABLED');
        const wrong = await b.post('/api/auth/login', { email: victim.email, password: 'contraseña-equivocada' });
        expect(wrong.status).toBe(401);
      });

      it('tampoco puede recuperar la contraseña (no se envía el enlace)', async () => {
        const before = mailboxOf(app).to(victim.email).length;
        const b = new FakeBrowser(app);
        await b.get('/api/auth/session');
        expect((await b.post('/api/auth/forgot-password', { email: victim.email })).status).toBe(202);
        expect(mailboxOf(app).to(victim.email)).toHaveLength(before);
      });

      it('un enlace de recuperación pedido ANTES de desactivarla tampoco sirve', async () => {
        const early = await makeUser('USER', { mfa: false });
        const b = new FakeBrowser(app);
        await b.get('/api/auth/session');
        await b.post('/api/auth/forgot-password', { email: early.email });
        const token = mailboxOf(app).resetToken(early.email);
        expect(token).toBeDefined();

        await prisma.user.update({ where: { id: early.userId }, data: { disabledAt: new Date() } });
        const res = await b.post('/api/auth/reset-password', { token, newPassword: 'una-clave-nueva-muy-segura-456' });
        expect(res.status).toBe(400);
      });

      it('una sesión que se hubiera colado en una carrera tampoco vale', async () => {
        const racer = await makeUser('USER');
        await prisma.user.update({ where: { id: racer.userId }, data: { disabledAt: new Date() } }); // sin cerrar sesiones
        expect((await racer.browser.get('/api/users/me')).status).toBe(401);
      });

      it('queda en la auditoría con quién lo hizo, a quién y por qué', async () => {
        const event = await prisma.auditEvent.findFirstOrThrow({ where: { userId: support.userId, type: 'USER_DISABLED' } });
        expect(event.metadata).toEqual({ targetUserId: victim.userId, closedSessions: 2, reason: 'Reporte de abuso #123' });
      });

      it('al reactivarla puede volver a entrar', async () => {
        await sudo(support);
        const enable = await support.browser.post(`/api/admin/users/${victim.userId}/enable`, {});
        expect(enable.status).toBe(200);
        const b = new FakeBrowser(app);
        await b.get('/api/auth/session');
        expect((await b.post('/api/auth/login', { email: victim.email, password })).body).toEqual({ stage: 'MFA_PENDING' });
        expect(await prisma.auditEvent.count({ where: { userId: support.userId, type: 'USER_ENABLED' } })).toBe(1);
      });
    });

    it('desactivar dos veces es inofensivo', async () => {
      const support = await makeUser('SUPPORT');
      const victim = await makeUser('USER');
      await sudo(support);
      expect((await support.browser.post(`/api/admin/users/${victim.userId}/disable`, {})).status).toBe(200);
      expect((await support.browser.post(`/api/admin/users/${victim.userId}/disable`, {})).status).toBe(200);
    });

    it('valida el cuerpo: motivo demasiado largo o campos extra → 400', async () => {
      const support = await makeUser('SUPPORT');
      const victim = await makeUser('USER');
      await sudo(support);
      expect((await support.browser.post(`/api/admin/users/${victim.userId}/disable`, { reason: 'x'.repeat(201) })).status).toBe(400);
      expect((await support.browser.post(`/api/admin/users/${victim.userId}/disable`, { role: 'OWNER' })).status).toBe(400);
      expect((await support.browser.post('/api/admin/users/no-es-uuid/disable', {})).status).toBe(400);
    });

    it('un usuario inexistente → 404', async () => {
      const support = await makeUser('SUPPORT');
      await sudo(support);
      expect((await support.browser.post('/api/admin/users/00000000-0000-4000-8000-000000000000/disable', {})).status).toBe(404);
    });

    it('sin el header CSRF → 403', async () => {
      const support = await makeUser('SUPPORT');
      const victim = await makeUser('USER');
      await sudo(support);
      expect((await support.browser.post(`/api/admin/users/${victim.userId}/disable`, {}, { csrf: false })).status).toBe(403);
    });
  });

  describe('jerarquía y autoprotección (denegaciones explícitas)', () => {
    const attempts = [
      // [actor, objetivo]: todas deben ser rechazadas
      ['SUPPORT', 'SUPPORT'],
      ['SUPPORT', 'SECURITY_ADMIN'],
      ['SUPPORT', 'OWNER'],
      ['SECURITY_ADMIN', 'SECURITY_ADMIN'],
      ['SECURITY_ADMIN', 'OWNER'],
      ['OWNER', 'OWNER'],
    ] as const;

    it.each(attempts)('%s NO puede desactivar a %s ni cerrarle las sesiones', async (actorRole, targetRole) => {
      const actor = await makeUser(actorRole);
      const target = await makeUser(targetRole);
      await sudo(actor);

      const disable = await actor.browser.post(`/api/admin/users/${target.userId}/disable`, {});
      const revoke = await actor.browser.post(`/api/admin/users/${target.userId}/revoke-sessions`, {});
      expect(disable.status).toBe(403);
      expect(revoke.status).toBe(403);
      expect(disable.body.code).toBe('FORBIDDEN');

      expect((await prisma.user.findUniqueOrThrow({ where: { id: target.userId } })).disabledAt).toBeNull();
      expect((await target.browser.get('/api/users/me')).status).toBe(200); // su sesión sigue viva
      const reasons = (await denials(actor.userId)).map((e) => (e.metadata as { reason: string }).reason);
      expect(reasons).toEqual(['target-not-lower', 'target-not-lower']);
    });

    it('quien actúa sobre un rango inferior sí puede (SECURITY_ADMIN → SUPPORT, OWNER → SECURITY_ADMIN)', async () => {
      const secAdmin = await makeUser('SECURITY_ADMIN');
      const support = await makeUser('SUPPORT');
      await sudo(secAdmin);
      expect((await secAdmin.browser.post(`/api/admin/users/${support.userId}/disable`, {})).status).toBe(200);

      const owner = await makeUser('OWNER');
      await sudo(owner);
      expect((await owner.browser.post(`/api/admin/users/${secAdmin.userId}/disable`, {})).status).toBe(200);
    });

    it('nadie puede actuar sobre sí mismo, ni siendo OWNER', async () => {
      for (const role of ['SUPPORT', 'SECURITY_ADMIN', 'OWNER'] as const) {
        const u = await makeUser(role);
        await sudo(u);
        expect((await u.browser.post(`/api/admin/users/${u.userId}/disable`, {})).status).toBe(403);
        expect((await u.browser.post(`/api/admin/users/${u.userId}/revoke-sessions`, {})).status).toBe(403);
        expect((await u.browser.get('/api/users/me')).status).toBe(200);
      }
    });

    it('un administrador desactivado pierde su sesión y su poder en el acto', async () => {
      const owner = await makeUser('OWNER');
      const support = await makeUser('SUPPORT');
      await sudo(owner);
      expect((await support.browser.get('/api/admin/users')).status).toBe(200);
      await owner.browser.post(`/api/admin/users/${support.userId}/disable`, {});
      expect((await support.browser.get('/api/admin/users')).status).toBe(401);
    });
  });

  describe('cerrar las sesiones de un usuario', () => {
    it('cierra las de la víctima y no las del administrador', async () => {
      const support = await makeUser('SUPPORT');
      const victim = await makeUser('USER');
      const device = await newDevice(victim);
      await sudo(support);

      const res = await support.browser.post(`/api/admin/users/${victim.userId}/revoke-sessions`, {});
      expect(res.body).toEqual({ closedSessions: 2 });
      expect((await device.get('/api/users/me')).status).toBe(401);
      expect((await support.browser.get('/api/users/me')).status).toBe(200);
      const event = await prisma.auditEvent.findFirstOrThrow({ where: { userId: support.userId, type: 'SESSIONS_REVOKED_BY_ADMIN' } });
      expect(event.metadata).toEqual({ targetUserId: victim.userId, closedSessions: 2 });
    });
  });

  describe('asignar roles', () => {
    it('OWNER concede SUPPORT a un usuario con MFA: surte efecto al instante, queda registrado y se avisa al afectado', async () => {
      const owner = await makeUser('OWNER');
      const target = await makeUser('USER');
      expect((await target.browser.get('/api/admin/users')).status).toBe(403);
      await sudo(owner);

      const res = await owner.browser.post(`/api/admin/users/${target.userId}/role`, { role: 'SUPPORT' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ role: 'SUPPORT' });
      expect(await roleOf(target)).toBe('SUPPORT');
      // Su sesión era de la entrada de miembros: se cierra. Con el rol nuevo entra por la del equipo.
      expect((await target.browser.get('/api/admin/users')).status).toBe(401);
      await enterStaffPortal(app, target.browser, { email: target.email, password, secret: target.secret, userId: target.userId });
      expect((await target.browser.get('/api/admin/users')).status).toBe(200);

      const event = await prisma.auditEvent.findFirstOrThrow({ where: { userId: owner.userId, type: 'ROLE_CHANGED' } });
      expect(event.metadata).toEqual({ targetUserId: target.userId, from: 'USER', to: 'SUPPORT' });
      const notice = mailboxOf(app).to(target.email).find((m) => m.text.includes('cambió el rol de tu cuenta'));
      expect(notice?.text).toContain('SUPPORT');
    });

    it('un OWNER NO se puede crear por la API: ni siquiera otro OWNER puede concederlo', async () => {
      const owner = await makeUser('OWNER');
      const target = await makeUser('USER');
      await sudo(owner);
      const res = await owner.browser.post(`/api/admin/users/${target.userId}/role`, { role: 'OWNER' });
      expect(res.status).toBe(403);
      expect(await roleOf(target)).toBe('USER');
      expect(((await denials(owner.userId))[0].metadata as { reason: string }).reason).toBe('role-not-assignable');
    });

    it('un rol de administración exige cuenta con MFA activo', async () => {
      const owner = await makeUser('OWNER');
      const noMfa = await makeUser('USER', { mfa: false });
      await sudo(owner);
      expect((await owner.browser.post(`/api/admin/users/${noMfa.userId}/role`, { role: 'SECURITY_ADMIN' })).status).toBe(403);
      expect(await roleOf(noMfa)).toBe('USER');
      expect(((await denials(owner.userId))[0].metadata as { reason: string }).reason).toBe('target-not-eligible');
    });

    it('nadie cambia su propio rol, ni un OWNER; ni toca el de otro OWNER', async () => {
      const owner = await makeUser('OWNER');
      const other = await makeUser('OWNER');
      await sudo(owner);
      expect((await owner.browser.post(`/api/admin/users/${owner.userId}/role`, { role: 'USER' })).status).toBe(403);
      expect((await owner.browser.post(`/api/admin/users/${other.userId}/role`, { role: 'USER' })).status).toBe(403);
      expect(await roleOf(owner)).toBe('OWNER');
      expect(await roleOf(other)).toBe('OWNER');
    });

    it.each(['SUPPORT', 'SECURITY_ADMIN'] as const)('%s no puede asignar roles (escalada de privilegios)', async (role) => {
      const actor = await makeUser(role);
      const accomplice = await makeUser('USER');
      await sudo(actor);
      expect((await actor.browser.post(`/api/admin/users/${accomplice.userId}/role`, { role: 'SECURITY_ADMIN' })).status).toBe(403);
      expect((await actor.browser.post(`/api/admin/users/${actor.userId}/role`, { role: 'OWNER' })).status).toBe(403);
      expect(await roleOf(accomplice)).toBe('USER');
      expect(await roleOf(actor)).toBe(role);
    });

    it('sin confirmar la identidad → 403 REAUTH_REQUIRED', async () => {
      const owner = await makeUser('OWNER');
      const target = await makeUser('USER');
      const res = await owner.browser.post(`/api/admin/users/${target.userId}/role`, { role: 'SUPPORT' });
      expect(res.body.code).toBe('REAUTH_REQUIRED');
    });

    it('un rol inventado o ausente → 400', async () => {
      const owner = await makeUser('OWNER');
      const target = await makeUser('USER');
      await sudo(owner);
      expect((await owner.browser.post(`/api/admin/users/${target.userId}/role`, { role: 'GOD' })).status).toBe(400);
      expect((await owner.browser.post(`/api/admin/users/${target.userId}/role`, {})).status).toBe(400);
    });

    it('quitar un rol (volver a USER) funciona y cierra el poder al instante', async () => {
      const owner = await makeUser('OWNER');
      const support = await makeUser('SUPPORT');
      await sudo(owner);
      expect((await owner.browser.post(`/api/admin/users/${support.userId}/role`, { role: 'USER' })).status).toBe(200);
      expect((await support.browser.get('/api/admin/users')).status).toBe(401); // sus sesiones se cerraron
      expect(await prisma.session.count({ where: { userId: support.userId } })).toBe(0);
    });
  });

  describe('registro de auditoría (SECURITY_ADMIN)', () => {
    let sec: U;
    let victim: U;

    beforeAll(async () => {
      sec = await makeUser('SECURITY_ADMIN');
      victim = await makeUser('USER');
      const b = new FakeBrowser(app);
      await b.get('/api/auth/session');
      await b.post('/api/auth/login', { email: victim.email, password: 'contraseña-equivocada' });
    });

    it('lee eventos, filtra por usuario y por tipo, y no contiene secretos', async () => {
      const mine = await sec.browser.get(`/api/admin/audit?userId=${victim.userId}&limit=100`);
      expect(mine.status).toBe(200);
      expect(mine.body.events.length).toBeGreaterThan(0);
      expect(mine.body.events.every((e: { userId: string }) => e.userId === victim.userId)).toBe(true);
      expect(JSON.stringify(mine.body)).not.toMatch(new RegExp(`${password}|passwordHash|tokenHash`));

      const byType = await sec.browser.get('/api/admin/audit?type=LOGIN_FAILURE&limit=100');
      expect(byType.body.events.every((e: { type: string }) => e.type === 'LOGIN_FAILURE')).toBe(true);
    });

    it('pagina con cursor sin repetir eventos', async () => {
      const first = await sec.browser.get('/api/admin/audit?limit=3');
      expect(first.body.events).toHaveLength(3);
      expect(first.body.nextCursor).toBeTruthy();
      const second = await sec.browser.get(`/api/admin/audit?limit=3&cursor=${first.body.nextCursor}`);
      const ids = [...first.body.events, ...second.body.events].map((e: { id: string }) => e.id);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it('un tipo inventado o un parámetro extra → 400', async () => {
      expect((await sec.browser.get('/api/admin/audit?type=INVENTADO')).status).toBe(400);
      expect((await sec.browser.get('/api/admin/audit?foo=bar')).status).toBe(400);
    });

    it('consultar el registro también queda registrado', async () => {
      await sec.browser.get(`/api/admin/audit?userId=${victim.userId}`);
      const reads = await prisma.auditEvent.findMany({ where: { userId: sec.userId, type: 'ADMIN_READ' } });
      expect(reads.some((e) => (e.metadata as { permission?: string; targetUserId?: string }).permission === 'audit:read' && (e.metadata as { targetUserId?: string }).targetUserId === victim.userId)).toBe(true);
    });
  });

  describe('el rol inicial se concede desde el servidor (grantRole)', () => {
    it('crea un OWNER a una cuenta sana, con evento de auditoría sin actor y marcado como "cli"', async () => {
      const u = await makeUser('USER');
      const result = await grantRole(prisma, `  ${u.email.toUpperCase()} `, 'OWNER');
      expect(result).toEqual({ email: u.email, from: 'USER', to: 'OWNER' });
      expect(await roleOf(u)).toBe('OWNER');

      const event = await prisma.auditEvent.findFirstOrThrow({ where: { type: 'ROLE_CHANGED', metadata: { path: ['targetUserId'], equals: u.userId } } });
      expect(event.userId).toBeNull();
      expect(event.metadata).toEqual({ targetUserId: u.userId, from: 'USER', to: 'OWNER', via: 'cli' });
      expect((await u.browser.get('/api/admin/audit')).status).toBe(401); // sus sesiones de miembro se cerraron
      await enterStaffPortal(app, u.browser, { email: u.email, password, secret: u.secret, userId: u.userId });
      expect((await u.browser.get('/api/admin/audit')).status).toBe(200); // y el poder es real
    });

    it('rechaza correos desconocidos, roles inventados y cuentas sin verificar, sin MFA o desactivadas', async () => {
      await expect(grantRole(prisma, 'nadie@test.local', 'OWNER')).rejects.toThrow(/No existe/);
      const noMfa = await makeUser('USER', { mfa: false });
      await expect(grantRole(prisma, noMfa.email, 'OWNER')).rejects.toThrow(/MFA/);
      const ok = await makeUser('USER');
      await expect(grantRole(prisma, ok.email, 'DIOS')).rejects.toThrow(/Rol desconocido/);
      await prisma.user.update({ where: { id: ok.userId }, data: { disabledAt: new Date() } });
      await expect(grantRole(prisma, ok.email, 'OWNER')).rejects.toThrow(/desactivada/);
      await prisma.user.update({ where: { id: ok.userId }, data: { disabledAt: null, emailVerifiedAt: null } });
      await expect(grantRole(prisma, ok.email, 'OWNER')).rejects.toThrow(/verificado/);
      expect(await roleOf(noMfa)).toBe('USER');
    });

    it('quitar un rol (a USER) no exige nada de la cuenta', async () => {
      const u = await makeUser('SUPPORT', { mfa: false });
      await expect(grantRole(prisma, u.email, 'USER')).resolves.toMatchObject({ from: 'SUPPORT', to: 'USER' });
    });
  });
});
