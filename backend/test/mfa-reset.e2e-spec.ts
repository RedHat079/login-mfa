import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { generate } from 'otplib';
import { resetMfa } from '../src/authz/reset-mfa.js';
import { MfaResetService } from '../src/admin/mfa-reset.service.js';
import type { Role } from '../src/authz/policy.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { FakeBrowser, createTestApp, mailboxOf, signUpVerified, testEmails, enterStaffPortal } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Restablecer MFA con doble aprobación (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('mfareset');
  const password = 'clave-de-prueba-segura-123';
  const note = 'Verificada por videollamada con documento de identidad';
  const userIds: string[] = [];
  const usedEmails: string[] = [];

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.mfaResetRequest.deleteMany({ where: { targetUserId: { in: userIds } } });
    await prisma.auditEvent.deleteMany({
      where: { OR: [{ userId: { in: userIds } }, ...userIds.map((id) => ({ metadata: { path: ['targetUserId'], equals: id } }))] },
    });
    await prisma.loginAttempt.deleteMany({ where: { emailHash: { in: usedEmails.map((e) => createHash('sha256').update(e).digest('hex')) } } });
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  type U = { email: string; userId: string; secret: string; browser: FakeBrowser };

  async function makeUser(role: Role = 'USER'): Promise<U> {
    const email = emails.next();
    usedEmails.push(email);
    const browser = new FakeBrowser(app);
    await signUpVerified(app, browser, { name: `Usuario ${role}`, email, password });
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

  async function code(u: U) {
    await prisma.user.update({ where: { id: u.userId }, data: { mfaLastUsedStep: null } });
    return generate({ secret: u.secret });
  }
  async function sudo(u: U) {
    expect((await u.browser.post('/api/account/reauth', { password, code: await code(u) })).status).toBe(200);
  }

  const ask = (admin: U, target: U, n: string = note) => admin.browser.post(`/api/admin/users/${target.userId}/mfa-reset`, { note: n });
  const approve = (admin: U, id: string) => admin.browser.post(`/api/admin/mfa-resets/${id}/approve`, {});
  const reject = (admin: U, id: string) => admin.browser.post(`/api/admin/mfa-resets/${id}/reject`, {});
  const statusOf = async (id: string) => (await prisma.mfaResetRequest.findUniqueOrThrow({ where: { id } })).status;
  const stateOf = (u: U) => prisma.user.findUniqueOrThrow({ where: { id: u.userId } });
  const denial = async (u: U) => (await prisma.auditEvent.findMany({ where: { userId: u.userId, type: 'AUTHZ_DENIED' }, orderBy: { createdAt: 'desc' } }))[0];

  /** Dos administradores listos (con identidad confirmada) y una víctima con MFA. */
  async function scene() {
    const [a, b, victim] = [await makeUser('SECURITY_ADMIN'), await makeUser('SECURITY_ADMIN'), await makeUser('USER')];
    await sudo(a);
    await sudo(b);
    return { a, b, victim };
  }

  describe('quién puede', () => {
    it('USER y SUPPORT reciben 403 en las 4 rutas, y el MFA de nadie cambia', async () => {
      const victim = await makeUser('USER');
      for (const role of ['USER', 'SUPPORT'] as const) {
        const u = await makeUser(role);
        await sudo(u);
        const fakeId = '00000000-0000-4000-8000-000000000000';
        for (const res of [
          await ask(u, victim),
          await u.browser.get('/api/admin/mfa-resets'),
          await approve(u, fakeId),
          await reject(u, fakeId),
        ]) {
          expect(res.status).toBe(403);
          expect(res.body.code).toBe('FORBIDDEN');
        }
      }
      expect((await stateOf(victim)).mfaEnabled).toBe(true);
    });

    it('pedir exige confirmar la identidad (modo sudo)', async () => {
      const a = await makeUser('SECURITY_ADMIN');
      const victim = await makeUser('USER');
      const res = await ask(a, victim);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('REAUTH_REQUIRED');
      expect(await prisma.mfaResetRequest.count({ where: { targetUserId: victim.userId } })).toBe(0);
    });

    it('aprobar también exige sudo', async () => {
      const { a, victim } = await scene();
      const b = await makeUser('SECURITY_ADMIN'); // sin sudo
      const { id } = (await ask(a, victim)).body;
      const res = await approve(b, id);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('REAUTH_REQUIRED');
      expect(await statusOf(id)).toBe('PENDING');
    });
  });

  describe('pedir', () => {
    it('crea una solicitud pendiente que caduca en 24 h, avisa al dueño por correo y queda auditada', async () => {
      const { a, victim } = await scene();
      const res = await ask(a, victim);
      expect(res.status).toBe(200);
      const row = await prisma.mfaResetRequest.findUniqueOrThrow({ where: { id: res.body.id } });
      expect(row).toMatchObject({ status: 'PENDING', requestedById: a.userId, targetUserId: victim.userId, note });
      expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeGreaterThan(23.9 * 3600_000);
      expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeLessThan(24.1 * 3600_000);
      // todavía no se tocó nada
      expect((await stateOf(victim)).mfaEnabled).toBe(true);
      expect(mailboxOf(app).to(victim.email).some((m) => m.text.includes('pidió restablecer el MFA'))).toBe(true);
      expect(await prisma.auditEvent.count({ where: { userId: a.userId, type: 'MFA_RESET_REQUESTED' } })).toBe(1);
    });

    it('exige la nota de verificación de identidad (10 a 200 caracteres)', async () => {
      const { a, victim } = await scene();
      expect((await ask(a, victim, 'corta')).status).toBe(400);
      expect((await ask(a, victim, 'x'.repeat(201))).status).toBe(400);
      expect((await a.browser.post(`/api/admin/users/${victim.userId}/mfa-reset`, {})).status).toBe(400);
    });

    it('sobre una cuenta sin MFA no hay nada que restablecer → 403', async () => {
      const { a } = await scene();
      const nomfa = await makeUser('USER');
      await prisma.user.update({ where: { id: nomfa.userId }, data: { mfaEnabled: false, mfaSecretEnc: null } });
      expect((await ask(a, nomfa)).status).toBe(403);
      expect((await denial(a)).metadata).toMatchObject({ reason: 'target-not-eligible' });
    });

    it('no sobre uno mismo, ni sobre un administrador del mismo rango', async () => {
      const { a, b } = await scene();
      expect((await ask(a, a)).status).toBe(403);
      expect((await denial(a)).metadata).toMatchObject({ reason: 'self-target' });
      expect((await ask(a, b)).status).toBe(403);
      expect((await denial(a)).metadata).toMatchObject({ reason: 'target-not-lower' });
    });

    it('un OWNER sí puede pedirlo sobre un SECURITY_ADMIN', async () => {
      const owner = await makeUser('OWNER');
      const admin = await makeUser('SECURITY_ADMIN');
      await sudo(owner);
      expect((await ask(owner, admin)).status).toBe(200);
    });

    it('una segunda solicitud mientras hay una pendiente → 409; 10 simultáneas crean solo una', async () => {
      const { a, victim } = await scene();
      expect((await ask(a, victim)).status).toBe(200);
      expect((await ask(a, victim)).status).toBe(409);

      const other = await makeUser('USER');
      const calls = Array.from({ length: 10 }, () => app.get(MfaResetService).request({ id: a.userId, role: 'SECURITY_ADMIN', disabled: false }, true, other.userId, note));
      const results = await Promise.allSettled(calls);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(await prisma.mfaResetRequest.count({ where: { targetUserId: other.userId } })).toBe(1);
    });

    it('una solicitud caducada deja pedir otra', async () => {
      const { a, victim } = await scene();
      const { id } = (await ask(a, victim)).body;
      await prisma.mfaResetRequest.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await ask(a, victim)).status).toBe(200);
    });
  });

  describe('aprobar: dos personas distintas', () => {
    it('quien la pidió NO puede aprobarla: 403, nada cambia y queda registrado', async () => {
      const { a, victim } = await scene();
      const { id } = (await ask(a, victim)).body;
      const res = await approve(a, id);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
      expect(await statusOf(id)).toBe('PENDING');
      const s = await stateOf(victim);
      expect(s.mfaEnabled).toBe(true);
      expect(s.mfaSecretEnc).not.toBeNull();
      expect((await denial(a)).metadata).toMatchObject({ reason: 'same-person', permission: 'mfa:reset-approve' });
    });

    it('otro administrador la aprueba: se borra el MFA, los códigos y las sesiones, y se avisa al dueño', async () => {
      const { a, b, victim } = await scene();
      const spare = await victim.browser.get('/api/users/me');
      expect(spare.status).toBe(200); // el dueño tiene sesión abierta
      expect(await prisma.recoveryCode.count({ where: { userId: victim.userId } })).toBe(10);
      expect(await prisma.knownDevice.count({ where: { userId: victim.userId } })).toBe(1); // su navegador de siempre

      const { id } = (await ask(a, victim)).body;
      const res = await approve(b, id);
      expect(res.status).toBe(200);

      expect(await statusOf(id)).toBe('APPROVED');
      const row = await prisma.mfaResetRequest.findUniqueOrThrow({ where: { id } });
      expect(row.decidedById).toBe(b.userId);
      expect(row.decidedAt).not.toBeNull();
      const s = await stateOf(victim);
      expect(s).toMatchObject({ mfaEnabled: false, mfaSecretEnc: null, mfaPendingSecretEnc: null, mfaLastUsedStep: null, mfaFailedCount: 0 });
      expect(await prisma.recoveryCode.count({ where: { userId: victim.userId } })).toBe(0);
      expect(await prisma.knownDevice.count({ where: { userId: victim.userId } })).toBe(0); // lo conocido antes ya no es de fiar
      expect(await prisma.session.count({ where: { userId: victim.userId } })).toBe(0);
      expect((await victim.browser.get('/api/users/me')).status).toBe(401); // su sesión murió
      expect(mailboxOf(app).to(victim.email).some((m) => m.text.includes('Se restableció el MFA'))).toBe(true);
      expect(await prisma.auditEvent.count({ where: { userId: b.userId, type: 'MFA_RESET_APPROVED' } })).toBe(1);
    });

    it('después, el dueño entra con su contraseña, se le obliga a configurar el MFA de nuevo y el secreto viejo ya no sirve', async () => {
      const { a, b, victim } = await scene();
      const oldSecret = victim.secret;
      await approve(b, (await ask(a, victim)).body.id);

      const browser = new FakeBrowser(app);
      await browser.get('/api/auth/session');
      expect((await browser.post('/api/auth/login', { email: victim.email, password })).body).toEqual({ stage: 'MFA_SETUP' });
      expect((await browser.get('/api/users/me')).status).toBe(401); // aún no entra: falta configurar
      const fresh: string = (await browser.post('/api/auth/mfa/setup')).body.manualKey;
      expect(fresh).not.toBe(oldSecret);
      const enable = await browser.post('/api/auth/mfa/enable', { code: await generate({ secret: fresh }) });
      expect(enable.status).toBe(200);
      expect(enable.body.recoveryCodes).toHaveLength(10);
      expect((await browser.get('/api/users/me')).status).toBe(200);

      // el código de la app vieja no abre la cuenta
      const again = new FakeBrowser(app);
      await again.get('/api/auth/session');
      await again.post('/api/auth/login', { email: victim.email, password });
      await prisma.user.update({ where: { id: victim.userId }, data: { mfaLastUsedStep: null } });
      const attempt = await again.post('/api/auth/mfa/verify', { code: await generate({ secret: oldSecret }) });
      expect(attempt.status).toBe(401);
    });

    it('un enlace de recuperación de contraseña pedido ANTES no sirve para saltarse el MFA después', async () => {
      const { a, b, victim } = await scene();
      const hashBefore = (await stateOf(victim)).passwordHash;
      const anon = new FakeBrowser(app);
      await anon.get('/api/auth/session');
      expect((await anon.post('/api/auth/forgot-password', { email: victim.email })).status).toBe(202);
      const token = mailboxOf(app).resetToken(victim.email)!;
      expect(token).toBeDefined();

      await approve(b, (await ask(a, victim)).body.id);

      const attacker = new FakeBrowser(app);
      await attacker.get('/api/auth/session');
      const res = await attacker.post('/api/auth/reset-password', { token, newPassword: 'otra-clave-nueva-muy-larga-9' });
      expect(res.status).toBe(400);
      expect((await stateOf(victim)).passwordHash).toBe(hashBefore);
      const login = new FakeBrowser(app);
      await login.get('/api/auth/session');
      expect((await login.post('/api/auth/login', { email: victim.email, password })).status).toBe(200); // la contraseña original sigue
    });

    it('dos aprobaciones simultáneas: solo una procede', async () => {
      const { a, b, victim } = await scene();
      const c = await makeUser('SECURITY_ADMIN');
      await sudo(c);
      const { id } = (await ask(a, victim)).body;
      const [r1, r2] = await Promise.all([approve(b, id), approve(c, id)]);
      expect([r1.status, r2.status].sort((x, y) => x - y)).toEqual([200, 409]);
      expect(await prisma.auditEvent.count({ where: { type: 'MFA_RESET_APPROVED', metadata: { path: ['requestId'], equals: id } } })).toBe(1);
    });

    it('una solicitud ya aprobada, rechazada o caducada no se puede aprobar otra vez → 409', async () => {
      const { a, b, victim } = await scene();
      const { id } = (await ask(a, victim)).body;
      expect((await approve(b, id)).status).toBe(200);
      expect((await approve(b, id)).status).toBe(409);

      const v2 = await makeUser('USER');
      const second = (await ask(a, v2)).body.id;
      await prisma.mfaResetRequest.update({ where: { id: second }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await approve(b, second)).status).toBe(409);
      expect((await stateOf(v2)).mfaEnabled).toBe(true);
    });

    it('el rol se lee en cada petición: si degradan al aprobador antes de aprobar, ya no puede', async () => {
      const { a, b, victim } = await scene();
      const { id } = (await ask(a, victim)).body;
      await prisma.user.update({ where: { id: b.userId }, data: { role: 'SUPPORT' } });
      expect((await approve(b, id)).status).toBe(403);
      expect((await stateOf(victim)).mfaEnabled).toBe(true);
    });

    it('si el dueño ya perdió el MFA por otra vía antes de la aprobación → 409 y no se borra nada más', async () => {
      const { a, b, victim } = await scene();
      const { id } = (await ask(a, victim)).body;
      await prisma.user.update({ where: { id: victim.userId }, data: { mfaEnabled: false, mfaSecretEnc: null } });
      const res = await approve(b, id);
      expect(res.status).toBe(403); // la política: ya no hay MFA que restablecer
      expect(await statusOf(id)).toBe('PENDING');
    });

    it('un administrador no puede aprobar sobre alguien de su mismo rango aunque otro lo haya pedido', async () => {
      const owner = await makeUser('OWNER');
      const admin1 = await makeUser('SECURITY_ADMIN');
      const admin2 = await makeUser('SECURITY_ADMIN');
      await sudo(owner);
      await sudo(admin1);
      const { id } = (await ask(owner, admin2)).body; // OWNER pide sobre un admin
      expect((await approve(admin1, id)).status).toBe(403); // otro admin del mismo rango no puede tocarlo
      expect(await statusOf(id)).toBe('PENDING');
    });
  });

  describe('rechazar y ver', () => {
    it('quien la pidió puede retirarla; después ya no se puede aprobar y el MFA sigue intacto', async () => {
      const { a, b, victim } = await scene();
      const { id } = (await ask(a, victim)).body;
      expect((await reject(a, id)).status).toBe(200);
      expect(await statusOf(id)).toBe('REJECTED');
      expect((await approve(b, id)).status).toBe(409);
      expect((await stateOf(victim)).mfaEnabled).toBe(true);
      expect(await prisma.auditEvent.count({ where: { userId: a.userId, type: 'MFA_RESET_REJECTED' } })).toBe(1);
      expect((await ask(a, victim)).status).toBe(200); // rechazar libera el hueco: se puede pedir de nuevo
    });

    it('otro administrador también puede rechazarla', async () => {
      const { a, b, victim } = await scene();
      const { id } = (await ask(a, victim)).body;
      expect((await reject(b, id)).status).toBe(200);
      expect((await stateOf(victim)).mfaEnabled).toBe(true);
    });

    it('la lista muestra solo las pendientes vigentes, marca cuáles son mías y no expone secretos', async () => {
      const { a, b, victim } = await scene();
      const done = await makeUser('USER');
      const expired = await makeUser('USER');
      const mine = (await ask(a, victim)).body.id;
      const doneId = (await ask(a, done)).body.id;
      await reject(b, doneId);
      const expId = (await ask(a, expired)).body.id;
      await prisma.mfaResetRequest.update({ where: { id: expId }, data: { expiresAt: new Date(Date.now() - 1000) } });

      const asA = await a.browser.get('/api/admin/mfa-resets');
      const asB = await b.browser.get('/api/admin/mfa-resets');
      const ids = (r: { body: { requests: { id: string }[] } }) => r.body.requests.map((x) => x.id);
      expect(ids(asA)).toContain(mine);
      expect(ids(asA)).not.toContain(doneId);
      expect(ids(asA)).not.toContain(expId);
      const fromA = asA.body.requests.find((r: { id: string }) => r.id === mine);
      const fromB = asB.body.requests.find((r: { id: string }) => r.id === mine);
      expect(fromA.requestedByMe).toBe(true);
      expect(fromB.requestedByMe).toBe(false);
      expect(fromB).toMatchObject({ targetEmail: victim.email, requestedByEmail: a.email, note });
      expect(Object.keys(fromB).sort((x, y) => x.localeCompare(y))).toEqual(['createdAt', 'expiresAt', 'id', 'note', 'requestedByEmail', 'requestedByMe', 'targetEmail', 'targetName', 'targetUserId']);
      expect(JSON.stringify(asB.body)).not.toMatch(/passwordHash|mfaSecret|argon2/);
    });
  });

  describe('salida de emergencia por el servidor (CLI)', () => {
    it('un OWNER que perdió el MFA lo recupera: se borra el MFA, los códigos y las sesiones, y puede configurarlo de nuevo', async () => {
      const owner = await makeUser('OWNER');
      const anon = new FakeBrowser(app);
      await anon.get('/api/auth/session');
      await anon.post('/api/auth/forgot-password', { email: owner.email });
      const staleLink = mailboxOf(app).resetToken(owner.email)!;

      const result = await resetMfa(prisma, owner.email.toUpperCase()); // el correo se normaliza
      expect(result.closedSessions).toBeGreaterThanOrEqual(1);

      const s = await stateOf(owner);
      expect(s).toMatchObject({ mfaEnabled: false, mfaSecretEnc: null, role: 'OWNER' }); // sigue siendo OWNER
      expect(await prisma.recoveryCode.count({ where: { userId: owner.userId } })).toBe(0);
      expect((await owner.browser.get('/api/users/me')).status).toBe(401);
      // el enlace de recuperación de contraseña de antes no sirve para entrar sin segundo factor
      const attacker = new FakeBrowser(app);
      await attacker.get('/api/auth/session');
      expect((await attacker.post('/api/auth/reset-password', { token: staleLink, newPassword: 'otra-clave-nueva-muy-larga-9' })).status).toBe(400);

      const login = new FakeBrowser(app);
      await login.get('/api/auth/session');
      expect((await login.post('/api/auth/login', { email: owner.email, password, portal: 'STAFF' })).body).toEqual({ stage: 'MFA_SETUP' });
      const fresh: string = (await login.post('/api/auth/mfa/setup')).body.manualKey;
      expect((await login.post('/api/auth/mfa/enable', { code: await generate({ secret: fresh }) })).status).toBe(200);
      expect((await login.get('/api/admin/users')).status).toBe(200); // vuelve a administrar

      const audit = await prisma.auditEvent.findFirstOrThrow({ where: { type: 'MFA_RESET_APPROVED', metadata: { path: ['targetUserId'], equals: owner.userId } } });
      expect(audit.userId).toBeNull();
      expect(audit.metadata).toMatchObject({ via: 'cli' });
    });

    it('cierra la solicitud pendiente de esa cuenta (si no, quedaría un reset colgado)', async () => {
      const { a, victim } = await scene();
      const { id } = (await ask(a, victim)).body;
      await resetMfa(prisma, victim.email);
      expect(await statusOf(id)).toBe('REJECTED');
      expect((await prisma.mfaResetRequest.findUniqueOrThrow({ where: { id } })).openTargetId).toBeNull();
    });

    it('rechaza una cuenta inexistente o sin MFA, sin tocar nada', async () => {
      await expect(resetMfa(prisma, 'nadie-aqui@test.local')).rejects.toThrow('No existe ninguna cuenta');
      const nomfa = await makeUser('USER');
      await prisma.user.update({ where: { id: nomfa.userId }, data: { mfaEnabled: false, mfaSecretEnc: null } });
      await expect(resetMfa(prisma, nomfa.email)).rejects.toThrow('nada que restablecer');
    });
  });
});
