import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { FlagPlace } from './simulation.service';

export type CampaignStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'PAUSED' | 'COMPLETED' | 'CANCELLED';

export type CampaignSummary = {
  id: string;
  name: string;
  status: CampaignStatus;
  template: string;
  startAt: string;
  windowHours: number;
  audience: number;
  createdByMe: boolean;
  createdAt: string;
  finishedAt: string | null;
};

export type CampaignTotals = {
  audience: number;
  sent: number;
  notSent: number;
  clicked: number;
  reported: number;
  botFiltered: number;
  clickRate: number;
  reportRate: number;
  medianMinutesToReport: number | null;
};

export type CampaignResults = {
  campaign: { id: string; name: string; status: CampaignStatus; template: string; startAt: string; windowHours: number };
  visibility: 'AGGREGATE' | 'NAMED';
  hidden: boolean;
  withoutNotice: number;
  totals: CampaignTotals | null;
  people: { name: string; status: string; sentAt: string | null; clicked: boolean; reported: boolean }[] | null;
};

export type NewCampaign = { name: string; templateId: string; windowHours: number; startAt?: string };

/** Lo que enseña la página a la que llega una persona desde un correo de simulación. */
export type Learning = {
  kind: 'click' | 'report';
  orgName: string;
  title: string | null;
  category: string | null;
  flags: { where: FlagPlace; text: string }[];
  lessonId: string;
};

export const STATUS_LABEL: Record<CampaignStatus, string> = {
  PENDING_APPROVAL: 'Pendiente de aprobación',
  APPROVED: 'En marcha',
  PAUSED: 'En pausa',
  COMPLETED: 'Terminada',
  CANCELLED: 'Cancelada',
};

/** Qué botones tienen sentido según el estado (el servidor es quien decide de verdad). */
export const canPause = (s: CampaignStatus) => s === 'APPROVED';
export const canResume = (s: CampaignStatus) => s === 'PAUSED';
export const canCancel = (s: CampaignStatus) => s === 'PENDING_APPROVAL' || s === 'APPROVED' || s === 'PAUSED';
export const canApprove = (c: Pick<CampaignSummary, 'status' | 'createdByMe'>) => c.status === 'PENDING_APPROVAL' && !c.createdByMe;

/** Convierte "2027-01-31T09:30" (campo de fecha y hora) en ISO; vacío = empezar ya; texto raro = null. */
export function startIso(local: string): string | undefined | null {
  if (!local) return undefined;
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

@Injectable({ providedIn: 'root' })
export class CampaignService {
  private readonly http = inject(HttpClient);
  private readonly base = '/api/org/simulations/campaigns';

  list() {
    return firstValueFrom(this.http.get<CampaignSummary[]>(this.base));
  }
  create(input: NewCampaign) {
    return firstValueFrom(this.http.post<{ id: string }>(this.base, input));
  }
  approve(id: string) {
    return firstValueFrom(this.http.post<void>(`${this.base}/${encodeURIComponent(id)}/approve`, {}));
  }
  cancel(id: string) {
    return firstValueFrom(this.http.post<void>(`${this.base}/${encodeURIComponent(id)}/cancel`, {}));
  }
  pause(id: string) {
    return firstValueFrom(this.http.post<void>(`${this.base}/${encodeURIComponent(id)}/pause`, {}));
  }
  resume(id: string) {
    return firstValueFrom(this.http.post<void>(`${this.base}/${encodeURIComponent(id)}/resume`, {}));
  }
  emergencyStop() {
    return firstValueFrom(this.http.post<{ paused: number }>(`${this.base}/emergency-stop`, {}));
  }
  results(id: string) {
    return firstValueFrom(this.http.get<CampaignResults>(`${this.base}/${encodeURIComponent(id)}/results`));
  }

  /**
   * Registra la visita desde un correo de simulación y devuelve lo que hay que enseñar. Antes hace una petición
   * cualquiera a la API: así el navegador ya tiene la cookie CSRF cuando llega el POST (y, de paso, un escáner que
   * solo descarga la página no llega a contar).
   */
  async visit(kind: 'click' | 'report', token: string): Promise<Learning> {
    await firstValueFrom(this.http.get('/api/health'));
    return firstValueFrom(this.http.post<Learning>(`/api/sim/${kind}/${encodeURIComponent(token)}`, {}));
  }
}
