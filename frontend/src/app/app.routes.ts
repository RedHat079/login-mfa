import { Routes } from '@angular/router';
import { homeRedirect, stageGuard } from './core/stage.guard';
import { ForgotPassword } from './features/auth/forgot-password';
import { Login } from './features/auth/login';
import { Register } from './features/auth/register';
import { ResetPassword } from './features/auth/reset-password';
import { VerifyEmail } from './features/auth/verify-email';
import { MfaSetup } from './features/mfa/mfa-setup';
import { MfaVerify } from './features/mfa/mfa-verify';
import { SecuritySettings } from './features/settings/security-settings';
import { Welcome } from './features/welcome/welcome';

export const routes: Routes = [
  { path: '', pathMatch: 'full', canActivate: [homeRedirect], children: [] },
  { path: 'login', component: Login, canActivate: [stageGuard(null)] },
  { path: 'register', component: Register, canActivate: [stageGuard(null)] },
  { path: 'forgot-password', component: ForgotPassword, canActivate: [stageGuard(null)] },
  { path: 'reset-password', component: ResetPassword }, // pública: se llega desde el correo
  { path: 'verify-email', component: VerifyEmail }, // pública: se llega desde el correo
  { path: 'mfa/setup', component: MfaSetup, canActivate: [stageGuard('MFA_SETUP')] },
  { path: 'mfa/verify', component: MfaVerify, canActivate: [stageGuard('MFA_PENDING')] },
  { path: 'welcome', component: Welcome, canActivate: [stageGuard('AUTHENTICATED')] },
  { path: 'settings/security', component: SecuritySettings, canActivate: [stageGuard('AUTHENTICATED')] },
  { path: '**', redirectTo: '' },
];
