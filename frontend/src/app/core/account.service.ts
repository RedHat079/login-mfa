import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export type SessionInfo = {
  id: string;
  stage: string;
  createdAt: string;
  lastSeenAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
};

export type KnownDevice = {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
};

export type SecurityOverview = {
  mfaEnabled: boolean;
  remainingRecoveryCodes: number;
  sudoUntil: string | null;
  sessions: SessionInfo[];
  devices: KnownDevice[];
};

/** Llamadas a la API de Ajustes → Seguridad. */
@Injectable({ providedIn: 'root' })
export class AccountService {
  private readonly http = inject(HttpClient);

  overview() {
    return firstValueFrom(this.http.get<SecurityOverview>('/api/account/security'));
  }

  /** El código solo hace falta si la cuenta tiene la verificación en dos pasos. */
  reauth(password: string, code: string) {
    return firstValueFrom(this.http.post<{ sudoUntil: string }>('/api/account/reauth', { password, ...(code ? { code } : {}) }));
  }

  changePassword(currentPassword: string, newPassword: string) {
    return firstValueFrom(
      this.http.post<{ closedSessions: number }>('/api/account/password', { currentPassword, newPassword }),
    );
  }

  /** Copia de todos mis datos (JSON). Exige haber confirmado la identidad. */
  exportData() {
    return firstValueFrom(this.http.get<Record<string, unknown> & { generatedAt: string }>('/api/account/export'));
  }

  /** Elimina la cuenta para siempre. Exige identidad confirmada y la palabra ELIMINAR. */
  deleteAccount(confirm: string) {
    return firstValueFrom(this.http.post('/api/account/delete', { confirm }));
  }

  regenerateRecoveryCodes() {
    return firstValueFrom(this.http.post<{ recoveryCodes: string[] }>('/api/account/recovery-codes', {}));
  }

  startReplaceMfa() {
    return firstValueFrom(this.http.post<{ qrDataUrl: string; manualKey: string }>('/api/account/mfa/replace', {}));
  }

  confirmReplaceMfa(code: string) {
    return firstValueFrom(this.http.post<{ closedSessions: number }>('/api/account/mfa/replace/confirm', { code }));
  }

  revokeSession(id: string) {
    return firstValueFrom(this.http.delete(`/api/account/sessions/${encodeURIComponent(id)}`));
  }

  forgetDevice(id: string) {
    return firstValueFrom(this.http.delete(`/api/account/devices/${encodeURIComponent(id)}`));
  }

  forgetOtherDevices() {
    return firstValueFrom(this.http.post<{ forgotten: number }>('/api/account/devices/forget-others', {}));
  }

  revokeOtherSessions() {
    return firstValueFrom(this.http.post<{ closedSessions: number }>('/api/account/sessions/revoke-others', {}));
  }
}

// El orden importa: Edge también dice "Chrome", y Chrome también dice "Safari".
const BROWSERS: [RegExp, string][] = [
  [/Edg\//, 'Edge'],
  [/Firefox\//, 'Firefox'],
  [/Chrome\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
const SYSTEMS: [RegExp, string][] = [
  [/Android/, 'Android'],
  [/iPhone|iPad/, 'iOS'],
  [/Windows/, 'Windows'],
  [/Mac OS/, 'macOS'],
  [/Linux/, 'Linux'],
];

/** "Firefox · Linux" a partir del User-Agent (solo para mostrar; no es un dato de seguridad). */
export function describeDevice(userAgent: string | null): string {
  if (!userAgent) return 'Dispositivo desconocido';
  const browser = BROWSERS.find(([re]) => re.test(userAgent))?.[1] ?? userAgent.split(/[/ ]/)[0];
  const os = SYSTEMS.find(([re]) => re.test(userAgent))?.[1];
  return os ? `${browser} · ${os}` : browser;
}
