import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService, errorMessage } from '../../core/auth.service';

/**
 * El token viaja en el fragmento de la URL (#token=...): el navegador no lo envía al servidor ni a
 * los logs de nginx. Devuelve null si no hay un token con aspecto válido.
 */
export function tokenFromFragment(fragment: string | null): string | null {
  const token = new URLSearchParams(fragment ?? '').get('token');
  return token && /^[\w-]{20,200}$/.test(token) ? token : null;
}

@Component({
  selector: 'app-verify-email',
  imports: [RouterLink],
  template: `
    @if (done()) {
      <h2>Correo confirmado</h2>
      <p class="ok">Tu cuenta está activa. Ahora inicia sesión y configura tu verificación en dos pasos.</p>
      <p><a routerLink="/login">Iniciar sesión</a></p>
    } @else if (!token) {
      <h2>Enlace no válido</h2>
      <p class="error">Este enlace está incompleto. Abre el que te llegó por correo, completo.</p>
      <p><a routerLink="/login">Ir a iniciar sesión</a></p>
    } @else {
      <h2>Confirma tu correo</h2>
      <p>Pulsa el botón para activar tu cuenta.</p>
      @if (error()) { <p class="error">{{ error() }}</p> }
      <button type="button" [disabled]="loading()" (click)="confirm()">{{ loading() ? 'Confirmando…' : 'Confirmar mi correo' }}</button>
      @if (error()) { <p><small>Si venció, intenta entrar y te ofreceremos reenviarlo.</small> <a routerLink="/login">Iniciar sesión</a></p> }
    }
  `,
})
export class VerifyEmail {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected readonly token = tokenFromFragment(inject(ActivatedRoute).snapshot.fragment);
  protected readonly loading = signal(false);
  protected readonly done = signal(false);
  protected readonly error = signal('');

  constructor() {
    // El token ya está en memoria: se quita de la URL para que no quede en el historial ni al compartir pantalla.
    if (this.token) void this.router.navigate([], { fragment: undefined, replaceUrl: true });
  }

  // Es un botón y no automático a propósito: así los escáneres de enlaces de los correos no consumen el token.
  async confirm() {
    if (!this.token) return;
    this.loading.set(true);
    this.error.set('');
    try {
      await this.auth.verifyEmail(this.token);
      this.done.set(true);
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.loading.set(false);
    }
  }
}
