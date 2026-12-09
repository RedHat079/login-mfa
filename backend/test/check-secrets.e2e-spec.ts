import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { generate } from 'otplib';
import { checkSecrets } from '../src/mfa/check-secrets.js';
import { MfaCryptoService } from '../src/mfa/mfa-crypto.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { FakeBrowser, createTestApp, signUpVerified, testEmails } from './helpers.js';

// Requiere la base de datos corriendo:  docker compose up -d db
describe('Comprobación clave ↔ copia (check-secrets) (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const emails = testEmails('secrets');
  const password = 'clave-de-prueba-segura-123';
  const email = emails.next();
  let userId: string;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const browser = new FakeBrowser(app);
    await signUpVerified(app, browser, { name: 'Ana Copias', email, password });
    const secret: string = (await browser.post('/api/auth/mfa/setup')).body.manualKey;
    expect((await browser.post('/api/auth/mfa/enable', { code: await generate({ secret }) })).status).toBe(200);
    userId = (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
  });

  afterAll(async () => {
    await prisma.auditEvent.deleteMany({ where: { userId } });
    await prisma.loginAttempt.deleteMany({ where: { emailHash: createHash('sha256').update(email).digest('hex') } });
    await prisma.user.deleteMany({ where: emails.cleanupFilter });
    await app.close();
  });

  const cryptoWith = (key: Buffer) => new MfaCryptoService({ getOrThrow: () => key.toString('base64') } as unknown as ConfigService);

  it('con la clave correcta abre el secreto de la cuenta', async () => {
    // La clave real es la de la app que acaba de cifrarlo.
    const real = app.get(MfaCryptoService);
    expect(await checkSecrets(prisma, real, [userId])).toEqual({ checked: 1, failed: 0 });
  });

  it('con una clave que no corresponde, FALLA (esa copia no serviría para nadie)', async () => {
    expect(await checkSecrets(prisma, cryptoWith(randomBytes(32)), [userId])).toEqual({ checked: 1, failed: 1 });
  });

  it('si alguien altera el secreto cifrado en la base, falla (GCM autentica)', async () => {
    const row = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const [v, iv, tag, ct] = row.mfaSecretEnc!.split('.');
    const flipped = ct.slice(0, -2) + (ct.endsWith('AA') ? 'BB' : 'AA');
    await prisma.user.update({ where: { id: userId }, data: { mfaSecretEnc: [v, iv, tag, flipped].join('.') } });
    expect(await checkSecrets(prisma, app.get(MfaCryptoService), [userId])).toEqual({ checked: 1, failed: 1 });
    await prisma.user.update({ where: { id: userId }, data: { mfaSecretEnc: row.mfaSecretEnc } });
  });

  it('un secreto copiado a OTRA cuenta no abre (el cifrado está atado a su dueño)', async () => {
    const crypto = app.get(MfaCryptoService);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(() => crypto.decrypt(row.mfaSecretEnc!, '00000000-0000-4000-8000-000000000000')).toThrow();
  });
});
