import { Routes } from '@angular/router';
import { homeRedirect, stageGuard } from './core/stage.guard';
import { adminGuard } from './core/admin.service';
import { memberAreaGuard } from './core/profile';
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
import { CampaignsPage } from './features/simulation/campaigns-page';
import { LearningPage } from './features/simulation/learning-page';
import { Welcome } from './features/welcome/welcome';

export const routes: Routes = [
  { path: '', pathMatch: 'full', canActivate: [homeRedirect], children: [] },
  { path: 'login', component: Login, canActivate: [stageGuard(null)] },
  { path: 'staff/login', component: Login, canActivate: [stageGuard(null)], data: { portal: 'STAFF' } },
  { path: 'register', component: Register, canActivate: [stageGuard(null)] },
  { path: 'forgot-password', component: ForgotPassword, canActivate: [stageGuard(null)] },
  { path: 'reset-password', component: ResetPassword }, // pública: se llega desde el correo
  { path: 'verify-email', component: VerifyEmail }, // pública: se llega desde el correo
  { path: 'mfa/setup', component: MfaSetup, canActivate: [stageGuard('MFA_SETUP', 'AUTHENTICATED')] },
  { path: 'mfa/verify', component: MfaVerify, canActivate: [stageGuard('MFA_PENDING')] },
  { path: 'welcome', component: Welcome, canActivate: [stageGuard('AUTHENTICATED')] },
  { path: 'settings/security', component: SecuritySettings, canActivate: [stageGuard('AUTHENTICATED')] },
  { path: 'org', component: OrgHome, canActivate: [memberAreaGuard] },
  { path: 'training', component: TrainingHome, canActivate: [memberAreaGuard] },
  { path: 'training/:id', component: LessonPage, canActivate: [memberAreaGuard] },
  { path: 'org/training', component: OrgTraining, canActivate: [memberAreaGuard] },
  { path: 'org/simulations', component: TemplatesPage, canActivate: [memberAreaGuard] },
  { path: 'org/simulations/campaigns', component: CampaignsPage, canActivate: [memberAreaGuard] },
  // Públicas: se llega desde un correo de simulación (el enlace secreto es la llave).
  { path: 's/:token', component: LearningPage, data: { kind: 'click' } },
  { path: 'r/:token', component: LearningPage, data: { kind: 'report' } },
  { path: 'org/manage', component: OrgManage, canActivate: [memberAreaGuard] },
  { path: 'admin', component: AdminUsers, canActivate: [adminGuard] },
  { path: 'admin/orgs', component: AdminOrgs, canActivate: [adminGuard] },
  { path: 'admin/audit', component: AdminAudit, canActivate: [adminGuard] },
  { path: '**', redirectTo: '' },
];
