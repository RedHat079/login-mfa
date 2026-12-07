import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SESSION_COOKIE } from '../src/sessions/session-cookie.js';
import { FakeBrowser, createTestApp, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Autenticación con contraseña (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('auth');
  const uniqueEmail = emails.next;
  const email = uniqueEmail();
  const password = 'clave-de-prueba-segura-123';

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  async function browserWithCsrf() {
    const browser = new FakeBrowser(app);
    await browser.get('/api/auth/session'); // primera visita: el servidor entrega el token CSRF
    return browser;
  }

  it('la primera visita no tiene sesión y recibe un token CSRF', async () => {
    const browser = new FakeBrowser(app);
    const res = await browser.get('/api/auth/session');
    expect(res.body).toEqual({ stage: null });
    expect(browser.cookies.has('XSRF-TOKEN')).toBe(true);
  });

  it('rechaza (403) un POST sin header CSRF', async () => {
    const browser = await browserWithCsrf();
    const res = await browser.post('/api/auth/register', { name: 'X', email: uniqueEmail(), password }, { csrf: false });
    expect(res.status).toBe(403);
  });

  it('registra al usuario: cookie segura, etapa MFA_SETUP, contraseña con argon2id', async () => {
    const browser = await browserWithCsrf();
    const res = await browser.post('/api/auth/register', { name: 'Ana Prueba', email, password });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ stage: 'MFA_SETUP' });

    const sessionCookie = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith(SESSION_COOKIE));
    expect(sessionCookie).toMatch(/HttpOnly/);
    expect(sessionCookie).toMatch(/Secure/);
    expect(sessionCookie).toMatch(/SameSite=Strict/);

    const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { sessions: true } });
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    // En la base de datos está el hash del token, no el token de la cookie.
    expect(user.sessions[0].tokenHash).not.toBe(browser.cookies.get(SESSION_COOKIE));
  });

  it('valida la entrada: contraseña corta o campos extra → 400', async () => {
    const browser = await browserWithCsrf();
    const short = await browser.post('/api/auth/register', { name: 'X', email: uniqueEmail(), password: 'corta' });
    expect(short.status).toBe(400);

    const extra = await browser.post('/api/auth/register', {
      name: 'X',
      email: uniqueEmail(),
      password,
      mfaEnabled: true, // intento de "asignación masiva"
    });
    expect(extra.status).toBe(400);
  });

  it('LIMITACIÓN CONOCIDA: el registro revela que un correo ya existe (409)', async () => {
    const browser = await browserWithCsrf();
    // También con mayúsculas y espacios: el correo se normaliza antes de comparar.
    const res = await browser.post('/api/auth/register', { name: 'Otra', email: `  ${email.toUpperCase()} `, password });
    expect(res.status).toBe(409);
  });

  it('login fallido: mismo 401 y mismo mensaje si el correo no existe o si la contraseña está mal', async () => {
    const browser = await browserWithCsrf();
    const wrongPassword = await browser.post('/api/auth/login', { email, password: 'contraseña-equivocada' });
    const unknownEmail = await browser.post('/api/auth/login', { email: uniqueEmail(), password });

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual(unknownEmail.body);
  });

  it('login correcto: nueva sesión (token rotado), pero la contraseña sola no da acceso', async () => {
    const browser = await browserWithCsrf();
    await browser.post('/api/auth/register', { name: 'Beto', email: uniqueEmail(), password });
    const tokenBefore = browser.cookies.get(SESSION_COOKIE);

    const login = await browser.post('/api/auth/login', { email, password });
    expect(login.status).toBe(200);
    expect(login.body).toEqual({ stage: 'MFA_SETUP' }); // MFA aún no configurado
    expect(browser.cookies.get(SESSION_COOKIE)).not.toBe(tokenBefore);

    // Sin el segundo factor, la ruta protegida sigue cerrada.
    const me = await browser.get('/api/users/me');
    expect(me.status).toBe(401);
  });

  it('una ruta protegida sin sesión responde 401', async () => {
    const res = await new FakeBrowser(app).get('/api/users/me');
    expect(res.status).toBe(401);
  });

  it('logout destruye la sesión en el servidor (la cookie vieja ya no sirve)', async () => {
    const browser = await browserWithCsrf();
    await browser.post('/api/auth/login', { email, password });
    const oldToken = browser.cookies.get(SESSION_COOKIE)!;

    const logout = await browser.post('/api/auth/logout');
    expect(logout.status).toBe(204);

    // Un atacante que hubiera copiado la cookie vieja no puede reutilizarla.
    browser.cookies.set(SESSION_COOKIE, oldToken);
    const res = await browser.get('/api/auth/session');
    expect(res.body).toEqual({ stage: null });
  });
});
