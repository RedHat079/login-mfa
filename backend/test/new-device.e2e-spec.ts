import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { generate } from 'otplib';
import { resetMfa } from '../src/authz/reset-mfa.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { DEVICE_COOKIE } from '../src/sessions/device-cookie.js';
import { DevicesService } from '../src/sessions/devices.service.js';
import { FakeBrowser, createTestApp, mailboxOf, signUpVerified, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Aviso de inicio de sesión desde un dispositivo nuevo (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let devices: DevicesService;
  const emails = testEmails('device');
  const usedEmails: string[] = [];
  const password = 'clave-de-prueba-segura-123';
  const SUBJECT = 'Nuevo inicio de sesión en tu cuenta';

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    devices = app.get(DevicesService);
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({ where: emails.cleanupFilter, select: { id: true } });
    await prisma.auditEvent.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
    await prisma.loginAttempt.deleteMany({ where: { emailHash: { in: usedEmails.map((e) => createHash('sha256').update(e).digest('hex')) } } });
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  type U = { email: string; userId: string; secret: string; browser: FakeBrowser; recovery: string[] };

  /** Cuenta con MFA activado; su navegador `browser` es el primer dispositivo (registrado en silencio). */
  async function makeUser(): Promise<U> {
    const email = emails.next();
    usedEmails.push(email);
    const browser = new FakeBrowser(app);
    await signUpVerified(app, browser, { name: 'Ana Dispositivos', email, password });
    const secret: string = (await browser.post('/api/auth/mfa/setup')).body.manualKey;
    const enabled = await browser.post('/api/auth/mfa/enable', { code: await generate({ secret }) });
    expect(enabled.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    return { email, userId: user.id, secret, browser, recovery: enabled.body.recoveryCodes };
  }

  const alertsFor = (u: U) => mailboxOf(app).to(u.email).filter((m) => m.subject === SUBJECT);
  const auditFor = (u: U) => prisma.auditEvent.findMany({ where: { userId: u.userId, type: 'NEW_DEVICE_LOGIN' } });
  const deviceCount = (u: U) => prisma.knownDevice.count({ where: { userId: u.userId } });

  /** Contraseña + código de la app, desde el navegador dado. */
  async function login(u: U, browser: FakeBrowser) {
    await browser.get('/api/auth/session');
    expect((await browser.post('/api/auth/login', { email: u.email, password })).body).toEqual({ stage: 'MFA_PENDING' });
    await prisma.user.update({ where: { id: u.userId }, data: { mfaLastUsedStep: null } }); // el código vale una vez por ventana
    return browser.post('/api/auth/mfa/verify', { code: await generate({ secret: u.secret }) });
  }

  it('activar el MFA es el primer acceso: registra el dispositivo en silencio, sin aviso', async () => {
    const u = await makeUser();
    expect(u.browser.cookies.get(DEVICE_COOKIE)).toMatch(/^[\w-]{43}$/);
    expect(await deviceCount(u)).toBe(1);
    expect(alertsFor(u)).toHaveLength(0);
    expect(await auditFor(u)).toHaveLength(0);
  });

  it('el mismo navegador iniciando sesión otra vez no avisa de nada', async () => {
    const u = await makeUser();
    const again = new FakeBrowser(app, u.browser.ip);
    again.cookies.set(DEVICE_COOKIE, u.browser.cookies.get(DEVICE_COOKIE)!); // la cookie larga sobrevive; la de sesión no
    expect((await login(u, again)).status).toBe(200);
    expect(alertsFor(u)).toHaveLength(0);
    expect(await deviceCount(u)).toBe(1);
  });

  it('un navegador nuevo avisa UNA vez (correo + auditoría) y la siguiente vez ya es conocido', async () => {
    const u = await makeUser();
    const other = new FakeBrowser(app, undefined, 'Firefox/999 (equipo de la oficina)');
    const res = await login(u, other);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ stage: 'AUTHENTICATED' });
    expect(other.cookies.get(DEVICE_COOKIE)).toMatch(/^[\w-]{43}$/);
    expect(other.cookies.get(DEVICE_COOKIE)).not.toBe(u.browser.cookies.get(DEVICE_COOKIE));

    const mails = alertsFor(u);
    expect(mails).toHaveLength(1);
    expect(mails[0].text).toContain(other.ip);
    expect(mails[0].text).toContain('Firefox/999');
    expect(mails[0].text).not.toContain('código de recuperación');
    expect(mails[0].html).toContain('navegador que no habíamos visto');
    const events = await auditFor(u);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ outcome: 'SUCCESS', ip: other.ip, metadata: { via: 'totp' } });
    expect(await deviceCount(u)).toBe(2);

    // Mismo navegador (con su cookie) otra vez: ya no es nuevo.
    const sameAgain = new FakeBrowser(app, other.ip);
    sameAgain.cookies.set(DEVICE_COOKIE, other.cookies.get(DEVICE_COOKIE)!);
    expect((await login(u, sameAgain)).status).toBe(200);
    expect(alertsFor(u)).toHaveLength(1);
    expect(await deviceCount(u)).toBe(2);
  });

  it('con un código de recuperación también avisa, y lo dice', async () => {
    const u = await makeUser();
    const other = new FakeBrowser(app);
    await other.get('/api/auth/session');
    await other.post('/api/auth/login', { email: u.email, password });
    expect((await other.post('/api/auth/mfa/recovery', { code: u.recovery[0] })).status).toBe(200);
    const mails = alertsFor(u);
    expect(mails).toHaveLength(1);
    expect(mails[0].text).toContain('código de recuperación');
    expect((await auditFor(u))[0].metadata).toEqual({ via: 'recovery' });
  });

  it('un código MFA incorrecto no registra el dispositivo ni avisa (solo cuenta el acceso completo)', async () => {
    const u = await makeUser();
    const other = new FakeBrowser(app);
    await other.get('/api/auth/session');
    await other.post('/api/auth/login', { email: u.email, password });
    expect((await other.post('/api/auth/mfa/verify', { code: '000000' })).status).toBe(401);
    expect(other.cookies.has(DEVICE_COOKIE)).toBe(false);
    expect(await deviceCount(u)).toBe(1);
    expect(alertsFor(u)).toHaveLength(0);
  });

  it('una cookie de dispositivo inventada o mal formada no sirve: se trata como nuevo y se emite una propia', async () => {
    const u = await makeUser();
    for (const fake of ['x', 'A'.repeat(43), 'a'.repeat(300), 'no válido; =']) {
      const other = new FakeBrowser(app);
      other.cookies.set(DEVICE_COOKIE, fake);
      expect((await login(u, other)).status).toBe(200);
      // Lo mal formado se descarta y se emite uno propio; lo bien formado pero desconocido es simplemente un dispositivo nuevo.
      if (fake.length !== 43 || !/^[\w-]+$/.test(fake)) expect(other.cookies.get(DEVICE_COOKIE)).not.toBe(fake);
      expect(other.cookies.get(DEVICE_COOKIE)).toMatch(/^[\w-]{43}$/);
    }
    expect(alertsFor(u)).toHaveLength(4);
  });

  it('un navegador compartido: cada cuenta lo conoce por separado y no se pisan', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const shared = a.browser; // el navegador donde A activó el MFA
    const cookie = shared.cookies.get(DEVICE_COOKIE)!;
    const asB = new FakeBrowser(app, shared.ip);
    asB.cookies.set(DEVICE_COOKIE, cookie);
    expect((await login(b, asB)).status).toBe(200); // para B es nuevo, aunque la cookie sea de A
    expect(alertsFor(b)).toHaveLength(1);
    expect(asB.cookies.get(DEVICE_COOKIE)).toBe(cookie); // no se cambia la cookie: A sigue reconocido
    const asA = new FakeBrowser(app, shared.ip);
    asA.cookies.set(DEVICE_COOKIE, asB.cookies.get(DEVICE_COOKIE)!);
    expect((await login(a, asA)).status).toBe(200);
    expect(alertsFor(a)).toHaveLength(0);
    // Y B tampoco avisa la segunda vez.
    const asB2 = new FakeBrowser(app, shared.ip);
    asB2.cookies.set(DEVICE_COOKIE, cookie);
    await login(b, asB2);
    expect(alertsFor(b)).toHaveLength(1);
  });

  it('en la base solo se guarda el hash del token, nunca el token', async () => {
    const u = await makeUser();
    const token = u.browser.cookies.get(DEVICE_COOKIE)!;
    const rows = await prisma.knownDevice.findMany({ where: { userId: u.userId } });
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('si falla el envío del aviso, el inicio de sesión NO se rompe (y queda el evento de auditoría)', async () => {
    const u = await makeUser();
    const mailbox = mailboxOf(app);
    const original = mailbox.queue.bind(mailbox);
    mailbox.queue = () => {
      throw new Error('SMTP caído');
    };
    try {
      const other = new FakeBrowser(app);
      const res = await login(u, other);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ stage: 'AUTHENTICATED' });
      expect(other.cookies.get(DEVICE_COOKIE)).toMatch(/^[\w-]{43}$/);
      expect(await auditFor(u)).toHaveLength(1);
    } finally {
      mailbox.queue = original;
    }
  });

  describe('qué hace olvidar los dispositivos', () => {
    it('restablecer la contraseña: el navegador de siempre vuelve a avisar', async () => {
      const u = await makeUser();
      expect((await prisma.knownDevice.count({ where: { userId: u.userId } }))).toBe(1);
      await app.get(PrismaService).session.deleteMany({ where: { userId: u.userId } });
      const anon = new FakeBrowser(app);
      await anon.get('/api/auth/session');
      const requested = await anon.post('/api/auth/forgot-password', { email: u.email });
      expect(requested.status).toBe(202);
      const token = mailboxOf(app).resetToken(u.email);
      expect(token).toBeDefined();
      await prisma.user.update({ where: { id: u.userId }, data: { mfaLastUsedStep: null } });
      const reset = await anon.post('/api/auth/reset-password', {
        token,
        newPassword: 'otra-clave-segura-456',
        code: await generate({ secret: u.secret }),
      });
      expect(reset.status).toBe(200);
      expect(await deviceCount(u)).toBe(0);

      const old = new FakeBrowser(app, u.browser.ip);
      old.cookies.set(DEVICE_COOKIE, u.browser.cookies.get(DEVICE_COOKIE)!);
      await old.get('/api/auth/session');
      await old.post('/api/auth/login', { email: u.email, password: 'otra-clave-segura-456' });
      await prisma.user.update({ where: { id: u.userId }, data: { mfaLastUsedStep: null } });
      expect((await old.post('/api/auth/mfa/verify', { code: await generate({ secret: u.secret }) })).status).toBe(200);
      expect(alertsFor(u)).toHaveLength(1);
    });

    it('restablecer el MFA desde el servidor (CLI) también', async () => {
      const u = await makeUser();
      expect(await deviceCount(u)).toBe(1);
      await resetMfa(prisma, u.email);
      expect(await deviceCount(u)).toBe(0);
    });
  });

  it('dos inicios simultáneos desde el mismo navegador nuevo: solo uno cuenta como nuevo y ninguno falla', async () => {
    const u = await makeUser();
    const token = 'c'.repeat(43);
    const results = await Promise.all(Array.from({ length: 25 }, () => devices.recognize(u.userId, token, {})));
    expect(results.filter((r) => r.isNew)).toHaveLength(1);
    expect(await prisma.knownDevice.count({ where: { userId: u.userId, tokenHash: createHash('sha256').update(token).digest('hex') } })).toBe(1);
  });

  describe('Ajustes → Seguridad: ver y olvidar dispositivos', () => {
    const devicesOf = async (b: FakeBrowser) => (await b.get('/api/account/security')).body.devices as Array<Record<string, any>>;

    it('lista los dispositivos de la cuenta, marca el actual y no filtra el hash del token', async () => {
      const u = await makeUser();
      const other = new FakeBrowser(app, undefined, 'Firefox/130 (Linux)');
      expect((await login(u, other)).status).toBe(200);

      const fromMain = await u.browser.get('/api/account/security');
      expect(fromMain.status).toBe(200);
      const list = fromMain.body.devices as Array<Record<string, any>>;
      expect(list).toHaveLength(2);
      expect(list.filter((d) => d.current)).toHaveLength(1);
      expect(list.find((d) => d.current)!.userAgent).toBe('FakeBrowser/1.0');
      expect(list.find((d) => !d.current)!.userAgent).toBe('Firefox/130 (Linux)');
      expect(Object.keys(list[0]).sort()).toEqual(['createdAt', 'current', 'id', 'ip', 'lastSeenAt', 'userAgent']);
      expect(JSON.stringify(fromMain.body)).not.toContain('tokenHash');
      expect(JSON.stringify(fromMain.body)).not.toContain(u.browser.cookies.get(DEVICE_COOKIE)!);

      // Desde el otro navegador, el "actual" es el otro.
      const fromOther = await devicesOf(other);
      expect(fromOther.find((d) => d.current)!.userAgent).toBe('Firefox/130 (Linux)');
    });

    it('un navegador sin cookie de dispositivo ve la lista sin ningún "actual"', async () => {
      const u = await makeUser();
      u.browser.cookies.delete(DEVICE_COOKIE);
      const list = await devicesOf(u.browser);
      expect(list).toHaveLength(1);
      expect(list.some((d) => d.current)).toBe(false);
    });

    it('al volver a entrar se actualizan la IP y el navegador del dispositivo (muestra el último acceso)', async () => {
      const u = await makeUser();
      const moved = new FakeBrowser(app, '10.99.99.99', 'FakeBrowser/2.0');
      moved.cookies.set(DEVICE_COOKIE, u.browser.cookies.get(DEVICE_COOKIE)!);
      expect((await login(u, moved)).status).toBe(200);
      expect(alertsFor(u)).toHaveLength(0);
      const list = await devicesOf(moved);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ ip: '10.99.99.99', userAgent: 'FakeBrowser/2.0' });
    });

    it('olvidar un dispositivo: 204, desaparece, queda auditado y su próximo inicio vuelve a avisar', async () => {
      const u = await makeUser();
      const other = new FakeBrowser(app);
      await login(u, other);
      expect(alertsFor(u)).toHaveLength(1);
      const target = (await devicesOf(u.browser)).find((d) => !d.current)!;

      const res = await u.browser.delete(`/api/account/devices/${target.id}`);
      expect(res.status).toBe(204);
      expect(await devicesOf(u.browser)).toHaveLength(1);
      const events = await prisma.auditEvent.findMany({ where: { userId: u.userId, type: 'DEVICE_FORGOTTEN' } });
      expect(events).toHaveLength(1);
      expect(events[0].metadata).toEqual({ count: 1 });

      const again = new FakeBrowser(app, other.ip);
      again.cookies.set(DEVICE_COOKIE, other.cookies.get(DEVICE_COOKIE)!);
      expect((await login(u, again)).status).toBe(200);
      expect(alertsFor(u)).toHaveLength(2); // el olvidado volvió a ser "nuevo"
    });

    it('no se puede olvidar el dispositivo de otra cuenta: 404, no cambia nada y no revela si existe', async () => {
      const a = await makeUser();
      const b = await makeUser();
      const bDevice = (await devicesOf(b.browser))[0];

      const res = await a.browser.delete(`/api/account/devices/${bDevice.id}`);
      expect(res.status).toBe(404);
      expect(await deviceCount(b)).toBe(1);
      const missing = await a.browser.delete('/api/account/devices/00000000-0000-4000-8000-000000000000');
      expect(missing.status).toBe(404);
      expect(missing.body.message).toBe(res.body.message); // misma respuesta exista o no
      expect(await prisma.auditEvent.count({ where: { userId: a.userId, type: 'DEVICE_FORGOTTEN' } })).toBe(0);
    });

    it('un id que no es UUID se rechaza con 400', async () => {
      const u = await makeUser();
      expect((await u.browser.delete('/api/account/devices/no-es-un-uuid')).status).toBe(400);
    });

    it('olvidar todos los demás conserva el actual y dice cuántos olvidó', async () => {
      const u = await makeUser();
      for (let i = 0; i < 3; i++) await login(u, new FakeBrowser(app));
      expect(await deviceCount(u)).toBe(4);

      const res = await u.browser.post('/api/account/devices/forget-others', {});
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ forgotten: 3 });
      const left = await devicesOf(u.browser);
      expect(left).toHaveLength(1);
      expect(left[0].current).toBe(true);
      expect((await prisma.auditEvent.findMany({ where: { userId: u.userId, type: 'DEVICE_FORGOTTEN' } }))[0].metadata).toEqual({ count: 3 });
    });

    it('olvidar los demás no toca los de otras cuentas', async () => {
      const a = await makeUser();
      const b = await makeUser();
      await a.browser.post('/api/account/devices/forget-others', {});
      expect(await deviceCount(b)).toBe(1);
    });

    it('sin sesión completa no se puede ver ni olvidar nada (401)', async () => {
      const u = await makeUser();
      const anon = new FakeBrowser(app);
      await anon.get('/api/auth/session');
      expect((await anon.get('/api/account/security')).status).toBe(401);
      expect((await anon.delete(`/api/account/devices/${(await prisma.knownDevice.findFirstOrThrow({ where: { userId: u.userId } })).id}`)).status).toBe(401);
      expect((await anon.post('/api/account/devices/forget-others', {})).status).toBe(401);
      expect(await deviceCount(u)).toBe(1);
    });
  });

  describe('tope y limpieza', () => {
    it('guarda como máximo 30 dispositivos por cuenta: se olvidan los menos usados', async () => {
      const u = await makeUser(); // ya tiene 1
      const first = (await prisma.knownDevice.findFirstOrThrow({ where: { userId: u.userId } })).id;
      await prisma.knownDevice.update({ where: { id: first }, data: { lastSeenAt: new Date(Date.now() - 86_400_000) } });
      for (let i = 0; i < 30; i++) {
        const { isNew } = await devices.recognize(u.userId, `${String(i).padStart(2, '0')}`.repeat(1).padEnd(43, 'z'), {});
        expect(isNew).toBe(true);
      }
      expect(await deviceCount(u)).toBe(30);
      expect(await prisma.knownDevice.findUnique({ where: { id: first } })).toBeNull(); // el más antiguo se fue
    });

    it('la limpieza borra solo los dispositivos que no se usan desde hace más de 180 días', async () => {
      const u = await makeUser();
      await prisma.knownDevice.create({
        data: { userId: u.userId, tokenHash: 'viejo', lastSeenAt: new Date(Date.now() - 181 * 86_400_000) },
      });
      await prisma.knownDevice.create({
        data: { userId: u.userId, tokenHash: 'reciente', lastSeenAt: new Date(Date.now() - 170 * 86_400_000) },
      });
      expect(await devices.deleteStale()).toBeGreaterThanOrEqual(1);
      const left = (await prisma.knownDevice.findMany({ where: { userId: u.userId } })).map((d) => d.tokenHash);
      expect(left).not.toContain('viejo');
      expect(left).toContain('reciente');
      expect(left).toHaveLength(2); // el real + el reciente
    });

    it('borrar la cuenta borra sus dispositivos', async () => {
      const u = await makeUser();
      await prisma.user.delete({ where: { id: u.userId } });
      expect(await deviceCount(u)).toBe(0);
    });
  });
});
