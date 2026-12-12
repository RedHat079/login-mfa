import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export type Stage = 'MFA_SETUP' | 'MFA_PENDING' | 'AUTHENTICATED' | null;

/** A qué pantalla debe ir el usuario según la etapa de su sesión. */
export function routeForStage(stage: Stage): string {
  switch (stage) {
    case 'MFA_SETUP':
      return '/mfa/setup';
    case 'MFA_PENDING':
      return '/mfa/verify';
    case 'AUTHENTICATED':
      return '/welcome';
    default:
      return '/login';
  }
}

/** Convierte un error HTTP en un mensaje para mostrar. */
export function errorMessage(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 0) return 'No hay conexión con el servidor';
    const message: unknown = error.error?.message;
    if (Array.isArray(message)) return message.join('. ');
    if (typeof message === 'string') return message;
  }
  return 'Ocurrió un error inesperado';
}

/**
 * Estado de la sesión en el frontend.
 * OJO: esto solo decide qué pantalla mostrar. La seguridad real está en el backend:
 * aunque alguien manipule este estado, la API responde 401 sin una sesión válida.
 * El token de sesión nunca pasa por aquí (cookie HttpOnly: JavaScript no puede leerla).
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  readonly stage = signal<Stage>(null);

  /** Pregunta al backend en qué etapa estamos (y de paso recibe la cookie CSRF). */
  async refresh(): Promise<Stage> {
    try {
      const res = await firstValueFrom(this.http.get<{ stage: Stage }>('/api/auth/session'));
      this.stage.set(res.stage);
    } catch {
      this.stage.set(null);
    }
    return this.stage();
  }

  /**
   * Registro. NO inicia sesión: el servidor responde siempre "revisa tu correo", exista o no la cuenta,
   * y solo el dueño del correo puede continuar abriendo el enlace que le llega.
   */
  async register(name: string, email: string, password: string, intent: 'PERSONAL' | 'ORGANIZATION' | 'INVITED' = 'PERSONAL'): Promise<void> {
    await firstValueFrom(this.http.post('/api/auth/register', { name, email, password, intent }));
  }

  /** Confirma el correo con el token del enlace. Va en el cuerpo del POST, nunca en la URL. */
  async verifyEmail(token: string): Promise<void> {
    await firstValueFrom(this.http.post('/api/auth/verify-email', { token }));
  }

  /** Pide otro correo de verificación (el servidor responde igual exista o no la cuenta). */
  async resendVerification(email: string): Promise<void> {
    await firstValueFrom(this.http.post('/api/auth/resend-verification', { email }));
  }

  /** Inicia sesión por una de las dos entradas: la de miembros (por defecto) o la del equipo de la plataforma. */
  async login(email: string, password: string, portal: 'MEMBER' | 'STAFF' = 'MEMBER'): Promise<Stage> {
    const res = await firstValueFrom(this.http.post<{ stage: Stage }>('/api/auth/login', { email, password, portal }));
    this.stage.set(res.stage);
    return res.stage;
  }

  /** "Olvidé mi contraseña": el servidor responde igual exista o no la cuenta. */
  async forgotPassword(email: string): Promise<void> {
    await firstValueFrom(this.http.post('/api/auth/forgot-password', { email }));
  }

  /**
   * Restablece con el token del correo. Con MFA activo hace falta además un código (app o recuperación).
   * No inicia sesión: después se entra con la contraseña nueva, como siempre.
   */
  async resetPassword(token: string, newPassword: string, code: string): Promise<{ mfaSetupPending: boolean }> {
    const res = await firstValueFrom(
      this.http.post<{ mfaSetupPending?: boolean }>('/api/auth/reset-password', { token, newPassword, ...(code ? { code } : {}) }),
    );
    return { mfaSetupPending: res.mfaSetupPending === true };
  }

  /** Configurar MFA, paso 1: el backend genera el secreto y devuelve el QR. */
  mfaSetup() {
    return firstValueFrom(this.http.post<{ qrDataUrl: string; manualKey: string }>('/api/auth/mfa/setup', {}));
  }

  /** Configurar MFA, paso 2: confirma con el primer código. Devuelve los códigos de recuperación. */
  async mfaEnable(code: string): Promise<string[]> {
    const res = await firstValueFrom(
      this.http.post<{ stage: Stage; recoveryCodes: string[] }>('/api/auth/mfa/enable', { code }),
    );
    this.stage.set(res.stage);
    return res.recoveryCodes;
  }

  /** Login, segundo factor con el código de la app. */
  async mfaVerify(code: string): Promise<void> {
    const res = await firstValueFrom(this.http.post<{ stage: Stage }>('/api/auth/mfa/verify', { code }));
    this.stage.set(res.stage);
  }

  /** Login, segundo factor con un código de recuperación. Devuelve cuántos quedan. */
  async mfaRecovery(code: string): Promise<number> {
    const res = await firstValueFrom(
      this.http.post<{ stage: Stage; remainingRecoveryCodes: number }>('/api/auth/mfa/recovery', { code }),
    );
    this.stage.set(res.stage);
    return res.remainingRecoveryCodes;
  }

  async logout(): Promise<void> {
    try {
      await firstValueFrom(this.http.post('/api/auth/logout', {}));
    } finally {
      this.stage.set(null);
    }
  }
}
