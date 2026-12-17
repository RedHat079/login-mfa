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

// ───────────── Planes y suscripción ─────────────

export type SubscriptionStatus = 'TRIALING' | 'ACTIVE' | 'GRACE' | 'SUSPENDED' | 'CANCELLED';

export const SUB_STATUS_LABEL: Record<SubscriptionStatus, string> = {
  TRIALING: 'En prueba',
  ACTIVE: 'Al día',
  GRACE: 'Vencida (margen de gracia)',
  SUSPENDED: 'Suspendida por falta de pago',
  CANCELLED: 'Dada de baja',
};

/** Importe en centavos, tal como lo enseña la pantalla: 100 → $1.00 */
export const usd = (cents: number): string => `$${(cents / 100).toFixed(2)}`;

/** El plan de MI empresa, de solo lectura (lo ve su administrador). */
export type OrgPlanView = {
  planCode: string;
  planName: string;
  status: SubscriptionStatus;
  priceCentsPerSeat: number;
  minChargeCents: number;
  currency: string;
  seatsPurchased: number;
  seatsUsed: number;
  seatsLimit: number;
  seatsAvailable: number;
  seatsFull: boolean;
  startedAt: string;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  campaignsPerMonth: number | null;
  campaignsUsed: number;
  periodStart: string;
  features: Record<string, boolean>;
};

/** Un plan del catálogo (panel de la plataforma). */
export type PlanView = {
  code: string;
  name: string;
  priceCentsPerSeat: number;
  minSeats: number;
  minChargeCents: number;
  maxSeats: number | null;
  seatOveragePercent: number;
  campaignsPerMonth: number | null;
  trialDays: number | null;
  sellable: boolean;
  features: Record<string, boolean>;
};

export type SubscriptionChange = {
  planCode?: string;
  seatsPurchased?: number;
  status?: SubscriptionStatus;
  trialEndsAt?: string | null;
  currentPeriodEnd?: string | null;
  note?: string;
};

export type SubscriptionHistoryEntry = {
  id: string;
  createdAt: string;
  action: string;
  actor: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};

/** El titular de cada registro del historial, en español. */
export const SUB_ACTION_LABEL: Record<string, string> = {
  TRIAL_STARTED: 'Prueba iniciada',
  PLAN_ASSIGNED: 'Plan asignado',
  PLAN_CHANGED: 'Plan cambiado',
  SEATS_CHANGED: 'Puestos cambiados',
  DATES_CHANGED: 'Fechas cambiadas',
  STATUS_CHANGED: 'Estado cambiado',
  NOTE_CHANGED: 'Nota cambiada',
  NO_CHANGES: 'Guardado sin cambios',
};

/** Un dato que cambió, ya en palabras: "Puestos contratados: 10 → 25" (`from` null = no había nada antes). */
export type SubscriptionChangeLine = { label: string; from: string | null; to: string };

/** Qué datos guarda el historial, cómo se llaman en pantalla y cómo se leen. El orden es el de la lista. */
const SUB_FIELDS = [
  { key: 'planCode', label: 'Plan', kind: 'plan', empty: '—' },
  { key: 'status', label: 'Estado', kind: 'status', empty: '—' },
  { key: 'seatsPurchased', label: 'Puestos contratados', kind: 'number', empty: '—' },
  { key: 'priceCentsPerSeat', label: 'Precio por persona', kind: 'money', empty: '—' },
  { key: 'trialEndsAt', label: 'Fin de la prueba', kind: 'date', empty: 'sin fecha' },
  { key: 'currentPeriodEnd', label: 'Vencimiento', kind: 'date', empty: 'sin fecha' },
  { key: 'note', label: 'Nota interna', kind: 'text', empty: 'sin nota' },
] as const;

type SubField = (typeof SUB_FIELDS)[number];

/** dd/MM/yyyy, igual que el resto de las pantallas; si el dato no es una fecha, se enseña tal cual. */
const dayText = (value: unknown): string => {
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  const pad = (n: number) => `${n}`.padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
};

/** Para comparar: vacío y ausente son lo mismo, y dos escrituras distintas de la misma fecha también. */
const normalize = (field: SubField, value: unknown): string | number | null => {
  if (value === null || value === undefined || value === '') return null;
  if (field.kind === 'date') {
    const time = new Date(String(value)).getTime();
    return Number.isNaN(time) ? String(value) : time;
  }
  return typeof value === 'number' ? value : String(value);
};

