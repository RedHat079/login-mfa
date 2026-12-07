import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { FakeBrowser, createTestApp, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Rate limiting y cabeceras (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('ratelimit');
  const password = 'clave-de-prueba-segura-123';

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  async function browser(ip?: string) {
    const b = new FakeBrowser(app, ip);
    await b.get('/api/auth/session');
    return b;
  }

  it('registro: máximo 5 cuentas por hora desde la misma IP (mitiga la enumeración con el 409)', async () => {
    const b = await browser();
    for (let i = 0; i < 5; i++) {
      expect((await b.post('/api/auth/register', { name: 'X', email: emails.next(), password })).status).toBe(201);
    }
    const sixth = await b.post('/api/auth/register', { name: 'X', email: emails.next(), password });
    expect(sixth.status).toBe(429);
    expect(sixth.headers['retry-after']).toBeDefined();

    // Desde otra IP sí se puede.
    const other = await browser();
    expect((await other.post('/api/auth/register', { name: 'X', email: emails.next(), password })).status).toBe(201);
  });

  it('login: máximo 10 intentos cada 15 min desde la misma IP', async () => {
    const b = await browser();
    // Correos distintos para no activar el límite por cuenta: aquí se prueba solo el de IP.
    for (let i = 0; i < 10; i++) {
      expect((await b.post('/api/auth/login', { email: emails.next(), password })).status).toBe(401);
    }
    expect((await b.post('/api/auth/login', { email: emails.next(), password })).status).toBe(429);
  });

  describe('límite por cuenta (contra botnets con muchas IPs)', () => {
    let email: string;

    beforeAll(async () => {
      email = emails.next();
      await (await browser()).post('/api/auth/register', { name: 'Víctima', email, password });
    });

    it('5 fallos desde IPs DISTINTAS bloquean la cuenta, incluso para la contraseña correcta', async () => {
      for (let i = 0; i < 5; i++) {
        const res = await (await browser()).post('/api/auth/login', { email, password: `intento-${i}-incorrecto` });
        expect(res.status).toBe(401);
      }
      const blocked = await (await browser()).post('/api/auth/login', { email, password });
      expect(blocked.status).toBe(429);
      expect(blocked.body.message).toMatch(/Demasiados intentos fallidos/);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    });

    it('el bloqueo no revela si la cuenta existe: un correo inexistente se bloquea igual', async () => {
      const ghost = emails.next(); // nunca registrado
      for (let i = 0; i < 5; i++) await (await browser()).post('/api/auth/login', { email: ghost, password });
      expect((await (await browser()).post('/api/auth/login', { email: ghost, password })).status).toBe(429);
    });

    it('otras cuentas no se ven afectadas', async () => {
      const other = emails.next();
      const b = await browser();
      await b.post('/api/auth/register', { name: 'Otra', email: other, password });
      expect((await (await browser()).post('/api/auth/login', { email: other, password })).status).toBe(200);
    });
  });

  it('códigos MFA: máximo 10 intentos cada 15 min desde la misma IP', async () => {
    const ip = '10.99.99.99';
    let lastStatus = 0;
    // El límite de 5 por sesión se podría esquivar abriendo sesiones nuevas; el de IP no.
    // Estos navegadores ni siquiera tienen sesión: el rate limit corre ANTES que el resto
    // de las comprobaciones, así que también frena peticiones que serían rechazadas igual.
    for (let attempt = 0; attempt < 11; attempt++) {
      const b = await browser(ip);
      lastStatus = (await b.post('/api/auth/mfa/verify', { code: '000000' })).status;
    }
    expect(lastStatus).toBe(429);
  });

  it('cabeceras de seguridad en la API (helmet)', async () => {
    const res = await request(app.getHttpServer()).get('/api/health');
    expect(res.headers['content-security-policy']).toBe("default-src 'none';frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['x-powered-by']).toBeUndefined(); // no revela que es Express
  });

  it('rechaza cuerpos JSON de más de 10 KB (413)', async () => {
    const b = await browser();
    const res = await b.post('/api/auth/login', { email: 'x@test.local', password: 'a'.repeat(20_000) });
    expect(res.status).toBe(413);
  });
});
