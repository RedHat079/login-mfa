import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { validateEnv } from './config/env.validation.js';
import { HealthController } from './health/health.controller.js';
import { MailModule } from './mail/mail.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { RATE_LIMITS } from './security/rate-limits.js';

@Module({
  imports: [
    // Lee ../.env en desarrollo local; en Docker las variables vienen de docker-compose.
    ConfigModule.forRoot({ isGlobal: true, envFilePath: '../.env', validate: validateEnv }),
    // Rate limiting en memoria (una instancia). Con varias instancias se usaría Redis.
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ...RATE_LIMITS.global }],
      errorMessage: 'Demasiadas solicitudes. Espera un momento e inténtalo de nuevo.',
      ipv6SubnetPrefix: 64, // IPv6: cuenta toda la subred /64 como un solo cliente
    }),
    PrismaModule,
    AuditModule,
    MailModule,
    AuthModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
