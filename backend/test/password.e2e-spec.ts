import type { NestExpressApplication } from '@nestjs/platform-express';
import { generate } from 'otplib';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { FakeBrowser, createTestApp, mailboxOf, signUpVerified, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Cambio de contraseña (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('password');
  const password = 'clave-de-prueba-segura-123';
  const newPassword = 'otra-clave-igual-de-segura-456';
  const userIds: string[] = [];

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.auditEvent.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  /** Se "olvida" el último paso TOTP usado: equivale a esperar 30 s al siguiente código. */
  async function freshCode(email: string, secret: string) {
    await prisma.user.update({ where: { email }, data: { mfaLastUsedStep: null } });
    return generate({ secret });
  }

  async function signUp() {
    const email = emails.next();
    const browser = new FakeBrowser(app);
    await signUpVerified(app, browser, { name: 'Usuario', email, password });
    const secret: string = (await browser.post('/api/auth/mfa/setup')).body.manualKey;
    await browser.post('/api/auth/mfa/enable', { code: await generate({ secret }) });
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    userIds.push(user.id);
    return { email, secret, browser, userId: user.id };
  }

  type User = Awaited<ReturnType<typeof signUp>>;

  async function loginDevice(user: User, pass = password) {
    const b = new FakeBrowser(app);
    await b.get('/api/auth/session');
    await b.post('/api/auth/login', { email: user.email, password: pass });
    const res = await b.post('/api/auth/mfa/verify', { code: await freshCode(user.email, user.secret) });
    expect(res.status).toBe(200);
    return b;
  }

  async function enterSudo(user: User, browser = user.browser) {
    const res = await browser.post('/api/account/reauth', { password, code: await freshCode(user.email, user.secret) });
    expect(res.status).toBe(200);
  }

  const hashOf = async (userId: string) => (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).passwordHash;
  const change = (b: FakeBrowser, currentPassword: string, next: string) =>
    b.post('/api/account/password', { currentPassword, newPassword: next });

  describe('quién puede pedirlo', () => {
    it('sin modo sudo → 403 REAUTH_REQUIRED y la contraseña no cambia', async () => {
      const user = await signUp();
      const before = await hashOf(user.userId);
      const res = await change(user.browser, password, newPassword);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('REAUTH_REQUIRED');
      expect(await hashOf(user.userId)).toBe(before);
    });

    it('con la sesión a medias (solo contraseña) → 401', async () => {
      const user = await signUp();
      const halfway = new FakeBrowser(app);
      await halfway.get('/api/auth/session');
      await halfway.post('/api/auth/login', { email: user.email, password });
      expect((await change(halfway, password, newPassword)).status).toBe(401);
    });

    it('sin el header CSRF → 403', async () => {
      const user = await signUp();
      await enterSudo(user);
      const res = await user.browser.post('/api/account/password', { currentPassword: password, newPassword }, { csrf: false });
      expect(res.status).toBe(403);
    });

    it('con el modo sudo vencido → 403', async () => {
      const user = await signUp();
      await enterSudo(user);
      await prisma.session.updateMany({ where: { userId: user.userId }, data: { sudoUntil: new Date(Date.now() - 1000) } });
      expect((await change(user.browser, password, newPassword)).status).toBe(403);
    });

    it('respeta el bloqueo de la cuenta por fallos de código', async () => {
      const user = await signUp();
      await enterSudo(user);
      await prisma.user.update({ where: { id: user.userId }, data: { mfaFailedCount: 10, mfaLastFailureAt: new Date() } });
      expect((await change(user.browser, password, newPassword)).status).toBe(429);
    });
  });

  describe('validación', () => {
    it('contraseña actual incorrecta → 401, sin cambios, y queda en la auditoría', async () => {
      const user = await signUp();
      await enterSudo(user);
      const before = await hashOf(user.userId);

      const res = await change(user.browser, 'no-es-mi-contraseña', newPassword);
      expect(res.status).toBe(401);
      expect(await hashOf(user.userId)).toBe(before);
      const failure = await prisma.auditEvent.findFirst({ where: { userId: user.userId, type: 'MFA_FAILURE' } });
      expect(failure?.metadata).toMatchObject({ method: 'password' });
    });

    it('5 contraseñas actuales incorrectas cierran la sesión (no se puede adivinar la actual)', async () => {
      const user = await signUp();
      await enterSudo(user);
      for (let i = 0; i < 4; i++) expect((await change(user.browser, 'incorrecta-incorrecta', newPassword)).status).toBe(401);
      const fifth = await change(user.browser, 'incorrecta-incorrecta', newPassword);
      expect(fifth.body.message).toMatch(/Demasiados intentos/);
      expect((await user.browser.get('/api/users/me')).status).toBe(401);
    });

    it('la contraseña nueva igual a la actual → 400', async () => {
      const user = await signUp();
      await enterSudo(user);
      const res = await change(user.browser, password, password);
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/distinta/);
    });

    it('contraseña nueva corta, ausente o con campos extra → 400', async () => {
      const user = await signUp();
      await enterSudo(user);
      expect((await change(user.browser, password, 'corta')).status).toBe(400);
      expect((await user.browser.post('/api/account/password', { currentPassword: password })).status).toBe(400);
      const extra = await user.browser.post('/api/account/password', { currentPassword: password, newPassword, email: 'otro@test.local' });
      expect(extra.status).toBe(400);
    });
  });

  describe('cambio correcto', () => {
    let user: User;
    let otherDevice: FakeBrowser;
    let halfwayLogin: FakeBrowser;
    let res: Awaited<ReturnType<typeof change>>;
    let hashBefore: string;

    beforeAll(async () => {
      user = await signUp();
      otherDevice = await loginDevice(user); // un segundo dispositivo, con sesión completa
      halfwayLogin = new FakeBrowser(app); // y alguien a mitad del login con la contraseña vieja
      await halfwayLogin.get('/api/auth/session');
      await halfwayLogin.post('/api/auth/login', { email: user.email, password });

      await enterSudo(user);
      hashBefore = await hashOf(user.userId);
      res = await change(user.browser, password, newPassword);
    });

    it('responde 200 con cuántas sesiones se cerraron', () => {
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ closedSessions: 2 });
    });

    it('guarda un hash argon2id nuevo, nunca la contraseña', async () => {
      const hash = await hashOf(user.userId);
      expect(hash).not.toBe(hashBefore);
      expect(hash).toMatch(/^\$argon2id\$/);
      expect(hash).not.toContain(newPassword);
    });

    it('la contraseña vieja ya no sirve y la nueva sí', async () => {
      const old = new FakeBrowser(app);
      await old.get('/api/auth/session');
      expect((await old.post('/api/auth/login', { email: user.email, password })).status).toBe(401);

      const fresh = new FakeBrowser(app);
      await fresh.get('/api/auth/session');
      const ok = await fresh.post('/api/auth/login', { email: user.email, password: newPassword });
      expect(ok.status).toBe(200);
      expect(ok.body).toEqual({ stage: 'MFA_PENDING' }); // el MFA sigue siendo obligatorio
    });

    it('cierra los demás dispositivos y también el login a medias hecho con la contraseña vieja', async () => {
      expect((await otherDevice.get('/api/users/me')).status).toBe(401);
      const stolen = await halfwayLogin.post('/api/auth/mfa/verify', { code: await freshCode(user.email, user.secret) });
      expect(stolen.status).toBe(401);
    });

    it('la sesión que hizo el cambio sigue abierta, pero sin modo sudo', async () => {
      expect((await user.browser.get('/api/users/me')).status).toBe(200);
      expect((await user.browser.get('/api/account/security')).body.sudoUntil).toBeNull();
      const again = await change(user.browser, newPassword, 'una-tercera-clave-segura-789');
      expect(again.status).toBe(403);
    });

    it('avisa al dueño por correo (con IP y fecha), sin contraseñas ni enlaces', () => {
      const notices = mailboxOf(app).to(user.email).filter((m) => m.subject === 'Cambio de seguridad en tu cuenta' && !m.text.includes('Se activó la verificación'));
      expect(notices).toHaveLength(1);
      expect(notices[0].text).toContain('Se cambió la contraseña de tu cuenta');
      expect(notices[0].text).toContain(user.browser.ip);
      expect(notices[0].text).not.toContain(password);
      expect(notices[0].text).not.toContain(newPassword);
      expect(notices[0].text).not.toMatch(/https?:\/\//);
    });

    it('queda en la auditoría, sin ninguna de las dos contraseñas', async () => {
      const events = await prisma.auditEvent.findMany({ where: { userId: user.userId, type: 'PASSWORD_CHANGED' } });
      expect(events).toHaveLength(1);
      expect(events[0].metadata).toEqual({ closedSessions: 2 });
      const dump = JSON.stringify(await prisma.auditEvent.findMany({ where: { userId: user.userId } }));
      expect(dump).not.toContain(password);
      expect(dump).not.toContain(newPassword);
    });
  });

  it('dos cambios simultáneos no se pisan: solo uno gana', async () => {
    const user = await signUp();
    await enterSudo(user);
    const results = await Promise.all([
      change(user.browser, password, 'primera-clave-nueva-segura-1'),
      change(user.browser, password, 'segunda-clave-nueva-segura-2'),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status !== 200)[0].status).toBeGreaterThanOrEqual(400);
  });
});
