import { Routes } from '@angular/router';
import { homeRedirect, stageGuard } from './core/stage.guard';
import { adminGuard } from './core/admin.service';
import { AdminAudit } from './features/admin/admin-audit';
import { AdminOrgs } from './features/admin/admin-orgs';
import { AdminUsers } from './features/admin/admin-users';
import { ForgotPassword } from './features/auth/forgot-password';
import { Login } from './features/auth/login';
import { Register } from './features/auth/register';
import { ResetPassword } from './features/auth/reset-password';
import { VerifyEmail } from './features/auth/verify-email';
import { LessonPage } from './features/training/lesson-page';
import { OrgTraining } from './features/training/org-training';
import { TrainingHome } from './features/training/training-home';
import { TemplatesPage } from './features/simulation/templates-page';
import { OrgHome } from './features/org/org-home';
import { OrgManage } from './features/org/org-manage';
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
  { path: 'org', component: OrgHome, canActivate: [stageGuard('AUTHENTICATED')] },
  { path: 'training', component: TrainingHome, canActivate: [stageGuard('AUTHENTICATED')] },
  { path: 'training/:id', component: LessonPage, canActivate: [stageGuard('AUTHENTICATED')] },
  { path: 'org/training', component: OrgTraining, canActivate: [stageGuard('AUTHENTICATED')] },
  { path: 'org/simulations', component: TemplatesPage, canActivate: [stageGuard('AUTHENTICATED')] },
  { path: 'org/manage', component: OrgManage, canActivate: [stageGuard('AUTHENTICATED')] },
  { path: 'admin', component: AdminUsers, canActivate: [adminGuard] },
  { path: 'admin/orgs', component: AdminOrgs, canActivate: [adminGuard] },
  { path: 'admin/audit', component: AdminAudit, canActivate: [adminGuard] },
  { path: '**', redirectTo: '' },
];
