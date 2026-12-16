import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SESSION_COOKIE } from '../src/sessions/session-cookie.js';
import { FakeBrowser, createTestApp, mailboxOf, signUpVerified, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Verificación de correo y registro sin enumeración (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('verify');
  const password = 'clave-de-prueba-segura-123';
  const mailbox = () => mailboxOf(app);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({ where: emails.cleanupFilter, select: { id: true } });
    await prisma.auditEvent.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
    await prisma.user.deleteMany({ where: emails.cleanupFilter }); // los tokens caen en cascada
    await app.close();
  });

  async function visitor() {
    const b = new FakeBrowser(app); // cada visitante, una IP distinta
    await b.get('/api/auth/session');
    return b;
  }
  const register = async (email: string, pass = password, name = 'Ana') =>
    (await visitor()).post('/api/auth/register', { name, email, password: pass });
  const verify = async (token: string | undefined) => (await visitor()).post('/api/auth/verify-email', { token });
  const login = async (email: string, pass = password) => (await visitor()).post('/api/auth/login', { email, password: pass });
  const userOf = (email: string) => prisma.user.findUniqueOrThrow({ where: { email } });

  describe('el registro no revela qué correos tienen cuenta', () => {
    it('la respuesta es idéntica para un correo nuevo y para uno que ya tiene cuenta verificada', async () => {
      const taken = emails.next();
      await signUpVerified(app, await visitor(), { name: 'Dueña', email: taken, password });

      const fresh = await register(emails.next());
      const existing = await register(taken);

      expect(existing.status).toBe(fresh.status);
      expect(existing.body).toEqual(fresh.body);
      expect(Object.keys(existing.headers).filter((h) => h.startsWith('x-'))).toEqual(Object.keys(fresh.headers).filter((h) => h.startsWith('x-')));
      expect(existing.headers['set-cookie'] ?? []).not.toEqual(expect.arrayContaining([expect.stringContaining(SESSION_COOKIE)]));
    });

    it('con un correo que ya tiene cuenta: no se toca nada y se avisa a su dueño', async () => {
      const taken = emails.next();
      await signUpVerified(app, await visitor(), { name: 'Dueña', email: taken, password });
      const before = await userOf(taken);
      const mailsBefore = mailbox().to(taken).length;

      // También con mayúsculas y espacios: el correo se normaliza antes de comparar.
      const res = await register(`  ${taken.toUpperCase()} `, 'la-clave-del-intruso-999', 'Intruso');
      expect(res.status).toBe(202);

      const after = await userOf(taken);
      expect(after.passwordHash).toBe(before.passwordHash); // el intruso no cambió la contraseña
      expect(after.name).toBe('Dueña');
      expect(await prisma.user.count({ where: { email: taken } })).toBe(1);

      const notice = mailbox().to(taken).slice(mailsBefore);
      expect(notice).toHaveLength(1);
      expect(notice[0].subject).toBe('Alguien intentó registrarse con tu correo');
      expect(notice[0].text).not.toMatch(/token=/); // el aviso no lleva ningún enlace de verificación
      expect(await prisma.auditEvent.count({ where: { userId: before.id, type: 'REGISTER_EXISTING_EMAIL' } })).toBe(1);
    });

    it('un correo con cuenta no se puede usar para llenar su bandeja de avisos (máximo 3 por hora)', async () => {
      const taken = emails.next();
      await signUpVerified(app, await visitor(), { name: 'Dueña', email: taken, password });
      const mailsBefore = mailbox().to(taken).length;

      for (let i = 0; i < 6; i++) expect((await register(taken)).status).toBe(202); // IPs distintas

      expect(mailbox().to(taken).length - mailsBefore).toBe(3);
    });

    it('dos registros simultáneos del mismo correo nuevo: ambos 202 y una sola cuenta', async () => {
      const email = emails.next();
      const results = await Promise.all([register(email), register(email)]);
      expect(results.map((r) => r.status)).toEqual([202, 202]);
      expect(await prisma.user.count({ where: { email } })).toBe(1);
    });
  });

  describe('nadie puede "reservar" el correo de otra persona', () => {
    it('quien se registra después con el mismo correo (aún sin verificar) sustituye la contraseña y anula el enlace anterior', async () => {
      const victim = emails.next();
      await register(victim, 'clave-del-atacante-1234', 'Atacante'); // alguien se registra con el correo de la víctima
      const attackerLink = mailbox().verificationToken(victim);

      await register(victim, 'clave-de-la-victima-5678', 'Víctima'); // la víctima se registra de verdad
      const victimLink = mailbox().verificationToken(victim);
      expect(victimLink).not.toBe(attackerLink);

      expect((await verify(attackerLink)).status).toBe(400); // el enlace viejo ya no sirve
      expect((await verify(victimLink)).status).toBe(200);

      expect((await login(victim, 'clave-del-atacante-1234')).status).toBe(401); // la contraseña del atacante murió
      expect((await login(victim, 'clave-de-la-victima-5678')).body).toEqual({ stage: 'AUTHENTICATED' });
      expect((await userOf(victim)).name).toBe('Víctima');
    });
  });

  describe('el enlace del correo', () => {
    it('verifica la cuenta, queda en la auditoría y NO inicia sesión', async () => {
      const email = emails.next();
      await register(email);
      const browser = await visitor();
      const res = await browser.post('/api/auth/verify-email', { token: mailbox().verificationToken(email) });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ verified: true });
      expect(browser.cookies.has(SESSION_COOKIE)).toBe(false); // abrir un enlace nunca sustituye a la contraseña
      const user = await userOf(email);
      expect(user.emailVerifiedAt).not.toBeNull();
      const types = (await prisma.auditEvent.findMany({ where: { userId: user.id } })).map((e) => e.type);
      expect(types).toEqual(expect.arrayContaining(['REGISTER', 'EMAIL_VERIFIED']));
    });

    it('es de un solo uso', async () => {
      const email = emails.next();
      await register(email);
      const token = mailbox().verificationToken(email);
      expect((await verify(token)).status).toBe(200);
      expect((await verify(token)).status).toBe(400);
    });

    it('dos clics simultáneos: solo uno lo consume', async () => {
      const email = emails.next();
      await register(email);
      const token = mailbox().verificationToken(email);
      const results = await Promise.all([verify(token), verify(token)]);
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    });

    it('vence a las 24 horas', async () => {
      const email = emails.next();
      await register(email);
      await prisma.emailToken.updateMany({ where: { userId: (await userOf(email)).id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      const res = await verify(mailbox().verificationToken(email));
      expect(res.status).toBe(400);
      expect((await userOf(email)).emailVerifiedAt).toBeNull();
    });

    it('un token inventado, vencido o usado da el MISMO mensaje (no revela cuál es el caso)', async () => {
      const email = emails.next();
      await register(email);
      const used = mailbox().verificationToken(email);
      await verify(used);

      const messages = (await Promise.all([verify('x'.repeat(43)), verify(used)])).map((r) => r.body.message);
      expect(new Set(messages).size).toBe(1);
    });

    it('un token demasiado corto o ausente → 400 de validación', async () => {
      expect((await verify('abc')).status).toBe(400);
      expect((await verify(undefined)).status).toBe(400);
    });

    it('en la base de datos solo queda el hash del token, nunca el token', async () => {
      const email = emails.next();
      await register(email);
      const token = mailbox().verificationToken(email)!;
      const rows = await prisma.emailToken.findMany({ where: { userId: (await userOf(email)).id } });
      expect(rows).toHaveLength(1);
      expect(rows[0].tokenHash).not.toBe(token);
      expect(JSON.stringify(rows)).not.toContain(token);
      const audit = JSON.stringify(await prisma.auditEvent.findMany({ where: { userId: rows[0].userId } }));
      expect(audit).not.toContain(token);
    });
  });

  describe('iniciar sesión sin verificar', () => {
    it('contraseña correcta → 403 EMAIL_NOT_VERIFIED; contraseña incorrecta → el 401 de siempre', async () => {
      const email = emails.next();
      await register(email);
      const right = await login(email);
      expect(right.status).toBe(403);
      expect(right.body.code).toBe('EMAIL_NOT_VERIFIED');
      // Sin la contraseña correcta, una cuenta sin verificar es indistinguible de una inexistente.
      const wrong = await login(email, 'contraseña-equivocada');
      const ghost = await login(emails.next(), 'contraseña-equivocada');
      expect(wrong.status).toBe(401);
      expect(wrong.body).toEqual(ghost.body);
    });
  });

  describe('reenviar el correo', () => {
    it('envía un enlace nuevo y el anterior deja de servir', async () => {
      const email = emails.next();
      await register(email);
      const first = mailbox().verificationToken(email);

      expect((await (await visitor()).post('/api/auth/resend-verification', { email })).status).toBe(202);
      const second = mailbox().verificationToken(email);
      expect(second).not.toBe(first);
      expect((await verify(first)).status).toBe(400);
      expect((await verify(second)).status).toBe(200);
    });

    it('responde igual para un correo inexistente o ya verificado, y no envía nada', async () => {
      const verified = emails.next();
      await signUpVerified(app, await visitor(), { name: 'Ya', email: verified, password });
      const ghost = emails.next();
      const mailsBefore = mailbox().sent.length;
      const verifiedMails = mailbox().to(verified).length;

      const [v1, v2] = [await visitor(), await visitor()];
      const [a, b] = await Promise.all([
        v1.post('/api/auth/resend-verification', { email: verified }),
        v2.post('/api/auth/resend-verification', { email: ghost }),
      ]);
      expect([a.status, b.status]).toEqual([202, 202]);
      expect(a.body).toEqual(b.body);
      expect(mailbox().sent.length).toBe(mailsBefore);
      expect(mailbox().to(verified)).toHaveLength(verifiedMails);
    });

    it('máximo 3 correos por hora a una cuenta: nadie puede inundar una bandeja (y la respuesta no cambia)', async () => {
      const email = emails.next();
      await register(email); // correo 1
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) statuses.push((await (await visitor()).post('/api/auth/resend-verification', { email })).status);

      expect(statuses).toEqual([202, 202, 202, 202, 202]);
      expect(mailbox().to(email)).toHaveLength(3);
    });
  });

  describe('contenido de los correos', () => {
    it('el nombre que escribió el usuario se escapa en el HTML y no toca el asunto', async () => {
      const email = emails.next();
      await register(email, password, '<script>alert(1)</script>');
      const mail = mailbox().to(email)[0];
      expect(mail.html).not.toContain('<script>');
      expect(mail.html).toContain('&lt;script&gt;');
      expect(mail.subject).toBe('Confirma tu correo');
    });

    it('el enlace va en el fragmento (#token=), que el navegador no envía al servidor ni a los logs', async () => {
      const email = emails.next();
      await register(email);
      const mail = mailbox().to(email)[0];
      expect(mail.text).toMatch(/\/verify-email#token=[\w-]{43}/);
      expect(mail.text).not.toMatch(/\?token=/);
      expect(mail.text).not.toContain(password);
    });
  });
});
