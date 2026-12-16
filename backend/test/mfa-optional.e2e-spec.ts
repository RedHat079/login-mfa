import type { NestExpressApplication } from '@nestjs/platform-express';
import { generate } from 'otplib';
import { MfaReminderService } from '../src/auth/mfa-reminder.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp, FakeBrowser, mailboxOf, signUpVerified, testEmails } from './helpers.js';

const DAY = 24 * 60 * 60_000;
const password = 'una-clave-larga-segura';
const emails = testEmails('mfaopt');
const NEW_DEVICE = 'Nuevo inicio de sesión en tu cuenta';
const REMINDER = 'Protege tu cuenta con la verificación en dos pasos';

describe('MFA opcional (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const orgIds: string[] = [];

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  async function makeUser() {
    const email = emails.next();
    const browser = new FakeBrowser(app);
    await signUpVerified(app, browser, { name: 'Opcional', email, password });
    const { id } = await prisma.user.findUniqueOrThrow({ where: { email } });
    return { email, id, browser };
  }

  const login = async (email: string) => {
    const browser = new FakeBrowser(app);
    await browser.get('/api/auth/session');
    return { browser, res: await browser.post('/api/auth/login', { email, password }) };
  };
  const mails = (email: string, subject: string) => mailboxOf(app).to(email).filter((m) => m.subject === subject);

  async function joinOrg(userId: string, role: 'ORG_ADMIN' | 'CAMPAIGN_MANAGER' | 'REPORT_VIEWER' | 'EMPLOYEE') {
    const org = await prisma.organization.create({ data: { name: 'Opcional SA', status: 'ACTIVE', requestedById: userId } });
    orgIds.push(org.id);
    await prisma.membership.create({ data: { userId, orgId: org.id, role, noticeRevision: 1, noticeAcceptedAt: new Date() } });
  }

  it('el primer acceso no avisa; un navegador nuevo sí, aunque no haya MFA', async () => {
    const u = await makeUser();
    expect(mails(u.email, NEW_DEVICE)).toHaveLength(0);
    expect((await login(u.email)).res.body).toEqual({ stage: 'AUTHENTICATED' });
    expect(mails(u.email, NEW_DEVICE)).toHaveLength(1);
  });

  it('activarlo exige confirmar la contraseña, avisa al dueño y cierra las demás sesiones', async () => {
    const u = await makeUser();
    const other = (await login(u.email)).browser;

    const thief = (await login(u.email)).browser; // sesión abierta, sin confirmar identidad
    const denied = await thief.post('/api/auth/mfa/setup');
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('REAUTH_REQUIRED');
    expect((await thief.post('/api/auth/mfa/enable', { code: '123456' })).status).toBe(403);

    const secret: string = (await u.browser.post('/api/auth/mfa/setup')).body.manualKey;
    expect((await u.browser.post('/api/auth/mfa/enable', { code: await generate({ secret }) })).status).toBe(200);
    expect((await other.get('/api/users/me')).status).toBe(401);
    expect(mailboxOf(app).to(u.email).some((m) => m.text.includes('Se activó la verificación en dos pasos'))).toBe(true);
    expect((await login(u.email)).res.body).toEqual({ stage: 'MFA_PENDING' });
    // Con MFA, la contraseña sola ya no confirma la identidad.
    expect((await u.browser.post('/api/account/reauth', { password })).status).toBe(401);
  });

  it('sin MFA no hay códigos de recuperación ni cambio de app', async () => {
    const u = await makeUser();
    expect((await u.browser.post('/api/account/recovery-codes')).status).toBe(409);
    expect((await u.browser.post('/api/account/mfa/replace')).status).toBe(409);
    expect((await u.browser.get('/api/account/security')).body.mfaEnabled).toBe(false);
  });

  it('un empleado entra sin MFA; quien administra está obligado a configurarlo', async () => {
    const employee = await makeUser();
    await joinOrg(employee.id, 'EMPLOYEE');
    expect((await login(employee.email)).res.body).toEqual({ stage: 'AUTHENTICATED' });

    for (const role of ['ORG_ADMIN', 'CAMPAIGN_MANAGER', 'REPORT_VIEWER'] as const) {
      const u = await makeUser();
      await joinOrg(u.id, role);
      expect((await login(u.email)).res.body).toEqual({ stage: 'MFA_SETUP' });
      // Quien ya estaba dentro cuando lo ascendieron tampoco puede administrar.
      const res = await u.browser.get('/api/org/simulations/campaigns'); // los tres roles pueden verlas
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('MFA_REQUIRED');
    }
  });

  it('no se puede solicitar una empresa sin MFA', async () => {
    const u = await makeUser();
    const res = await u.browser.post('/api/org', { name: 'Sin segundo factor SA', acceptNotice: true });
    expect(res.body).toMatchObject({ code: 'MFA_REQUIRED' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MFA_REQUIRED');
    expect(await prisma.membership.count({ where: { userId: u.id } })).toBe(0);
  });

  it('recuerda por correo activarlo: no el primer día, y luego cada 14 días', async () => {
    const u = await makeUser();
    const off = await makeUser();
    const on = await makeUser();
    await prisma.user.update({ where: { id: off.id }, data: { disabledAt: new Date() } });
    await prisma.user.update({ where: { id: on.id }, data: { mfaEnabled: true } });
    const reminder = app.get(MfaReminderService);
    const run = (days: number) => reminder.run(new Date(Date.now() + days * DAY), u.email.replace(/\d+@.*$/, ''));

    const to = () => mails(u.email, REMINDER).length;
    await run(0);
    expect(to()).toBe(0);
    await run(2);
    expect(to()).toBe(1);
    await run(10);
    expect(to()).toBe(1);
    await run(17);
    expect(to()).toBe(2);
    expect(mails(off.email, REMINDER)).toHaveLength(0);
    expect(mails(on.email, REMINDER)).toHaveLength(0);
  });
});
