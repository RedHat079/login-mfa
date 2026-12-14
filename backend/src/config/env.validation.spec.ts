import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.validation.js';

const KEY32 = Buffer.alloc(32, 7).toString('base64');
const ok = (over: Record<string, unknown> = {}) => ({
  DATABASE_URL: 'postgresql://x',
  FRONTEND_ORIGIN: 'https://app.example.org',
  SESSION_SECRET: KEY32,
  MFA_ENCRYPTION_KEY: KEY32,
  SMTP_HOST: 'smtp.example.org',
  SMTP_PORT: '587',
  MAIL_FROM: 'a@example.org',
  ...over,
});

describe('validateEnv: FRONTEND_ORIGIN y simulaciones', () => {
  it('acepta https y http solo hacia localhost', () => {
    for (const origin of ['https://app.example.org', 'http://localhost:8080', 'http://127.0.0.1:8080']) expect(() => validateEnv(ok({ FRONTEND_ORIGIN: origin }))).not.toThrow();
  });
  it.each(['http://app.example.org', 'ftp://app.example.org', 'no es una dirección', 'https://user:pass@app.example.org'])('rechaza "%s"', (origin) => {
    expect(() => validateEnv(ok({ FRONTEND_ORIGIN: origin }))).toThrow(/FRONTEND_ORIGIN/);
  });
  it('SIMULATIONS_ENABLED solo admite true o false', () => {
    for (const v of [undefined, 'true', 'false']) expect(() => validateEnv(ok({ SIMULATIONS_ENABLED: v }))).not.toThrow();
    for (const v of ['1', 'no', 'TRUE', '']) expect(() => validateEnv(ok({ SIMULATIONS_ENABLED: v }))).toThrow(/SIMULATIONS_ENABLED/);
  });
  it('SIMULATIONS_DAILY_CAP: entero de 1 a 500', () => {
    for (const v of [undefined, '1', '250', '500']) expect(() => validateEnv(ok({ SIMULATIONS_DAILY_CAP: v }))).not.toThrow();
    for (const v of ['0', '501', '-1', '1.5', 'mucho', '', '0500']) expect(() => validateEnv(ok({ SIMULATIONS_DAILY_CAP: v }))).toThrow(/SIMULATIONS_DAILY_CAP/);
  });
});
