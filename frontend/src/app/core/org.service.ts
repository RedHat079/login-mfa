import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export type OrgRole = 'ORG_ADMIN' | 'CAMPAIGN_MANAGER' | 'REPORT_VIEWER' | 'EMPLOYEE';
export type OrgStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED';
export type Visibility = 'AGGREGATE' | 'NAMED';

export const ORG_ROLES: OrgRole[] = ['ORG_ADMIN', 'CAMPAIGN_MANAGER', 'REPORT_VIEWER', 'EMPLOYEE'];

export const ROLE_LABEL: Record<OrgRole, string> = {
  ORG_ADMIN: 'Administrador',
  CAMPAIGN_MANAGER: 'Gestor de campañas',
  REPORT_VIEWER: 'Lector de reportes',
  EMPLOYEE: 'Empleado',
};

export const STATUS_LABEL: Record<OrgStatus, string> = {
  PENDING: 'Pendiente de aprobación',
  ACTIVE: 'Activa',
  SUSPENDED: 'Suspendida',
};

export type OrgInvitationView = { id: string; orgName: string; role: OrgRole; expiresAt: string; notice: string[] };

export type OrgOverview = {
  membership: { role: OrgRole; permissions: string[]; noticeCurrent: boolean } | null;
  org: { name: string; status: OrgStatus; resultsVisibility: Visibility; notice: string[] } | null;
  invitations: OrgInvitationView[];
};

export type OrgDomainView = {
  id: string;
  domain: string;
  verified: boolean;
  verifiedAt: string | null;
  record: { host: string; type: 'TXT'; value: string } | null;
};

export type OrgMemberView = { id: string; name: string; email: string; role: OrgRole; noticeCurrent: boolean; joinedAt: string; you: boolean };
export type OrgPendingInvite = { id: string; email: string; role: OrgRole; expiresAt: string };
export type OrgAuditEntry = { id: string; createdAt: string; type: string; outcome: string; actor: string; metadata: Record<string, unknown> | null };

export type PlatformOrg = {
  id: string;
  name: string;
  status: OrgStatus;
  createdAt: string;
  decidedAt: string | null;
  requestedBy: { id: string; name: string; email: string } | null;
  memberCount: number;
  domains: { domain: string; verified: boolean }[];
};

/**
 * ¿Concede el servidor este permiso a este rol? La lista de permisos viene del servidor (es la tabla
 * de org-policy.ts), así que no hay una segunda copia que se pueda desincronizar. Sigue siendo solo una
 * pista para no enseñar botones inútiles: la decisión real la toma siempre el servidor.
 */
export const can = (overview: OrgOverview | null, permission: string): boolean => !!overview?.membership?.permissions.includes(permission);

/**
 * El aviso que ve quien solicita una organización, ANTES de que exista. Es un espejo del texto del servidor
 * (backend/src/org/notice.ts); una vez creada, la pantalla muestra siempre el texto que devuelve el servidor.
 */
export function noticeFor(orgName: string, visibility: Visibility = 'AGGREGATE'): string[] {
  return [
    `${orgName || 'Tu organización'} realiza entrenamiento contra el phishing.`,
    'Puede enviarte correos de simulación a esta dirección y registrar si los abres, haces clic o los reportas.',
    'Nunca se guardan las contraseñas ni los datos que escribas en una simulación.',
    visibility === 'NAMED' ? 'Tu organización verá los resultados con tu nombre.' : 'Tu organización verá solo totales agregados, sin tu nombre.',
    'Puedes salir de la organización cuando quieras desde Mi organización.',
  ];
}

/** Llamadas a la API de organizaciones. */
@Injectable({ providedIn: 'root' })
export class OrgService {
  private readonly http = inject(HttpClient);

  overview() {
    return firstValueFrom(this.http.get<OrgOverview>('/api/org'));
  }
  create(name: string) {
    return firstValueFrom(this.http.post('/api/org', { name, acceptNotice: true }));
  }
  settings(changes: { name?: string; resultsVisibility?: Visibility }) {
    return firstValueFrom(this.http.post<{ noticeRevisionBumped: boolean }>('/api/org/settings', changes));
  }
  cancel() {
    return firstValueFrom(this.http.post('/api/org/cancel', {}));
  }
  acceptNotice() {
    return firstValueFrom(this.http.post('/api/org/notice/accept', {}));
  }
  leave() {
    return firstValueFrom(this.http.post('/api/org/leave', {}));
  }

  domains() {
    return firstValueFrom(this.http.get<OrgDomainView[]>('/api/org/domains'));
  }
  addDomain(domain: string) {
    return firstValueFrom(this.http.post<OrgDomainView>('/api/org/domains', { domain }));
  }
  verifyDomain(id: string) {
    return firstValueFrom(this.http.post<{ verified: boolean }>(`/api/org/domains/${encodeURIComponent(id)}/verify`, {}));
  }
  removeDomain(id: string) {
    return firstValueFrom(this.http.delete(`/api/org/domains/${encodeURIComponent(id)}`));
  }

  members() {
    return firstValueFrom(this.http.get<{ members: OrgMemberView[]; invitations: OrgPendingInvite[] }>('/api/org/members'));
  }
  invite(email: string, role: OrgRole) {
    return firstValueFrom(this.http.post<OrgPendingInvite>('/api/org/members/invite', { email, role }));
  }
  changeRole(memberId: string, role: OrgRole) {
    return firstValueFrom(this.http.post(`/api/org/members/${encodeURIComponent(memberId)}/role`, { role }));
  }
  removeMember(memberId: string) {
    return firstValueFrom(this.http.delete(`/api/org/members/${encodeURIComponent(memberId)}`));
  }
  revokeInvitation(id: string) {
    return firstValueFrom(this.http.delete(`/api/org/invitations/${encodeURIComponent(id)}`));
  }
  acceptInvitation(id: string) {
    return firstValueFrom(this.http.post(`/api/org/my-invitations/${encodeURIComponent(id)}/accept`, { acceptNotice: true }));
  }
  declineInvitation(id: string) {
    return firstValueFrom(this.http.post(`/api/org/my-invitations/${encodeURIComponent(id)}/decline`, {}));
  }

  audit(before?: string) {
    const params = before ? new HttpParams().set('before', before) : undefined;
    return firstValueFrom(this.http.get<OrgAuditEntry[]>('/api/org/audit', { params }));
  }

  // Plataforma
  platformOrgs(status?: OrgStatus) {
    const params = status ? new HttpParams().set('status', status) : undefined;
    return firstValueFrom(this.http.get<PlatformOrg[]>('/api/admin/orgs', { params }));
  }
  approveOrg(id: string) {
    return firstValueFrom(this.http.post(`/api/admin/orgs/${encodeURIComponent(id)}/approve`, {}));
  }
  rejectOrg(id: string, reason?: string) {
    return firstValueFrom(this.http.post(`/api/admin/orgs/${encodeURIComponent(id)}/reject`, reason ? { reason } : {}));
  }
  suspendOrg(id: string, reason?: string) {
    return firstValueFrom(this.http.post(`/api/admin/orgs/${encodeURIComponent(id)}/suspend`, reason ? { reason } : {}));
  }
  reactivateOrg(id: string) {
    return firstValueFrom(this.http.post(`/api/admin/orgs/${encodeURIComponent(id)}/reactivate`, {}));
  }
}
