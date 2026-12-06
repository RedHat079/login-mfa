// Configuración del CLI de Prisma (migraciones, generate).
// Carga ../.env con la función nativa de Node (sin dependencia dotenv).
// En Docker no hay archivo: las variables llegan por docker-compose.
import { defineConfig } from 'prisma/config';

try {
  process.loadEnvFile('../.env');
} catch {
  // Sin archivo .env: se usan las variables del entorno.
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env['DATABASE_URL'] },
});
