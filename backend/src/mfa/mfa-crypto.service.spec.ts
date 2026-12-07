import type { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { MfaCryptoService } from './mfa-crypto.service.js';

function createService(key = randomBytes(32).toString('base64')) {
  return new MfaCryptoService({ getOrThrow: () => key } as unknown as ConfigService);
}

describe('MfaCryptoService (AES-256-GCM)', () => {
  const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

  it('cifra y descifra el secreto', () => {
    const service = createService();
    const encrypted = service.encrypt(secret, 'user-1');
    expect(encrypted).toMatch(/^v1\./);
    expect(encrypted).not.toContain(secret);
    expect(service.decrypt(encrypted, 'user-1')).toBe(secret);
  });

  it('el mismo secreto cifrado dos veces da resultados distintos (IV aleatorio)', () => {
    const service = createService();
    expect(service.encrypt(secret, 'user-1')).not.toBe(service.encrypt(secret, 'user-1'));
  });

  it('falla si alguien altera el texto cifrado (GCM autentica)', () => {
    const service = createService();
    const [v, iv, tag, ct] = service.encrypt(secret, 'user-1').split('.');
    const tampered = Buffer.from(ct, 'base64url');
    tampered[0] ^= 0xff;
    expect(() => service.decrypt([v, iv, tag, tampered.toString('base64url')].join('.'), 'user-1')).toThrow();
  });

  it('falla si el secreto cifrado se copia a otro usuario (AAD = id del usuario)', () => {
    const service = createService();
    const encrypted = service.encrypt(secret, 'user-1');
    expect(() => service.decrypt(encrypted, 'user-2')).toThrow();
  });

  it('falla con otra clave (robar solo la base de datos no basta)', () => {
    const encrypted = createService().encrypt(secret, 'user-1');
    expect(() => createService().decrypt(encrypted, 'user-1')).toThrow();
  });
});
