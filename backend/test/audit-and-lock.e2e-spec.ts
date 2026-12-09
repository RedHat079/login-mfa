import type { NestExpressApplication } from '@nestjs/platform-express';
import { generate } from 'otplib';
import { AuditService } from '../src/audit/audit.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SessionsService } from '../src/sessions/sessions.service.js';
import { FakeBrowser, createTestApp, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Registro de auditoría y bloqueo de MFA por cuenta (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('audit');
  const password = 'clave-de-prueba-segura-123';
  const userIds: string[] = [];
  const unknownEmail = `nadie-${Date.now().toString(36)}@test.local`;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.auditEvent.deleteMany({
      where: {
        OR: [{ userId: { in: userIds } }, { metadata: { path: ['emailHash'], equals: AuditService.emailHash(unknownEmail) } }],
      },
    });
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  /** Registra un usuario con MFA activo. Devuelve lo que tendría en su celular. */
  async function createUser() {
    const email = emails.next();
    const browser = new FakeBrowser(app);
    await browser.get('/api/auth/session');
    await browser.post('/api/auth/register', { name: 'Ana Auditoría', email, password });
    const secret = (await browser.post('/api/auth/mfa/setup')).body.manualKey as string;
    const res = await browser.post('/api/auth/mfa/enable', { code: await generate({ secret }) });
    expect(res.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    userIds.push(user.id);
    return { email, secret, userId: user.id, recoveryCodes: res.body.recoveryCodes as string[], browser };
  }

  /**
   * El código válido de ahora. El anti-replay rechaza un paso TOTP ya usado (el `enable` ya gastó
   * el actual), así que se reinicia el último paso usado, como si hubieran pasado 30 s.
   */
  async function freshCode(userId: string, secret: string) {
    await prisma.user.update({ where: { id: userId }, data: { mfaLastUsedStep: null } });
    return generate({ secret });
  }

  /** Un código de 6 dígitos que seguro NO es válido ahora (ni el anterior ni el siguiente). */
  async function wrongCode(secret: string) {
    const now = Math.floor(Date.now() / 1000);
    const valid = await Promise.all([-30, 0, 30].map((d) => generate({ secret, epoch: now + d })));
    return ['000000', '111111', '222222'].find((c) => !valid.includes(c))!;
  }

  /** Un atacante que SÍ conoce la contraseña, desde una IP nueva cada vez (otro navegador). */
  async function attackerLogin(email: string) {
    const attacker = new FakeBrowser(app); // IP distinta: el límite por IP no lo detiene
    await attacker.get('/api/auth/session');
    const res = await attacker.post('/api/auth/login', { email, password });
    expect(res.status).toBe(200);
    return attacker;
  }

  describe('bloqueo por cuenta (fuerza bruta del código repartida entre IPs)', () => {
    it('tras 10 fallos desde IPs distintas, ni el código correcto ni uno de recuperación entran', async () => {
      const { email, secret, userId, recoveryCodes } = await createUser();

      for (let i = 0; i < 10; i++) {
        const attacker = await attackerLogin(email);
        const res = await attacker.post('/api/auth/mfa/verify', { code: await wrongCode(secret) });
        expect(res.status).toBe(401); // solo 1 intento por sesión: el límite por sesión NO salta
      }

      // La contraseña sigue siendo válida, pero el segundo factor queda cerrado para todos.
      const victim = await attackerLogin(email);
      const withTotp = await victim.post('/api/auth/mfa/verify', { code: await freshCode(userId, secret) });
      expect(withTotp.status).toBe(429);
      expect(withTotp.body.message).toMatch(/Inténtalo en \d+ min/);
      const withRecovery = await victim.post('/api/auth/mfa/recovery', { code: recoveryCodes[0] });
      expect(withRecovery.status).toBe(429);
      expect(await victim.get('/api/users/me')).toHaveProperty('status', 401);

      const locked = await prisma.auditEvent.count({ where: { userId, type: 'MFA_LOCKED' } });
      expect(locked).toBeGreaterThanOrEqual(3); // el momento del bloqueo + los intentos durante él
    });

    it('los intentos hechos durante el bloqueo no lo alargan', async () => {
      const { email, secret, userId } = await createUser();
      for (let i = 0; i < 10; i++) {
        const attacker = await attackerLogin(email);
        await attacker.post('/api/auth/mfa/verify', { code: await wrongCode(secret) });
      }
      const before = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).mfaLastFailureAt;

      const attacker = await attackerLogin(email);
      const res = await attacker.post('/api/auth/mfa/verify', { code: await wrongCode(secret) });
      expect(res.status).toBe(429);

      const after = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).mfaLastFailureAt;
      expect(after).toEqual(before);
    });

    it('pasados 15 minutos desde el último fallo, el código correcto vuelve a funcionar', async () => {
      const { email, secret, userId } = await createUser();
      for (let i = 0; i < 10; i++) {
        const attacker = await attackerLogin(email);
        await attacker.post('/api/auth/mfa/verify', { code: await wrongCode(secret) });
      }
      await prisma.user.update({ where: { id: userId }, data: { mfaLastFailureAt: new Date(Date.now() - 16 * 60_000) } });

      const user = await attackerLogin(email);
      const res = await user.post('/api/auth/mfa/verify', { code: await freshCode(userId, secret) });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ stage: 'AUTHENTICATED' });
      expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).mfaFailedCount).toBe(0);
    });

    it('un código correcto borra los fallos acumulados (no hay bloqueo por errores de hace días)', async () => {
      const { email, secret, userId } = await createUser();
      for (let i = 0; i < 3; i++) {
        const b = await attackerLogin(email);
        await b.post('/api/auth/mfa/verify', { code: await wrongCode(secret) });
      }
      expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).mfaFailedCount).toBe(3);

      const owner = await attackerLogin(email);
      expect((await owner.post('/api/auth/mfa/verify', { code: await freshCode(userId, secret) })).status).toBe(200);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).mfaFailedCount).toBe(0);
    });

    it('confirmar identidad (modo sudo) también respeta el bloqueo', async () => {
      const { email, secret, userId } = await createUser();
      const owner = await attackerLogin(email);
      expect((await owner.post('/api/auth/mfa/verify', { code: await freshCode(userId, secret) })).status).toBe(200);

      await prisma.user.update({ where: { id: userId }, data: { mfaFailedCount: 10, mfaLastFailureAt: new Date() } });
      const res = await owner.post('/api/account/reauth', { password, code: await generate({ secret, epoch: Math.floor(Date.now() / 1000) + 30 }) });
      expect(res.status).toBe(429);
    });
  });

  describe('registro de auditoría', () => {
    it('registra el ciclo de vida de la cuenta con IP y navegador', async () => {
      const { email, secret, userId } = await createUser();
      const b = await attackerLogin(email);
      await b.post('/api/auth/mfa/verify', { code: await wrongCode(secret) });
      await b.post('/api/auth/logout');

      const events = await prisma.auditEvent.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
      const types = events.map((e) => e.type);
      expect(types).toEqual(expect.arrayContaining(['REGISTER', 'MFA_ENABLED', 'LOGIN_PASSWORD_OK', 'MFA_FAILURE']));
      const failure = events.find((e) => e.type === 'MFA_FAILURE')!;
      expect(failure.outcome).toBe('FAILURE');
      expect(failure.metadata).toMatchObject({ method: 'totp' });
      expect(failure.ip).toBe(b.ip); // la IP real, no la del proxy
      expect(failure.userAgent).toBeTruthy();
    });

    it('un login fallido guarda el hash del correo, nunca el correo ni la contraseña', async () => {
      const b = new FakeBrowser(app);
      await b.get('/api/auth/session');
      const wrongPassword = 'contraseña-incorrecta-xyz';
      const res = await b.post('/api/auth/login', { email: unknownEmail, password: wrongPassword });
      expect(res.status).toBe(401);

      const rows = await prisma.auditEvent.findMany({
        where: { type: 'LOGIN_FAILURE', metadata: { path: ['emailHash'], equals: AuditService.emailHash(unknownEmail) } },
      });
      expect(rows).toHaveLength(1);
      const dump = JSON.stringify(rows);
      expect(dump).not.toContain(unknownEmail);
      expect(dump).not.toContain(wrongPassword);
    });

    it('nada sensible llega al registro: ni contraseñas, ni códigos, ni secretos, ni tokens', async () => {
      const { email, secret, userId, recoveryCodes, browser } = await createUser();
      const wrong = await wrongCode(secret);
      const b = await attackerLogin(email);
      await b.post('/api/auth/mfa/verify', { code: wrong });
      await b.post('/api/auth/mfa/recovery', { code: recoveryCodes[0] });

      const dump = JSON.stringify(await prisma.auditEvent.findMany({ where: { userId } }));
      for (const secretThing of [password, secret, wrong, ...recoveryCodes, browser.cookies.get('__Host-sid') ?? 'sin-cookie']) {
        expect(dump).not.toContain(secretThing);
      }
      expect(dump).not.toContain(email); // el correo identifica por userId, no se copia
    });

    it('las acciones de la cuenta quedan registradas (sudo, códigos, sesiones, cambio de MFA)', async () => {
      const { email, secret, userId } = await createUser();
      const b = await attackerLogin(email);
      await b.post('/api/auth/mfa/verify', { code: await freshCode(userId, secret) });
      // El código TOTP del login ya se consumió: se usa el siguiente paso para confirmar identidad.
      const next = await generate({ secret, epoch: Math.floor(Date.now() / 1000) + 30 });
      expect((await b.post('/api/account/reauth', { password, code: next })).status).toBe(200);
      expect((await b.post('/api/account/recovery-codes')).status).toBe(200);
      expect((await b.post('/api/account/sessions/revoke-others')).status).toBe(200);

      const types = (await prisma.auditEvent.findMany({ where: { userId } })).map((e) => e.type);
      expect(types).toEqual(
        expect.arrayContaining(['MFA_LOGIN_OK', 'SUDO_GRANTED', 'RECOVERY_CODES_REGENERATED', 'SESSIONS_REVOKED_OTHERS']),
      );
    });
  });

  describe('higiene de sesiones', () => {
    it('las sesiones pendientes tienen tope y no desalojan la sesión completa del usuario real', async () => {
      const { email, secret, userId } = await createUser();
      const owner = await attackerLogin(email);
      await owner.post('/api/auth/mfa/verify', { code: await freshCode(userId, secret) });
      expect((await owner.get('/api/users/me')).status).toBe(200);

      for (let i = 0; i < 8; i++) await attackerLogin(email); // solo contraseña, nunca pasan el MFA

      const pending = await prisma.session.count({ where: { userId, stage: { not: 'AUTHENTICATED' } } });
      expect(pending).toBe(5);
      expect((await owner.get('/api/users/me')).status).toBe(200); // la sesión real sigue viva
    });

    it('la limpieza borra las sesiones caducadas e inactivas y respeta las activas', async () => {
      const { userId } = await createUser();
      const mk = (data: object) =>
        prisma.session.create({
          data: { tokenHash: `t-${Math.random()}`, userId, stage: 'AUTHENTICATED', expiresAt: new Date(Date.now() + 3_600_000), ...data },
        });
      const expired = await mk({ expiresAt: new Date(Date.now() - 1000) });
      const idle = await mk({ lastSeenAt: new Date(Date.now() - 31 * 60_000) });
      const active = await mk({});

      const removed = await app.get(SessionsService).deleteStale();
      expect(removed).toBeGreaterThanOrEqual(2);
      const left = await prisma.session.findMany({ where: { id: { in: [expired.id, idle.id, active.id] } }, select: { id: true } });
      expect(left).toEqual([{ id: active.id }]);
    });
  });
});
