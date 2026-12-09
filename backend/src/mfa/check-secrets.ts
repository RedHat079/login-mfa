import type { PrismaClient } from '../generated/prisma/client.js';
import type { MfaCryptoService } from './mfa-crypto.service.js';

type Db = Pick<PrismaClient, 'user'>;

/**
 * Comprueba que la clave de cifrado abre los secretos TOTP guardados en la base de datos. Sirve para el
 * simulacro de restauración: una copia de la base sin SU clave no vale nada (nadie podría generar códigos),
 * y una clave que no corresponde a esa copia tampoco. Solo cuenta; nunca muestra secretos ni correos.
 */
export async function checkSecrets(db: Db, crypto: Pick<MfaCryptoService, 'decrypt'>, userIds?: string[]): Promise<{ checked: number; failed: number }> {
  const users = await db.user.findMany({
    where: { ...(userIds && { id: { in: userIds } }), OR: [{ mfaSecretEnc: { not: null } }, { mfaPendingSecretEnc: { not: null } }] },
    select: { id: true, mfaSecretEnc: true, mfaPendingSecretEnc: true },
  });
  let checked = 0;
  let failed = 0;
  for (const user of users) {
    for (const payload of [user.mfaSecretEnc, user.mfaPendingSecretEnc]) {
      if (!payload) continue;
      checked++;
      try {
        crypto.decrypt(payload, user.id);
      } catch {
        failed++;
      }
    }
  }
  return { checked, failed };
}
