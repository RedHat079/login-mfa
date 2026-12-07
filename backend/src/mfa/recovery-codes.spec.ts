import { RECOVERY_CODE_COUNT, generateRecoveryCodes, hashRecoveryCode } from './recovery-codes.js';

describe('Códigos de recuperación', () => {
  it(`genera ${RECOVERY_CODE_COUNT} códigos únicos con formato XXXX-XXXX-XXXX-XXXX`, () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const code of codes) {
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    }
  });

  it('el hash ignora mayúsculas, espacios y guiones, y corrige O→0 e I/L→1', () => {
    const hash = hashRecoveryCode('AB01-CD1E-FGH0-JK11');
    expect(hashRecoveryCode('ab01 cd1e fgh0 jk11')).toBe(hash);
    expect(hashRecoveryCode('ABO1-CDIE-FGHO-JKLI')).toBe(hash);
  });

  it('códigos distintos dan hashes distintos', () => {
    const [a, b] = generateRecoveryCodes();
    expect(hashRecoveryCode(a)).not.toBe(hashRecoveryCode(b));
  });
});
