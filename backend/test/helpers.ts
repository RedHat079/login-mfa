import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request, { Response } from 'supertest';
import { configureApp } from '../src/app.setup.js';
import { AppModule } from '../src/app.module.js';
import { generate } from 'otplib';
import { MailService, type MailMessage } from '../src/mail/mail.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const rand255 = () => Math.floor(Math.random() * 255);

export async function createTestApp(): Promise<NestExpressApplication> {
  // El correo no sale: un buzón en memoria sustituye al servidor SMTP.
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MailService)
    .useValue(new TestMailbox())
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  return app;
}

/**
 * Simula un navegador: guarda las cookies que manda el servidor y las reenvía.
 * (Las cookies son "Secure" y los tests van por http, así que se manejan a mano.)
 * Igual que Angular, copia la cookie XSRF-TOKEN en el header X-XSRF-TOKEN en cada POST.
 */
export class FakeBrowser {
  readonly cookies = new Map<string, string>();

  /**
   * Cada navegador simula una IP distinta (como haría nginx con X-Forwarded-For),
   * así los límites por IP de un test no afectan a los demás.
   */
  constructor(
    private readonly app: NestExpressApplication,
    readonly ip = `10.${rand255()}.${rand255()}.${rand255()}`,
    readonly userAgent = 'FakeBrowser/1.0',
  ) {}

  private absorb(res: Response): Response {
    const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
    for (const line of raw ?? []) {
      const [pair] = line.split(';');
      const [name, ...rest] = pair.split('=');
      const value = decodeURIComponent(rest.join('='));
      if (value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  private cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');
  }

  async get(path: string) {
    return this.absorb(
      await request(this.app.getHttpServer()).get(path).set('Cookie', this.cookieHeader()).set('X-Forwarded-For', this.ip).set('User-Agent', this.userAgent),
    );
  }

  async post(path: string, body: object = {}, { csrf = true } = {}) {
    const req = request(this.app.getHttpServer()).post(path).set('Cookie', this.cookieHeader()).set('X-Forwarded-For', this.ip).set('User-Agent', this.userAgent);
    const token = this.cookies.get('XSRF-TOKEN');
    if (csrf && token) req.set('X-XSRF-TOKEN', token);
    return this.absorb(await req.send(body));
  }

  async delete(path: string) {
    const req = request(this.app.getHttpServer()).delete(path).set('Cookie', this.cookieHeader()).set('X-Forwarded-For', this.ip).set('User-Agent', this.userAgent);
    const token = this.cookies.get('XSRF-TOKEN');
    if (token) req.set('X-XSRF-TOKEN', token);
    return this.absorb(await req);
  }
}

/**
 * Correos de prueba con un prefijo propio de cada archivo de test.
 * Los archivos corren EN PARALELO: cada uno debe borrar solo sus usuarios,
 * o borraría los que otro archivo está usando en ese momento.
 */
export function testEmails(suite: string) {
  const prefix = `e2e-${suite}-${Date.now().toString(36)}-`;
  let n = 0;
  return {
    next: () => `${prefix}${++n}@test.local`,
    cleanupFilter: { email: { startsWith: prefix } },
  };
}

/**
 * Buzón de pruebas: sustituye al servidor SMTP. Guarda los correos en memoria para que los tests
 * puedan leer el enlace de verificación como lo haría una persona desde su bandeja.
 */
export class TestMailbox {
  readonly sent: MailMessage[] = [];

  /** Para probar un servidor de correo que rechaza: el próximo `send` falla una vez. */
  failNext = false;

  queue(message: MailMessage) {
    this.sent.push(message);
  }

  async send(message: MailMessage): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('SMTP de mentira: rechazado');
    }
    this.sent.push(message);
  }

  to(email: string) {
    return this.sent.filter((m) => m.to === email);
  }

  private tokenFrom(email: string, subject: string): string | undefined {
    const link = [...this.to(email)].reverse().find((m) => m.subject === subject);
    return link?.text.match(/#token=([\w-]+)/)?.[1];
  }

  /** Token del último enlace de verificación enviado a ese correo (o undefined si no hay). */
  verificationToken(email: string): string | undefined {
    return this.tokenFrom(email, 'Confirma tu correo');
  }

  /** Token del último enlace de recuperación de contraseña enviado a ese correo. */
  resetToken(email: string): string | undefined {
    return this.tokenFrom(email, 'Restablece tu contraseña');
  }
}

export const mailboxOf = (app: NestExpressApplication) => app.get(MailService) as unknown as TestMailbox;

/**
 * Alta completa como la haría una persona: registro → abre el enlace del correo → inicia sesión.
 * El MFA es opcional, así que entra directamente; confirma su contraseña para poder activarlo enseguida.
 */
export async function signUpVerified(
  app: NestExpressApplication,
  browser: FakeBrowser,
  user: { name: string; email: string; password: string },
) {
  await browser.get('/api/auth/session');
  const registered = await browser.post('/api/auth/register', user);
  expect(registered.status).toBe(202);
  const token = mailboxOf(app).verificationToken(user.email);
  expect(token).toBeDefined();
  expect((await browser.post('/api/auth/verify-email', { token })).status).toBe(200);
  const login = await browser.post('/api/auth/login', { email: user.email, password: user.password });
  expect(login.body).toEqual({ stage: 'AUTHENTICATED' });
  expect((await browser.post('/api/account/reauth', { password: user.password })).status).toBe(200);
}

/**
 * Pone a una organización en un plan determinado, sin pasar por el panel.
 * Las pruebas que no van de planes usan el plan grande (PROFESIONAL, sin límite de campañas y con puestos
 * de sobra) para medir lo suyo: los límites de los planes se prueban en billing.e2e-spec.ts.
 */
export async function setPlan(app: NestExpressApplication, orgId: string, code = 'PROFESIONAL', seatsPurchased = 100) {
  const prisma = app.get(PrismaService);
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code } });
  const data = {
    planId: plan.id,
    status: 'ACTIVE' as const,
    seatsPurchased,
    priceCentsPerSeat: plan.priceCentsPerSeat,
    minChargeCents: plan.minChargeCents,
    trialEndsAt: null,
    currentPeriodEnd: null,
  };
  await prisma.subscription.upsert({ where: { orgId }, update: data, create: { orgId, ...data } });
}

/**
 * Entra por el acceso del equipo de la plataforma (como haría alguien al que acaban de dar un rol):
 * sus sesiones de miembro dejaron de valer al cambiar el rol. Con MFA, completa el segundo factor;
 * sin MFA, queda en la etapa de configurarlo.
 */
export async function enterStaffPortal(
  app: NestExpressApplication,
  browser: FakeBrowser,
  u: { email: string; password: string; secret: string; userId: string },
) {
  const prisma = app.get(PrismaService);
  // Olvida el último paso TOTP usado (equivale a esperar 30 s): el código de alta no se puede repetir.
  await prisma.user.update({ where: { id: u.userId }, data: { mfaLastUsedStep: null } });
  const login = await browser.post('/api/auth/login', { email: u.email, password: u.password, portal: 'STAFF' });
  if (!u.secret) {
    expect(login.body).toEqual({ stage: 'MFA_SETUP' });
    return;
  }
  expect(login.body).toEqual({ stage: 'MFA_PENDING' });
  expect((await browser.post('/api/auth/mfa/verify', { code: await generate({ secret: u.secret }) })).status).toBe(200);
}
