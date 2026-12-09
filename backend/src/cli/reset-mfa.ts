// Uso:  node dist/cli/reset-mfa.js <correo>
//   docker compose exec backend node dist/cli/reset-mfa.js yo@ejemplo.com
// Salida de emergencia si un OWNER pierde su MFA. Lee DATABASE_URL del entorno (en Docker ya está definida).
import { PrismaPg } from '@prisma/adapter-pg';
import { resetMfa } from '../authz/reset-mfa.js';
import { PrismaClient } from '../generated/prisma/client.js';

const [email] = process.argv.slice(2);
if (!email || !process.env.DATABASE_URL) {
  console.error('Uso: DATABASE_URL=... node dist/cli/reset-mfa.js <correo>');
  process.exit(2);
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
try {
  const result = await resetMfa(prisma, email);
  console.log(`${result.email}: MFA restablecido, ${result.closedSessions} sesiones cerradas. Configurará el MFA de nuevo al iniciar sesión.`);
} catch (error) {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