/** Para enseñar: el nombre del plan, el estado en español, los importes en dólares y las fechas en dd/MM/yyyy. */
const valueText = (field: SubField, value: unknown, planNames: Record<string, string>): string => {
  if (value === null || value === undefined || value === '') return field.empty;
  switch (field.kind) {
    case 'plan':
      return planNames[String(value)] ?? String(value);
    case 'status':
      return SUB_STATUS_LABEL[value as SubscriptionStatus] ?? String(value);
    case 'money':
      return usd(Number(value));
    case 'date':
      return dayText(value);
    default:
      return String(value);
  }
};

/**
 * Qué cambió exactamente en un registro del historial, dato por dato.
 * Con `before` solo salen los datos que cambiaron; sin él (el primer registro) sale lo que quedó escrito.
 */
export function subscriptionChanges(entry: SubscriptionHistoryEntry, planNames: Record<string, string> = {}): SubscriptionChangeLine[] {
  const after = entry.after ?? {};
  const lines: SubscriptionChangeLine[] = [];
  for (const field of SUB_FIELDS) {
    const to = normalize(field, after[field.key]);
    if (!entry.before) {
      if (to !== null) lines.push({ label: field.label, from: null, to: valueText(field, after[field.key], planNames) });
      continue;
    }
    const from = normalize(field, entry.before[field.key]);
    if (from === to) continue;
    lines.push({
      label: field.label,
      from: valueText(field, entry.before[field.key], planNames),
      to: valueText(field, after[field.key], planNames),
    });
  }
  return lines;
}

export type OrgOverview = {
  /** `archived` = te dieron de baja en la empresa: solo puedes mirar y salirte (fase 6). */
  membership: { role: OrgRole; permissions: string[]; noticeCurrent: boolean; archived: boolean; archivedAt: string | null } | null;
  org: { name: string; status: OrgStatus; resultsVisibility: Visibility; notice: string[] } | null;
  /** null si no eres administrador de la empresa, o si todavía no tiene plan. */
  plan: OrgPlanView | null;
  invitations: OrgInvitationView[];
};

export type OrgDomainView = {
  id: string;
  domain: string;
  verified: boolean;
  verifiedAt: string | null;
  record: { host: string; type: 'TXT'; value: string } | null;
};

export type OrgMemberView = {
  id: string;
  name: string;
  email: string;
  role: OrgRole;
  noticeCurrent: boolean;
  joinedAt: string;
  you: boolean;
  /** Baja reversible (fase 6): sigue en la lista, aparte, sin acceso y sin ocupar puesto. */
  archived: boolean;
  archivedAt: string | null;
  archiveReason: string | null;
};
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
  subscription: {
    planCode: string;
    planName: string;
    status: SubscriptionStatus;
    seatsPurchased: number;
    seatsUsed: number;
    seatsLimit: number;
    priceCentsPerSeat: number;
    currency: string;
    trialEndsAt: string | null;
    currentPeriodEnd: string | null;
    note: string | null;
  } | null;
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
  /** Baja reversible: el motivo es interno (la empresa lo ve en su lista; a la persona no se le manda). */
  archiveMember(memberId: string, reason?: string) {
    return firstValueFrom(this.http.post(`/api/org/members/${encodeURIComponent(memberId)}/archive`, reason ? { reason } : {}));
  }
  reactivateMember(memberId: string) {
    return firstValueFrom(this.http.post(`/api/org/members/${encodeURIComponent(memberId)}/reactivate`, {}));
  }
  /** Traspasar la administración y quedarse con otro rol. */
  transferAdmin(memberId: string, myNewRole: 'CAMPAIGN_MANAGER' | 'REPORT_VIEWER' | 'EMPLOYEE') {
    return firstValueFrom(this.http.post(`/api/org/members/${encodeURIComponent(memberId)}/transfer-admin`, { myNewRole }));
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

  /** Catálogo de planes (solo lectura: los precios se cambian en la base de datos). */
  plans() {
    return firstValueFrom(this.http.get<PlanView[]>('/api/admin/plans'));
  }
  setSubscription(id: string, changes: SubscriptionChange) {
    return firstValueFrom(this.http.post<OrgPlanView>(`/api/admin/orgs/${encodeURIComponent(id)}/subscription`, changes));
  }
  subscriptionHistory(id: string) {
    return firstValueFrom(this.http.get<SubscriptionHistoryEntry[]>(`/api/admin/orgs/${encodeURIComponent(id)}/subscription/history`));
  }
}
