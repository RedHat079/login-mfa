// Uso:  DATABASE_URL=... MFA_ENCRYPTION_KEY=... node dist/cli/check-secrets.js
// Comprueba que la clave abre todos los secretos TOTP de esa base de datos (lo usa ops/restore-drill.sh).
import type { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { checkSecrets } from '../mfa/check-secrets.js';
import { MfaCryptoService } from '../mfa/mfa-crypto.service.js';
import { PrismaClient } from '../generated/prisma/client.js';

const key = process.env.MFA_ENCRYPTION_KEY;
if (!process.env.DATABASE_URL || !key) {
  console.error('Uso: DATABASE_URL=... MFA_ENCRYPTION_KEY=... node dist/cli/check-secrets.js');
  process.exit(2);
}

const crypto = new MfaCryptoService({ getOrThrow: () => key } as unknown as ConfigService);
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
try {
  const { checked, failed } = await checkSecrets(prisma, crypto);
  if (failed > 0) {
    console.error(`FALLO: la clave NO abre ${failed} de ${checked} secretos TOTP. Esta clave no corresponde a esta copia.`);
    process.exitCode = 1;
  } else if (checked === 0) {
    console.log('ADVERTENCIA: no hay secretos TOTP en esta base de datos; no se pudo comprobar la clave.');
  } else {
    console.log(`OK: la clave abre los ${checked} secretos TOTP.`);
  }
} finally {
  await prisma.$disconnect();
}
