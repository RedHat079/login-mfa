import type { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { randomBytes } from 'node:crypto';
import { CsrfService } from './csrf.service.js';

function createService(secret = randomBytes(32).toString('base64')) {
  const config = { getOrThrow: () => secret } as unknown as ConfigService;
  return new CsrfService(config);
}

function issueToken(service: CsrfService): string {
  const res = { cookie: vi.fn() } as unknown as Response;
  return service.issue(res);
}

describe('CsrfService', () => {
  it('acepta cuando el header es idéntico a la cookie firmada', () => {
    const service = createService();
    const token = issueToken(service);
    expect(service.matches(token, token)).toBe(true);
  });

  it('rechaza si falta el header o es distinto', () => {
    const service = createService();
    const token = issueToken(service);
    expect(service.matches(token, undefined)).toBe(false);
    expect(service.matches(token, issueToken(service))).toBe(false);
  });

  it('rechaza un token inventado (firma incorrecta)', () => {
    const service = createService();
    const forged = 'valor-del-atacante.firma-falsa';
    expect(service.matches(forged, forged)).toBe(false);
  });

  it('rechaza un token firmado con otro secreto', () => {
    const tokenFromOtherServer = issueToken(createService());
    expect(createService().matches(tokenFromOtherServer, tokenFromOtherServer)).toBe(false);
  });
});
