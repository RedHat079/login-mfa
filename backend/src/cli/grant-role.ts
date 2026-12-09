// Uso:  node dist/cli/grant-role.js <correo> <ROL>
//   docker compose exec backend node dist/cli/grant-role.js yo@ejemplo.com OWNER
// Lee DATABASE_URL del entorno (en Docker ya está definida).
import { PrismaPg } from '@prisma/adapter-pg';
import { grantRole } from '../authz/grant-role.js';
import { PrismaClient } from '../generated/prisma/client.js';

const [email, role] = process.argv.slice(2);
if (!email || !role || !process.env.DATABASE_URL) {
  console.error('Uso: DATABASE_URL=... node dist/cli/grant-role.js <correo> <USER|SUPPORT|SECURITY_ADMIN|OWNER>');
  process.exit(2);
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
try {
  const result = await grantRole(prisma, email, role);
  console.log(`${result.email}: ${result.from} → ${result.to}`);
} catch (error) {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
