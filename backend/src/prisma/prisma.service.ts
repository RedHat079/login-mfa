import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { privilegeProblems, type RoleAttributes } from './privileges.js';

// Un único cliente de base de datos para toda la app (Nest lo inyecta donde se pida).
// Prisma 7 se conecta a PostgreSQL a través del driver "pg" (adapter).
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor(private readonly config: ConfigService) {
    super({
      adapter: new PrismaPg({ connectionString: config.getOrThrow<string>('DATABASE_URL') }),
    });
  }

  /**
   * En producción la app se niega a arrancar con un rol de base de datos demasiado poderoso (superusuario,
   * crear roles...). Es una red de seguridad contra una mala configuración: la defensa real es el rol de
   * privilegios mínimos (ops/db/init.sql). En desarrollo y tests solo avisa, porque ahí se usa el superusuario.
   */
  async onModuleInit() {
    const [role] = await this.$queryRaw<RoleAttributes[]>`
      SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication FROM pg_roles WHERE rolname = current_user`;
    const problems = role ? privilegeProblems(role) : ['no se pudo comprobar el rol'];
    if (problems.length === 0) return;
    const message = `El rol de base de datos "${role?.rolname}" es demasiado poderoso: ${problems.join(', ')}. Usa un rol de privilegios mínimos (ops/db/init.sql).`;
    if (this.config.get('NODE_ENV') === 'production') throw new Error(message);
    if (this.config.get('NODE_ENV') !== 'test') this.logger.warn(message);
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
