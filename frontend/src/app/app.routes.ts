import { Routes } from '@angular/router';
import { homeRedirect, stageGuard } from './core/stage.guard';
import { Login } from './features/auth/login';
import { Register } from './features/auth/register';
import { MfaSetup } from './features/mfa/mfa-setup';
import { MfaVerify } from './features/mfa/mfa-verify';
import { Welcome } from './features/welcome/welcome';

export const routes: Routes = [
  { path: '', pathMatch: 'full', canActivate: [homeRedirect], children: [] },
  { path: 'login', component: Login, canActivate: [stageGuard(null)] },
  { path: 'register', component: Register, canActivate: [stageGuard(null)] },
  { path: 'mfa/setup', component: MfaSetup, canActivate: [stageGuard('MFA_SETUP')] },
  { path: 'mfa/verify', component: MfaVerify, canActivate: [stageGuard('MFA_PENDING')] },
  { path: 'welcome', component: Welcome, canActivate: [stageGuard('AUTHENTICATED')] },
  { path: '**', redirectTo: '' },
];
