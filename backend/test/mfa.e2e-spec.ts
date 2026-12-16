import type { NestExpressApplication } from '@nestjs/platform-express';
import { generate } from 'otplib';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SESSION_COOKIE } from '../src/sessions/session-cookie.js';
import { FakeBrowser, createTestApp, signUpVerified, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('MFA con TOTP (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('mfa');
  const uniqueEmail = emails.next;
  const email = uniqueEmail();
  const password = 'clave-de-prueba-segura-123';

  // Estado compartido entre los pasos del flujo (los tests corren en orden).
  let manualKey = '';
  let firstCode = '';
  let recoveryCodes: string[] = [];

  // Lo que haría la app autenticadora del celular: código actual, o el de dentro de 30 s.
  const codeNow = () => generate({ secret: manualKey });
  const codeNextStep = () => generate({ secret: manualKey, epoch: Math.floor(Date.now() / 1000) + 30 });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  async function loggedInWithPassword() {
    const browser = new FakeBrowser(app);
    await browser.get('/api/auth/session');
    const res = await browser.post('/api/auth/login', { email, password });
    expect(res.body).toEqual({ stage: 'MFA_PENDING' });
    return browser;
  }

  describe('configuración (después del registro)', () => {
    let browser: FakeBrowser;

    beforeAll(async () => {
      browser = new FakeBrowser(app);
      await signUpVerified(app, browser, { name: 'Ana MFA', email, password });
    });

    it('genera el QR y la clave manual', async () => {
      const res = await browser.post('/api/auth/mfa/setup');
      expect(res.status).toBe(200);
      expect(res.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);
      expect(res.body.manualKey).toMatch(/^[A-Z2-7]{32}$/);
      expect(res.headers['cache-control']).toBe('no-store');
      manualKey = res.body.manualKey;
    });

    it('guarda el secreto CIFRADO en la base de datos, nunca en claro', async () => {
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.mfaSecretEnc).toMatch(/^v1\./);
      expect(user.mfaSecretEnc).not.toContain(manualKey);
      expect(user.mfaEnabled).toBe(false); // aún no confirmado
    });

    it('rechaza un código incorrecto', async () => {
      const res = await browser.post('/api/auth/mfa/enable', { code: '123456' });
      expect(res.status).toBe(401);
      expect((await browser.get('/api/users/me')).body.mfaEnabled).toBe(false);
    });

    it('con el código correcto: activa el MFA, entrega 10 códigos de recuperación y da acceso', async () => {
      firstCode = await codeNow();
      const tokenBefore = browser.cookies.get(SESSION_COOKIE);

      const res = await browser.post('/api/auth/mfa/enable', { code: firstCode });
      expect(res.status).toBe(200);
      expect(res.body.stage).toBe('AUTHENTICATED');
      expect(res.body.recoveryCodes).toHaveLength(10);
      recoveryCodes = res.body.recoveryCodes;

      expect(browser.cookies.get(SESSION_COOKIE)).not.toBe(tokenBefore); // token rotado

      const me = await browser.get('/api/users/me');
      expect(me.status).toBe(200);
      // Solo estos campos, y un usuario recién registrado es USER (nunca un rol de administración).
      expect(me.body).toEqual({
        name: 'Ana MFA',
        email,
        role: 'USER',
        mfaEnabled: true,
        profile: { kind: 'PERSONAL', portal: 'MEMBER', signupIntent: 'PERSONAL', pendingInvitations: 0, org: null },
      });
    });

    it('los códigos de recuperación se guardan solo como hash', async () => {
      const stored = await prisma.recoveryCode.findMany({ where: { user: { email } } });
      expect(stored).toHaveLength(10);
      const allHashes = stored.map((c) => c.codeHash).join(' ');
      for (const code of recoveryCodes) expect(allHashes).not.toContain(code);
    });

    it('una sesión completa ya no puede volver a configurar el MFA', async () => {
      // Sin confirmar identidad: 403. (Con ella, "ya está activado": 409.)
      const res = await browser.post('/api/auth/mfa/setup');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('REAUTH_REQUIRED');
    });
  });

  describe('login con segundo factor', () => {
    it('la contraseña sola deja la sesión en MFA_PENDING, sin acceso', async () => {
      const browser = await loggedInWithPassword();
      expect((await browser.get('/api/users/me')).status).toBe(401);
    });

    it('ANTI-REPLAY: el mismo código no sirve dos veces', async () => {
      const browser = await loggedInWithPassword();
      const res = await browser.post('/api/auth/mfa/verify', { code: firstCode });
      expect(res.status).toBe(401);
    });

    it('un código nuevo de la app completa el login', async () => {
      const browser = await loggedInWithPassword();
      const res = await browser.post('/api/auth/mfa/verify', { code: await codeNextStep() });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ stage: 'AUTHENTICATED' });
      expect((await browser.get('/api/users/me')).status).toBe(200);
    });

    it('un código de recuperación sirve UNA vez (y acepta minúsculas sin guiones)', async () => {
      const first = await loggedInWithPassword();
      const typedByHand = recoveryCodes[0].toLowerCase().replace(/-/g, '');
      const ok = await first.post('/api/auth/mfa/recovery', { code: typedByHand });
      expect(ok.status).toBe(200);
      expect(ok.body).toEqual({ stage: 'AUTHENTICATED', remainingRecoveryCodes: 9 });

      const second = await loggedInWithPassword();
      const reused = await second.post('/api/auth/mfa/recovery', { code: recoveryCodes[0] });
      expect(reused.status).toBe(401);
    });

    it('FUERZA BRUTA: tras 5 códigos incorrectos la sesión se destruye', async () => {
      const browser = await loggedInWithPassword();
      for (let i = 1; i <= 4; i++) {
        const res = await browser.post('/api/auth/mfa/verify', { code: '000000' });
        expect(res.body.message).toBe('Código inválido');
      }
      const fifth = await browser.post('/api/auth/mfa/verify', { code: '000000' });
      expect(fifth.body.message).toBe('Demasiados intentos. Inicia sesión de nuevo.');

      // Ni siquiera un código correcto sirve ya: hay que empezar desde la contraseña.
      const after = await browser.post('/api/auth/mfa/verify', { code: await codeNextStep() });
      expect(after.status).toBe(401);
      expect((await browser.get('/api/auth/session')).body).toEqual({ stage: null, portal: null });
    });

    it('valida el formato: el código TOTP debe tener 6 dígitos', async () => {
      const browser = await loggedInWithPassword();
      const res = await browser.post('/api/auth/mfa/verify', { code: 'abc' });
      expect(res.status).toBe(400);
    });
  });
});
