import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Role } from './admin.service';
import { AuthService } from './auth.service';
import { OrgRole, OrgStatus } from './org.service';

export type ProfileKind = 'STAFF' | 'ORG_MANAGER' | 'EMPLOYEE' | 'PERSONAL';
export type SignupIntent = 'PERSONAL' | 'ORGANIZATION' | 'INVITED';
export type Portal = 'MEMBER' | 'STAFF';

export type Profile = {
  kind: ProfileKind;
  portal: Portal;
  signupIntent: SignupIntent;
  pendingInvitations: number;
  org: { name: string; status: OrgStatus; role: OrgRole; permissions: string[]; noticeCurrent: boolean } | null;
};
export type Me = { name: string; email: string; role: Role; mfaEnabled: boolean; profile: Profile };

export const PROFILE_LABEL: Record<ProfileKind, string> = {
  STAFF: 'Equipo de la plataforma',
  ORG_MANAGER: 'Empresa',
  EMPLOYEE: 'Empleado',
  PERSONAL: 'Cuenta personal',
};

export const INTENT_OPTIONS: { value: SignupIntent; title: string; text: string }[] = [
  { value: 'PERSONAL', title: 'Para mí', text: 'Quiero aprender a reconocer el phishing por mi cuenta.' },
  { value: 'ORGANIZATION', title: 'Para mi empresa', text: 'Quiero registrar mi empresa y entrenar a mi equipo. La plataforma revisa cada empresa antes de activarla.' },
  { value: 'INVITED', title: 'Me invitó mi empresa', text: 'Mi empresa ya usa la plataforma. Regístrate con tu correo del trabajo: la invitación aparecerá al entrar.' },
];

export type MenuItem = { link: string; label: string };

/**
 * Qué ofrece la pantalla de inicio a cada perfil. Es solo comodidad: el servidor decide en cada petición,
 * y además cada entrada (miembros o equipo) solo llega a su propia área.
 */
export function menuFor(p: Profile): MenuItem[] {
  const security: MenuItem = { link: '/settings/security', label: '🔒 Seguridad de la cuenta' };
  if (p.kind === 'STAFF') return [{ link: '/admin', label: '🛠 Administración de la plataforma' }, security];

  const items: MenuItem[] = [{ link: '/training', label: '🎓 Mis lecciones' }];
  if (p.kind === 'ORG_MANAGER' && p.org) {
    const active = p.org.status === 'ACTIVE';
    const can = (perm: string) => p.org!.permissions.includes(perm);
    items.push({ link: '/org', label: '🏢 Mi organización' });
    if (can('myorg:update') || can('member:read') || can('domain:read')) items.push({ link: '/org/manage', label: '⚙ Administrar la organización' });
    if (can('training:report') && p.org.status !== 'PENDING') items.push({ link: '/org/training', label: '📊 Capacitación de la organización' });
    if (can('template:read') && active) items.push({ link: '/org/simulations', label: '✉ Plantillas de simulación' });
    if (can('campaign:read') && p.org.status !== 'PENDING') items.push({ link: '/org/simulations/campaigns', label: '🎯 Campañas de simulación' });
  } else if (p.kind === 'EMPLOYEE') {
    items.push({ link: '/org', label: '🏢 Mi organización (aviso y salir)' });
  } else if (p.pendingInvitations > 0 || p.signupIntent !== 'PERSONAL') {
    items.push({ link: '/org', label: p.pendingInvitations > 0 ? '📨 Ver mis invitaciones' : '🏢 Registrar mi empresa' });
  }
  items.push(security);
  return items;
}

@Injectable({ providedIn: 'root' })
export class ProfileService {
  private readonly http = inject(HttpClient);
  me() {
    return firstValueFrom(this.http.get<Me>('/api/users/me'));
  }
}

/**
 * Área de miembros (capacitación, organización): sesión completa y NO del equipo. Al equipo lo manda a su inicio.
 * Comodidad, no seguridad: el servidor rechaza igualmente las sesiones de la otra entrada.
 */
export const memberAreaGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const profiles = inject(ProfileService);
  const router = inject(Router);
  if ((await auth.refresh()) !== 'AUTHENTICATED') return router.parseUrl('/login');
  try {
    return (await profiles.me()).profile.kind === 'STAFF' ? router.parseUrl('/welcome') : true;
  } catch {
    return router.parseUrl('/login');
  }
};
