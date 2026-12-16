import type { NestExpressApplication } from '@nestjs/platform-express';
import { generate } from 'otplib';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { FakeBrowser, createTestApp, mailboxOf, signUpVerified, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Ajustes → Seguridad (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('account');
  const password = 'clave-de-prueba-segura-123';

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  /**
   * Cada código TOTP se consume una vez y la app solo acepta ±30 s.
   * En los tests se piden muchos códigos seguidos, así que se "olvida" el último paso usado:
   * equivale a esperar 30 segundos hasta el siguiente código.
   */
  async function freshCode(email: string, secret: string) {
    await prisma.user.update({ where: { email }, data: { mfaLastUsedStep: null } });
    return generate({ secret });
  }

  /** Usuario completo: registro + MFA activado. Devuelve su navegador ya dentro. */
  async function signUp() {
    const email = emails.next();
    const browser = new FakeBrowser(app);
    await signUpVerified(app, browser, { name: 'Usuario', email, password });
    const secret: string = (await browser.post('/api/auth/mfa/setup')).body.manualKey;
    const enable = await browser.post('/api/auth/mfa/enable', { code: await generate({ secret }) });
    return { email, secret, browser, recoveryCodes: enable.body.recoveryCodes as string[] };
  }

  /** Otro dispositivo del mismo usuario que inicia sesión completa. */
  async function loginFromAnotherDevice(email: string, secret: string) {
    const browser = new FakeBrowser(app);
    await browser.get('/api/auth/session');
    await browser.post('/api/auth/login', { email, password });
    const res = await browser.post('/api/auth/mfa/verify', { code: await freshCode(email, secret) });
    expect(res.status).toBe(200);
    return browser;
  }

  async function enterSudo(user: { email: string; secret: string; browser: FakeBrowser }) {
    const res = await user.browser.post('/api/account/reauth', {
      password,
      code: await freshCode(user.email, user.secret),
    });
    expect(res.status).toBe(200);
  }

  it('la pantalla de seguridad muestra sesiones y códigos, sin datos internos', async () => {
    const user = await signUp();
    const res = await user.browser.get('/api/account/security');
    expect(res.status).toBe(200);
    expect(res.body.remainingRecoveryCodes).toBe(10);
    expect(res.body.sudoUntil).toBeNull();
    expect(res.body.sessions).toHaveLength(1);
    expect(res.body.sessions[0].current).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/tokenHash|passwordHash|mfaSecret/);
  });

  it('una sesión a medias (solo contraseña) no puede entrar a los ajustes', async () => {
    const user = await signUp();
    const halfway = new FakeBrowser(app);
    await halfway.get('/api/auth/session');
    await halfway.post('/api/auth/login', { email: user.email, password });
    expect((await halfway.get('/api/account/security')).status).toBe(401);
  });

  describe('modo sudo', () => {
    it('sin confirmar identidad, las acciones sensibles responden 403 REAUTH_REQUIRED', async () => {
      const user = await signUp();
      const res = await user.browser.post('/api/account/recovery-codes');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('REAUTH_REQUIRED');
    });

    it('mismo mensaje si falla la contraseña o el código', async () => {
      const user = await signUp();
      const badPassword = await user.browser.post('/api/account/reauth', {
        password: 'incorrecta-123456',
        code: await freshCode(user.email, user.secret),
      });
      const badCode = await user.browser.post('/api/account/reauth', { password, code: '000000' });
      expect(badPassword.status).toBe(401);
      expect(badCode.status).toBe(401);
      expect(badPassword.body.message).toBe(badCode.body.message);
    });

    it('tras 5 confirmaciones fallidas se cierra la sesión', async () => {
      const user = await signUp();
      for (let i = 0; i < 5; i++) await user.browser.post('/api/account/reauth', { password, code: '000000' });
      expect((await user.browser.get('/api/account/security')).status).toBe(401);
    });

    it('confirmar identidad abre una ventana de 5 minutos', async () => {
      const user = await signUp();
      const before = Date.now();
      const res = await user.browser.post('/api/account/reauth', {
        password,
        code: await freshCode(user.email, user.secret),
      });
      const until = new Date(res.body.sudoUntil).getTime();
      expect(until - before).toBeGreaterThan(4.9 * 60_000);
      expect(until - before).toBeLessThanOrEqual(5 * 60_000 + 1000);
    });

    it('cuando la ventana vence, vuelve a pedir confirmación', async () => {
      const user = await signUp();
      await enterSudo(user);
      // Simula que pasaron más de 5 minutos.
      await prisma.session.updateMany({
        where: { user: { email: user.email } },
        data: { sudoUntil: new Date(Date.now() - 1000) },
      });
      const res = await user.browser.post('/api/account/recovery-codes');
      expect(res.status).toBe(403);
    });
  });

  it('regenerar códigos de recuperación invalida los anteriores', async () => {
    const user = await signUp();
    await enterSudo(user);
    const res = await user.browser.post('/api/account/recovery-codes');
    expect(res.status).toBe(200);
    expect(res.body.recoveryCodes).toHaveLength(10);

    const tryRecovery = async (code: string) => {
      const b = new FakeBrowser(app);
      await b.get('/api/auth/session');
      await b.post('/api/auth/login', { email: user.email, password });
      return b.post('/api/auth/mfa/recovery', { code });
    };
    expect((await tryRecovery(user.recoveryCodes[0])).status).toBe(401); // viejo: ya no sirve
    expect((await tryRecovery(res.body.recoveryCodes[0])).status).toBe(200); // nuevo: sí
  });

  it('cambiar de app: el secreto viejo deja de servir y se cierran las demás sesiones', async () => {
    const user = await signUp();
    const otherDevice = await loginFromAnotherDevice(user.email, user.secret);
    await enterSudo(user);

    const start = await user.browser.post('/api/account/mfa/replace');
    expect(start.status).toBe(200);
    const newSecret: string = start.body.manualKey;
    expect(newSecret).not.toBe(user.secret);

    // Un código de la app VIEJA no confirma el cambio.
    const withOld = await user.browser.post('/api/account/mfa/replace/confirm', {
      code: await freshCode(user.email, user.secret),
    });
    expect(withOld.status).toBe(401);

    const confirm = await user.browser.post('/api/account/mfa/replace/confirm', {
      code: await generate({ secret: newSecret }),
    });
    expect(confirm.status).toBe(200);
    expect(confirm.body.closedSessions).toBeGreaterThanOrEqual(1);

    // El otro dispositivo quedó fuera; esta sesión sigue dentro.
    expect((await otherDevice.get('/api/users/me')).status).toBe(401);
    expect((await user.browser.get('/api/users/me')).status).toBe(200);

    // En el próximo login, solo la app nueva sirve.
    const b = new FakeBrowser(app);
    await b.get('/api/auth/session');
    await b.post('/api/auth/login', { email: user.email, password });
    expect((await b.post('/api/auth/mfa/verify', { code: await freshCode(user.email, user.secret) })).status).toBe(401);
    expect((await b.post('/api/auth/mfa/verify', { code: await freshCode(user.email, newSecret) })).status).toBe(200);
  });

  describe('sesiones activas', () => {
    it('cerrar otra sesión por su id la deja sin acceso', async () => {
      const user = await signUp();
      const otherDevice = await loginFromAnotherDevice(user.email, user.secret);

      const list = (await user.browser.get('/api/account/security')).body.sessions;
      expect(list).toHaveLength(2);
      const other = list.find((s: { current: boolean }) => !s.current);

      expect((await user.browser.delete(`/api/account/sessions/${other.id}`)).status).toBe(204);
      expect((await otherDevice.get('/api/users/me')).status).toBe(401);
      expect((await user.browser.get('/api/users/me')).status).toBe(200);
    });

    it('IDOR: no se pueden cerrar sesiones de OTRO usuario cambiando el id', async () => {
      const victim = await signUp();
      const attacker = await signUp();
      const victimSessionId = (await victim.browser.get('/api/account/security')).body.sessions[0].id;

      const res = await attacker.browser.delete(`/api/account/sessions/${victimSessionId}`);
      expect(res.status).toBe(404); // ni siquiera confirma que exista
      expect((await victim.browser.get('/api/users/me')).status).toBe(200);
    });

    it('un id con formato inválido → 400', async () => {
      const user = await signUp();
      expect((await user.browser.delete('/api/account/sessions/no-es-un-uuid')).status).toBe(400);
    });

    it('"cerrar todas las demás" deja solo la sesión actual', async () => {
      const user = await signUp();
      const a = await loginFromAnotherDevice(user.email, user.secret);
      const b = await loginFromAnotherDevice(user.email, user.secret);

      const res = await user.browser.post('/api/account/sessions/revoke-others');
      expect(res.body.closedSessions).toBe(2);
      expect((await a.get('/api/users/me')).status).toBe(401);
      expect((await b.get('/api/users/me')).status).toBe(401);
      expect((await user.browser.get('/api/users/me')).status).toBe(200);
    });
  });

  it('regenerar los códigos de recuperación avisa por correo al dueño, sin incluir los códigos', async () => {
    const user = await signUp();
    await enterSudo(user);
    const res = await user.browser.post('/api/account/recovery-codes');
    expect(res.status).toBe(200);

    const notice = mailboxOf(app).to(user.email).filter((m) => m.subject === 'Cambio de seguridad en tu cuenta' && !m.text.includes('Se activó la verificación'));
    expect(notice).toHaveLength(1);
    expect(notice[0].text).toContain('códigos de recuperación nuevos');
    for (const code of res.body.recoveryCodes as string[]) expect(notice[0].text).not.toContain(code);
  });
});
