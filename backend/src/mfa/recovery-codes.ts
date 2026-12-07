import { createHash, randomBytes } from 'node:crypto';

// Alfabeto Crockford Base32: 32 símbolos (5 bits cada uno), sin I, L, O ni U,
// que se confunden con 1, 1, 0 y V al copiarlos a mano.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LENGTH = 16; // 16 × 5 bits = 80 bits de entropía

export const RECOVERY_CODE_COUNT = 10;

/** Un código con formato XXXX-XXXX-XXXX-XXXX. */
function generateOne(): string {
  // 256 es múltiplo de 32: "byte % 32" no introduce sesgo, cada símbolo es igual de probable.
  const chars = [...randomBytes(LENGTH)].map((byte) => ALPHABET[byte % 32]);
  return chars.join('').match(/.{4}/g)!.join('-');
}

export function generateRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, generateOne);
}

/**
 * Acepta minúsculas, espacios y guiones, y corrige confusiones típicas (regla Crockford):
 * O → 0, I y L → 1. Así "abcd-efgh-..." o "ABCD EFGH ..." valen igual.
 */
export function normalizeRecoveryCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/[^0-9A-Z]/g, '');
}

/**
 * Los códigos se guardan como SHA-256, no con argon2.
 * Un hash LENTO (argon2) existe para compensar contraseñas débiles, que se pueden adivinar.
 * Estos códigos tienen 80 bits aleatorios: probar 2^80 combinaciones es inviable
 * incluso con un hash rápido. Y el hash rápido permite buscarlos directamente en la BD.
 */
export function hashRecoveryCode(code: string): string {
  return createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex');
}
