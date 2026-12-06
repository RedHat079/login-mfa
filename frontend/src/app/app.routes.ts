import { Routes } from '@angular/router';
import { homeRedirect, stageGuard } from './core/stage.guard';
import { Login } from './features/auth/login';
import { Register } from './features/auth/register';
import { MfaPlaceholder } from './features/mfa/mfa-placeholder';
import { Welcome } from './features/welcome/welcome';

export const routes: Routes = [
  { path: '', pathMatch: 'full', canActivate: [homeRedirect], children: [] },
  { path: 'login', component: Login, canActivate: [stageGuard(null)] },
  { path: 'register', component: Register, canActivate: [stageGuard(null)] },
  {
    path: 'mfa/setup',
    component: MfaPlaceholder,
    canActivate: [stageGuard('MFA_SETUP')],
    data: { title: 'Configurar MFA' },
  },
  {
    path: 'mfa/verify',
    component: MfaPlaceholder,
    canActivate: [stageGuard('MFA_PENDING')],
    data: { title: 'Verificar código' },
  },
  { path: 'welcome', component: Welcome, canActivate: [stageGuard('AUTHENTICATED')] },
  { path: '**', redirectTo: '' },
];
