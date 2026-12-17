import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AccountController } from '../account/account.controller.js';
import { MfaResetService } from '../admin/mfa-reset.service.js';
import { AdminController } from '../admin/admin.controller.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { SudoGuard } from '../account/sudo.guard.js';
import { CsrfGuard } from '../csrf/csrf.guard.js';
import { CsrfCookieMiddleware } from '../csrf/csrf.middleware.js';
import { CsrfService } from '../csrf/csrf.service.js';
import { DomainVerifier } from '../org/domain-verifier.js';
import { OrgAdminController } from '../org/org-admin.controller.js';
import { OrgAuthzService } from '../org/org-authz.service.js';
import { OrgController } from '../org/org.controller.js';
import { OrgPlatformService } from '../org/org-platform.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { SubscriptionsService } from '../billing/subscriptions.service.js';
import { PlansController } from '../billing/plans.controller.js';
import { OrgService } from '../org/org.service.js';
import { CampaignsController } from '../simulation/campaigns/campaigns.controller.js';
import { CampaignsService } from '../simulation/campaigns/campaigns.service.js';
import { PublicSimulationController } from '../simulation/campaigns/public.controller.js';
import { PublicSimulationService } from '../simulation/campaigns/public.service.js';
import { CampaignSenderService } from '../simulation/campaigns/sender.service.js';
import { SimulationController } from '../simulation/simulation.controller.js';
import { SimulationTemplatesService } from '../simulation/simulation-templates.service.js';
import { OrgTrainingController } from '../training/org-training.controller.js';
import { OrgTrainingService } from '../training/org-training.service.js';
import { TrainingController } from '../training/training.controller.js';
import { TrainingService } from '../training/training.service.js';
import { MfaCryptoService } from '../mfa/mfa-crypto.service.js';
import { MfaController } from '../mfa/mfa.controller.js';
import { MfaService } from '../mfa/mfa.service.js';
import { DevicesService } from '../sessions/devices.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { UsersController } from '../users/users.controller.js';
import { AuthController } from './auth.controller.js';
import { MfaReminderService } from './mfa-reminder.service.js';
import { CleanupService } from './cleanup.service.js';
import { EmailTokenService } from './email-token.service.js';
import { PasswordResetService } from './password-reset.service.js';
import { AuthService } from './auth.service.js';
import { LoginAttemptsService } from './login-attempts.service.js';
import { SessionGuard } from './session.guard.js';
import { AccountDataService } from '../account/account-data.service.js';

@Module({
  controllers: [AuthController, MfaController, UsersController, AccountController, AdminController, OrgController, OrgAdminController, PlansController, TrainingController, OrgTrainingController, SimulationController, CampaignsController, PublicSimulationController],
  providers: [
    AuthService,
    AccountDataService,
    LoginAttemptsService,
    SessionsService,
    DevicesService,
    CleanupService,
    MfaReminderService,
    EmailTokenService,
    PasswordResetService,
    CsrfService,
    MfaService,
    MfaCryptoService,
    SudoGuard,
    AuthzService,
    MfaResetService,
    OrgService,
    TrainingService,
    OrgTrainingService,
    SimulationTemplatesService,
    CampaignsService,
    CampaignSenderService,
    PublicSimulationService,
    OrgPlatformService,
    OrgAuthzService,
    EntitlementsService,
    SubscriptionsService,
    DomainVerifier,
    // Guards globales, en este orden: rate limit, CSRF, sesión, permisos.
    // El rate limit va primero: frena incluso peticiones que luego serían rechazadas.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
  ],
  exports: [SessionsService],
})
export class AuthModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(CsrfCookieMiddleware).forRoutes('*path');
  }
}
