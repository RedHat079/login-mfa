import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { LoginAttemptsService } from '../src/auth/login-attempts.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { FakeBrowser, createTestApp, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Bloqueo de login por cuenta, persistente (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('loginlock');
  const password = 'clave-de-prueba-segura-123';
  const touched: string[] = []; // correos probados, para limpiar sus contadores

  const key = (email: string) => createHash('sha256').update(email).digest('hex');
  const row = (email: string) => prisma.loginAttempt.findUnique({ where: { emailHash: key(email) } });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.loginAttempt.deleteMany({ where: { emailHash: { in: touched.map(key) } } });
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  /** Cada intento sale de una IP nueva: así el límite por IP no interviene, solo el de la cuenta. */
  async function login(email: string, pass: string, target: NestExpressApplication = app) {
    const b = new FakeBrowser(target);
    await b.get('/api/auth/session');
    return b.post('/api/auth/login', { email, password: pass });
  }

  async function newUser() {
    const email = emails.next();
    touched.push(email);
    const b = new FakeBrowser(app);
    await b.get('/api/auth/session');
    expect((await b.post('/api/auth/register', { name: 'Ana Lock', email, password })).status).toBe(201);
    return email;
  }

  const failTimes = async (email: string, n: number) => {
    for (let i = 0; i < n; i++) expect((await login(email, 'incorrecta-incorrecta')).status).toBe(401);
  };

  it('el bloqueo sobrevive a un reinicio del backend (otra instancia lo respeta)', async () => {
    const email = await newUser();
    await failTimes(email, 5);

    const restarted = await createTestApp(); // "reinicio": proceso nuevo, memoria vacía, misma base de datos
    try {
      const res = await login(email, password, restarted); // contraseña CORRECTA
      expect(res.status).toBe(429);
      expect(res.headers['retry-after']).toBeDefined();
    } finally {
      await restarted.close();
    }
  });

  it('los fallos simultáneos se cuentan todos (el contador es atómico)', async () => {
    // Directo contra el servicio: por HTTP, argon2 espacia las peticiones y la carrera no se produce.
    const email = emails.next();
    touched.push(email);
    await Promise.all(Array.from({ length: 20 }, () => app.get(LoginAttemptsService).registerFailure(email)));
    expect((await row(email))?.failures).toBe(20);
  });

  it('cinco logins fallidos simultáneos desde IPs distintas bloquean la cuenta', async () => {
    const email = await newUser();
    const results = await Promise.all(Array.from({ length: 5 }, () => login(email, 'incorrecta-incorrecta')));
    expect(results.map((r) => r.status)).toEqual([401, 401, 401, 401, 401]);
    expect((await login(email, password)).status).toBe(429);
  });

  it('los intentos hechos durante el bloqueo no lo alargan', async () => {
    const email = await newUser();
    await failTimes(email, 5);
    const before = (await row(email))!.lastFailureAt;

    expect((await login(email, 'otra-incorrecta-más')).status).toBe(429);
    expect((await row(email))!.lastFailureAt).toEqual(before);
  });

  it('a los 15 minutos del último fallo, la cuenta vuelve a poder entrar y el contador se borra', async () => {
    const email = await newUser();
    await failTimes(email, 5);
    await prisma.loginAttempt.update({
      where: { emailHash: key(email) },
      data: { lastFailureAt: new Date(Date.now() - 16 * 60_000) },
    });

    expect((await login(email, password)).status).toBe(200);
    expect(await row(email)).toBeNull();
  });

  it('un fallo después de vencida la ventana empieza de cero (no arrastra fallos viejos)', async () => {
    const email = await newUser();
    await failTimes(email, 4);
    await prisma.loginAttempt.update({
      where: { emailHash: key(email) },
      data: { lastFailureAt: new Date(Date.now() - 16 * 60_000) },
    });

    await failTimes(email, 1);
    expect((await row(email))?.failures).toBe(1);
  });

  it('un login correcto borra los fallos acumulados', async () => {
    const email = await newUser();
    await failTimes(email, 4);
    expect((await login(email, password)).status).toBe(200);
    expect(await row(email)).toBeNull();
    await failTimes(email, 4); // otra vez 4: no se llega a bloquear
    expect((await login(email, password)).status).toBe(200);
  });

  it('no guarda correos: la clave es un hash, también para cuentas que no existen', async () => {
    const ghost = `fantasma-${Date.now().toString(36)}@test.local`;
    touched.push(ghost);
    const real = await newUser();
    await failTimes(ghost, 2);
    await failTimes(real, 1);

    const rows = await prisma.loginAttempt.findMany({ where: { emailHash: { in: [key(ghost), key(real)] } } });
    expect(rows).toHaveLength(2);
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(ghost);
    expect(dump).not.toContain(real);
  });

  it('la limpieza borra los contadores vencidos y conserva los vigentes', async () => {
    const stale = await newUser();
    const fresh = await newUser();
    await failTimes(stale, 1);
    await failTimes(fresh, 1);
    await prisma.loginAttempt.update({
      where: { emailHash: key(stale) },
      data: { lastFailureAt: new Date(Date.now() - 16 * 60_000) },
    });

    expect(await app.get(LoginAttemptsService).deleteStale()).toBeGreaterThanOrEqual(1);
    expect(await row(stale)).toBeNull();
    expect(await row(fresh)).not.toBeNull();
  });
});
