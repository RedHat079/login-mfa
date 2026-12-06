import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CsrfGuard } from '../csrf/csrf.guard.js';
import { CsrfCookieMiddleware } from '../csrf/csrf.middleware.js';
import { CsrfService } from '../csrf/csrf.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { UsersController } from '../users/users.controller.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { SessionGuard } from './session.guard.js';

@Module({
  controllers: [AuthController, UsersController],
  providers: [
    AuthService,
    SessionsService,
    CsrfService,
    // Guards globales, en este orden: primero CSRF, luego sesión.
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
  ],
  exports: [SessionsService],
})
export class AuthModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(CsrfCookieMiddleware).forRoutes('*path');
  }
}
