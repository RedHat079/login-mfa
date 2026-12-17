import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';

export type Role = 'USER' | 'SUPPORT' | 'SECURITY_ADMIN' | 'OWNER';
export const ASSIGNABLE_ROLES: Role[] = ['USER', 'SUPPORT', 'SECURITY_ADMIN'];

export type AdminUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  emailVerified: boolean;
  mfaEnabled: boolean;
  disabled: boolean;
  createdAt: string;
};

export type AuditEvent = {
  id: string;
  type: string;
  outcome: string;
  userId: string | null;
  ip: string | null;
  createdAt: string;
  metadata: Record<string, unknown> | null;
};

export type MfaResetRequest = {
  id: string;
  targetUserId: string;
  targetEmail: string | null;
  targetName: string | null;
  requestedByEmail: string | null;
  requestedByMe: boolean;
  note: string;
  createdAt: string;
  expiresAt: string;
};

export type Page<K extends string, T> = { [P in K]: T[] } & { nextCursor: string | null };

const RANK: Record<Role, number> = { USER: 0, SUPPORT: 1, SECURITY_ADMIN: 2, OWNER: 3 };

/**
 * Qué muestra la interfaz según el rol. Es SOLO una pista para no enseñar botones inútiles:
 * la decisión real la toma siempre el servidor (política IAM), y si esto se manipula la API responde 403.
 */
export function capabilitiesFor(role: Role | null) {
  const rank = role ? RANK[role] : 0;
  return {
    admin: rank >= RANK.SUPPORT,
    audit: rank >= RANK.SECURITY_ADMIN,
    assignRole: rank >= RANK.OWNER,
    mfaReset: rank >= RANK.SECURITY_ADMIN,
    // Soporte VE las empresas y sus planes (para atender a quien escribe)...
    orgs: rank >= RANK.SUPPORT,
    // ...pero aprobar, suspender y cambiar un plan es de Administrador de seguridad para arriba.
    orgDecide: rank >= RANK.SECURITY_ADMIN,
    billing: rank >= RANK.SECURITY_ADMIN,
  };
}

/** ¿Podría este rol actuar sobre ese usuario? (jerarquía estricta; pista visual, el servidor decide). */
export function canActOn(actor: Role | null, actorId: string | null, target: AdminUser): boolean {
  if (!actor || target.id === actorId) return false;
  return RANK[actor] > RANK[target.role];
}

/** El servidor pide confirmar la identidad (modo sudo). */
export function isReauthRequired(e: unknown): boolean {
  return e instanceof HttpErrorResponse && e.status === 403 && e.error?.code === 'REAUTH_REQUIRED';
}

@Injectable({ providedIn: 'root' })
export class AdminService {
  private readonly http = inject(HttpClient);

  me() {
    return firstValueFrom(this.http.get<{ name: string; email: string; role: Role; profile?: { portal: 'MEMBER' | 'STAFF' } }>('/api/users/me'));
  }

  users(query: string, cursor?: string) {
    let params = new HttpParams();
    if (query) params = params.set('query', query);
    if (cursor) params = params.set('cursor', cursor);
    return firstValueFrom(this.http.get<Page<'users', AdminUser>>('/api/admin/users', { params }));
  }

  disable(id: string, reason: string) {
    return firstValueFrom(
      this.http.post<{ closedSessions: number }>(`/api/admin/users/${encodeURIComponent(id)}/disable`, reason ? { reason } : {}),
    );
  }

  enable(id: string) {
    return firstValueFrom(this.http.post(`/api/admin/users/${encodeURIComponent(id)}/enable`, {}));
  }

  revokeSessions(id: string) {
    return firstValueFrom(
      this.http.post<{ closedSessions: number }>(`/api/admin/users/${encodeURIComponent(id)}/revoke-sessions`, {}),
    );
  }

  assignRole(id: string, role: Role) {
    return firstValueFrom(this.http.post(`/api/admin/users/${encodeURIComponent(id)}/role`, { role }));
  }

  requestMfaReset(id: string, note: string) {
    return firstValueFrom(this.http.post(`/api/admin/users/${encodeURIComponent(id)}/mfa-reset`, { note }));
  }

  mfaResets() {
    return firstValueFrom(this.http.get<{ requests: MfaResetRequest[] }>('/api/admin/mfa-resets'));
  }

  approveMfaReset(id: string) {
    return firstValueFrom(this.http.post(`/api/admin/mfa-resets/${encodeURIComponent(id)}/approve`, {}));
  }

  rejectMfaReset(id: string) {
    return firstValueFrom(this.http.post(`/api/admin/mfa-resets/${encodeURIComponent(id)}/reject`, {}));
  }

  audit(filters: { userId?: string; type?: string }, cursor?: string) {
    let params = new HttpParams();
    if (filters.userId) params = params.set('userId', filters.userId);
    if (filters.type) params = params.set('type', filters.type);
    if (cursor) params = params.set('cursor', cursor);
    return firstValueFrom(this.http.get<Page<'events', AuditEvent>>('/api/admin/audit', { params }));
  }
}

/** Comodidad de navegación: quien no administra va a /welcome. NO es seguridad (la API vuelve a decidir). */
export const adminGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const admin = inject(AdminService);
  const router = inject(Router);
  const stage = await auth.refresh();
  if (stage !== 'AUTHENTICATED') return router.parseUrl('/login');
  try {
    // Rol de la plataforma Y sesión abierta por la entrada del equipo (el servidor exige lo mismo).
    const me = await admin.me();
    return capabilitiesFor(me.role).admin && me.profile?.portal === 'STAFF' ? true : router.parseUrl('/welcome');
  } catch {
    return router.parseUrl('/welcome');
  }
};
