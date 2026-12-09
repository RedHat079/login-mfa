import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { generate } from 'otplib';
import { EmailTokenService } from '../src/auth/email-token.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SESSION_COOKIE } from '../src/sessions/session-cookie.js';
import { FakeBrowser, createTestApp, mailboxOf, signUpVerified, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Recuperación de contraseña (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('reset');
  const password = 'clave-de-prueba-segura-123';
  const newPassword = 'una-clave-nueva-muy-segura-456';
  const touched: string[] = [];
  const mailbox = () => mailboxOf(app);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({ where: emails.cleanupFilter, select: { id: true } });
    await prisma.auditEvent.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
    await prisma.loginAttempt.deleteMany({ where: { emailHash: { in: touched.map((e) => createHash('sha256').update(e).digest('hex')) } } });
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  const visitor = async () => {
    const b = new FakeBrowser(app); // cada visitante, una IP distinta
    await b.get('/api/auth/session');
    return b;
  };
  const forgot = async (email: string) => (await visitor()).post('/api/auth/forgot-password', { email });
  const reset = async (token: string | undefined, pass: string | undefined, code?: string) =>
    (await visitor()).post('/api/auth/reset-password', { token, newPassword: pass, code });
  const login = async (email: string, pass: string) => (await visitor()).post('/api/auth/login', { email, password: pass });
  const userOf = (email: string) => prisma.user.findUniqueOrThrow({ where: { email } });

  /** El código válido de ahora; se "olvida" el último paso usado (equivale a esperar 30 s). */
  async function freshCode(email: string, secret: string) {
    await prisma.user.update({ where: { email }, data: { mfaLastUsedStep: null } });
    return generate({ secret });
  }

  /** Usuario verificado. Con `mfa` (por defecto) también tiene la app autenticadora activada. */
  async function createUser({ mfa = true } = {}) {
    const email = emails.next();
    touched.push(email);
    const browser = new FakeBrowser(app);
    await signUpVerified(app, browser, { name: 'Ana Recupera', email, password });
    if (!mfa) return { email, browser, secret: '', recoveryCodes: [] as string[] };
    const secret: string = (await browser.post('/api/auth/mfa/setup')).body.manualKey;
    const enable = await browser.post('/api/auth/mfa/enable', { code: await generate({ secret }) });
    expect(enable.status).toBe(200);
    return { email, browser, secret, recoveryCodes: enable.body.recoveryCodes as string[] };
  }
  type User = Awaited<ReturnType<typeof createUser>>;

  /** Pide el enlace y devuelve su token, como lo leería el dueño desde su bandeja. */
  async function requestLink(email: string) {
    expect((await forgot(email)).status).toBe(202);
    const token = mailbox().resetToken(email);
    expect(token).toBeDefined();
    return token!;
  }

  /** Un dispositivo del usuario con sesión completa. */
  async function loginDevice(user: User) {
    const b = new FakeBrowser(app);
    await b.get('/api/auth/session');
    await b.post('/api/auth/login', { email: user.email, password });
    expect((await b.post('/api/auth/mfa/verify', { code: await freshCode(user.email, user.secret) })).status).toBe(200);
    return b;
  }

  describe('"olvidé mi contraseña" no revela qué correos tienen cuenta', () => {
    it('misma respuesta para cuenta verificada, inexistente y sin verificar; solo la verificada recibe correo', async () => {
      const verified = await createUser();
      const unverified = emails.next();
      await (await visitor()).post('/api/auth/register', { name: 'X', email: unverified, password });
      const ghost = emails.next();
      const sentBefore = mailbox().sent.length;

      const [a, b, c] = [await forgot(verified.email), await forgot(ghost), await forgot(unverified)];
      expect([a.status, b.status, c.status]).toEqual([202, 202, 202]);
      expect(b.body).toEqual(a.body);
      expect(c.body).toEqual(a.body);

      const sent = mailbox().sent.slice(sentBefore).filter((m) => m.subject === 'Restablece tu contraseña');
      expect(sent.map((m) => m.to)).toEqual([verified.email]);
    });

    it('tarda lo mismo exista o no la cuenta (mínimo fijo), para que el tiempo no delate nada', async () => {
      const real = await createUser();
      const time = async (email: string) => {
        const start = performance.now();
        await forgot(email);
        return performance.now() - start;
      };
      const [existing, ghost] = [await time(real.email), await time(emails.next())];
      expect(existing).toBeGreaterThanOrEqual(290);
      expect(ghost).toBeGreaterThanOrEqual(290);
    });

    it('máximo 3 correos por hora a una cuenta, y la respuesta no cambia', async () => {
      const user = await createUser();
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) statuses.push((await forgot(user.email)).status);
      expect(statuses).toEqual([202, 202, 202, 202, 202]);
      expect(mailbox().to(user.email).filter((m) => m.subject === 'Restablece tu contraseña')).toHaveLength(3);
    });

    it('un enlace nuevo anula el anterior', async () => {
      const user = await createUser({ mfa: false });
      const first = await requestLink(user.email);
      const second = await requestLink(user.email);
      expect(second).not.toBe(first);
      expect((await reset(first, newPassword)).status).toBe(400);
      expect((await reset(second, newPassword)).status).toBe(200);
    });

    it('el token vive 30 minutos, va en el fragmento y en la BD solo queda su hash', async () => {
      const user = await createUser();
      const token = await requestLink(user.email);
      const mail = mailbox().to(user.email).find((m) => m.subject === 'Restablece tu contraseña')!;
      expect(mail.text).toMatch(/\/reset-password#token=[\w-]{43}/);
      expect(mail.text).not.toMatch(/\?token=/);
      expect(mail.text).not.toContain(password);

      const row = await prisma.emailToken.findFirstOrThrow({ where: { userId: (await userOf(user.email)).id, purpose: 'RESET_PASSWORD' } });
      expect(row.tokenHash).not.toBe(token);
      const minutes = (row.expiresAt.getTime() - Date.now()) / 60_000;
      expect(minutes).toBeGreaterThan(28);
      expect(minutes).toBeLessThanOrEqual(30);
    });
  });

  describe('restablecer con el enlace', () => {
    let user: User;
    let device: FakeBrowser;
    let halfway: FakeBrowser;
    let res: Awaited<ReturnType<typeof reset>>;
    let token: string;
    let hashBefore: string;

    beforeAll(async () => {
      user = await createUser();
      device = await loginDevice(user); // un dispositivo con sesión completa
      halfway = new FakeBrowser(app); // y alguien a mitad del login con la contraseña vieja
      await halfway.get('/api/auth/session');
      await halfway.post('/api/auth/login', { email: user.email, password });

      token = await requestLink(user.email);
      hashBefore = (await userOf(user.email)).passwordHash;
      res = await reset(token, newPassword, await freshCode(user.email, user.secret));
    });

    it('responde 200 y NO inicia sesión', () => {
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ reset: true, mfaSetupPending: false });
      expect(((res.headers['set-cookie'] as unknown as string[]) ?? []).some((c) => c.startsWith(SESSION_COOKIE))).toBe(false);
    });

    it('guarda un hash argon2id nuevo, nunca la contraseña', async () => {
      const { passwordHash } = await userOf(user.email);
      expect(passwordHash).not.toBe(hashBefore);
      expect(passwordHash).toMatch(/^\$argon2id\$/);
      expect(passwordHash).not.toContain(newPassword);
    });

    it('la contraseña vieja ya no sirve y la nueva sí, pero el MFA sigue siendo obligatorio', async () => {
      expect((await login(user.email, password)).status).toBe(401);
      const ok = await login(user.email, newPassword);
      expect(ok.status).toBe(200);
      expect(ok.body).toEqual({ stage: 'MFA_PENDING' });
    });

    it('cierra TODAS las sesiones, también el login a medias hecho con la contraseña vieja', async () => {
      expect((await device.get('/api/users/me')).status).toBe(401);
      const stolen = await halfway.post('/api/auth/mfa/verify', { code: await freshCode(user.email, user.secret) });
      expect(stolen.status).toBe(401);
    });

    it('el enlace es de un solo uso', async () => {
      const again = await reset(token, 'otra-clave-distinta-segura-789', await freshCode(user.email, user.secret));
      expect(again.status).toBe(400);
      expect((await login(user.email, 'otra-clave-distinta-segura-789')).status).toBe(401);
    });

    it('avisa al dueño por correo y queda en la auditoría, sin contraseñas, enlaces ni códigos', async () => {
      const notice = mailbox().to(user.email).filter((m) => m.subject === 'Cambio de seguridad en tu cuenta');
      expect(notice.some((m) => m.text.includes('Se restableció la contraseña'))).toBe(true);

      const events = await prisma.auditEvent.findMany({ where: { userId: (await userOf(user.email)).id } });
      const types = events.map((e) => e.type);
      expect(types).toEqual(expect.arrayContaining(['PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET']));
      expect(events.find((e) => e.type === 'PASSWORD_RESET')?.metadata).toEqual({ secondFactor: true });
      const dump = JSON.stringify(events) + JSON.stringify(notice);
      for (const secret of [password, newPassword, token]) expect(dump).not.toContain(secret);
    });
  });

  describe('el segundo factor es obligatorio', () => {
    it('con MFA activo, sin código → 400 y el enlace sigue valiendo', async () => {
      const user = await createUser();
      const token = await requestLink(user.email);
      const before = (await userOf(user.email)).passwordHash;

      const res = await reset(token, newPassword);
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/código/);
      expect((await userOf(user.email)).passwordHash).toBe(before);

      expect((await reset(token, newPassword, await freshCode(user.email, user.secret))).status).toBe(200);
    });

    it('con un código de recuperación también se puede, y ese código se gasta', async () => {
      const user = await createUser();
      const token = await requestLink(user.email);
      const res = await reset(token, newPassword, user.recoveryCodes[0]);
      expect(res.status).toBe(200);
      const left = await prisma.recoveryCode.count({ where: { userId: (await userOf(user.email)).id, usedAt: null } });
      expect(left).toBe(9);
      expect((await login(user.email, newPassword)).status).toBe(200);
    });

    it('un código incorrecto → 401 sin cambios; 5 incorrectos anulan el enlace, incluso para el código correcto', async () => {
      const user = await createUser();
      const token = await requestLink(user.email);
      const before = (await userOf(user.email)).passwordHash;

      for (let i = 0; i < 4; i++) expect((await reset(token, newPassword, '000000')).status).toBe(401);
      const fifth = await reset(token, newPassword, '000000');
      expect(fifth.status).toBe(401);
      expect(fifth.body.message).toMatch(/Demasiados intentos/);

      // El enlace murió: ni siquiera el código correcto lo resucita.
      const late = await reset(token, newPassword, await freshCode(user.email, user.secret));
      expect(late.status).toBe(400);
      expect((await userOf(user.email)).passwordHash).toBe(before);
    });

    it('un código TOTP ya usado (repetición) se rechaza', async () => {
      const user = await createUser();
      await loginDevice(user); // el login gasta el código de este paso de 30 s
      const token = await requestLink(user.email);
      const replay = await reset(token, newPassword, await generate({ secret: user.secret })); // el mismo paso
      expect(replay.status).toBe(401);
    });

    it('con la cuenta bloqueada por fallos de MFA → 429, incluso con el código correcto, y el enlace sigue intacto', async () => {
      const user = await createUser();
      const token = await requestLink(user.email);
      await prisma.user.update({ where: { email: user.email }, data: { mfaFailedCount: 10, mfaLastFailureAt: new Date() } });

      expect((await reset(token, newPassword, await freshCode(user.email, user.secret))).status).toBe(429);
      expect((await prisma.emailToken.findUniqueOrThrow({ where: { tokenHash: createHash('sha256').update(token).digest('hex') } })).usedAt).toBeNull();
    });

    it('los fallos de código del enlace también suman al bloqueo de la cuenta (no se esquiva pidiendo enlaces nuevos)', async () => {
      const user = await createUser();
      for (let i = 0; i < 2; i++) {
        const token = await requestLink(user.email);
        for (let j = 0; j < 5; j++) await reset(token, newPassword, '000000');
      }
      const row = await userOf(user.email);
      expect(row.mfaFailedCount).toBe(10);
      expect(await reset(await requestLinkOrNull(user.email), newPassword, await freshCode(user.email, user.secret))).toHaveProperty('status', 429);
    });

    it('una cuenta que nunca activó el MFA restablece sin código', async () => {
      const user = await createUser({ mfa: false });
      const token = await requestLink(user.email);
      const res = await reset(token, newPassword);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ reset: true, mfaSetupPending: true }); // la pantalla avisa que el MFA es obligatorio
      expect((await login(user.email, newPassword)).body).toEqual({ stage: 'MFA_SETUP' });
    });
  });

  describe('qué desbloquea y qué no', () => {
    it('restablecer levanta el bloqueo de login por fallos (el dueño acaba de demostrar quién es)', async () => {
      const user = await createUser();
      for (let i = 0; i < 5; i++) await login(user.email, `incorrecta-${i}-xxxxxxxx`);
      expect((await login(user.email, password)).status).toBe(429); // bloqueada

      const token = await requestLink(user.email);
      expect((await reset(token, newPassword, await freshCode(user.email, user.secret))).status).toBe(200);
      expect((await login(user.email, newPassword)).status).toBe(200);
    });
  });

  describe('el enlace y sus validaciones', () => {
    it('un enlace de verificación de correo no sirve para restablecer (aunque la cuenta esté verificada), ni al revés', async () => {
      // Cuenta YA verificada con un token de verificación válido: si solo se mirara el estado de la
      // cuenta, este token serviría. Lo que lo frena es el tipo del enlace.
      const user = await createUser({ mfa: false });
      const verifyToken = await app.get(EmailTokenService).issue((await userOf(user.email)).id, 'VERIFY_EMAIL');
      const before = (await userOf(user.email)).passwordHash;
      expect((await reset(verifyToken!, newPassword)).status).toBe(400);
      expect((await userOf(user.email)).passwordHash).toBe(before);

      const resetToken = await requestLink(user.email);
      expect((await (await visitor()).post('/api/auth/verify-email', { token: resetToken })).status).toBe(400);
      expect((await reset(resetToken, newPassword)).status).toBe(200); // y el enlace de recuperación seguía intacto
    });

    it('un enlace inventado, vencido o usado da el MISMO mensaje', async () => {
      const user = await createUser({ mfa: false });
      const token = await requestLink(user.email);
      await reset(token, newPassword); // ahora está usado
      const fresh = await requestLink(user.email);
      await prisma.emailToken.updateMany({ where: { userId: (await userOf(user.email)).id, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });

      const messages = (await Promise.all([reset('x'.repeat(43), newPassword), reset(token, newPassword), reset(fresh, newPassword)])).map((r) => r.body.message);
      expect(new Set(messages).size).toBe(1);
    });

    it('contraseña nueva corta o ausente, token corto o campos extra → 400', async () => {
      const user = await createUser({ mfa: false });
      const token = await requestLink(user.email);
      expect((await reset(token, 'corta')).status).toBe(400);
      expect((await reset(token, undefined)).status).toBe(400);
      expect((await reset('abc', newPassword)).status).toBe(400);
      const extra = await (await visitor()).post('/api/auth/reset-password', { token, newPassword, email: 'otro@test.local' });
      expect(extra.status).toBe(400);
      expect((await reset(token, newPassword)).status).toBe(200); // y el enlace seguía intacto
    });

    it('dos restablecimientos simultáneos con el mismo enlace: solo uno gana', async () => {
      const user = await createUser({ mfa: false });
      const token = await requestLink(user.email);
      const results = await Promise.all([reset(token, 'primera-clave-nueva-segura-1'), reset(token, 'segunda-clave-nueva-segura-2')]);
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    });
  });

  /** Último enlace emitido (si el tope por hora impide uno nuevo, reutiliza el último que existe). */
  async function requestLinkOrNull(email: string) {
    await forgot(email);
    return mailbox().resetToken(email);
  }
});
