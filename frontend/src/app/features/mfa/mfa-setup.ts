import { Component, inject, signal } from '@angular/core';
import { FormsModule, NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService, errorMessage } from '../../core/auth.service';
import { downloadRecoveryCodes } from '../../core/download';

/**
 * Configuración del MFA: obligatoria para quien administra (etapa MFA_SETUP), opcional desde Ajustes.
 * Paso 1: escanear el QR y confirmar con un código.
 * Paso 2: guardar los códigos de recuperación (se muestran una sola vez).
 */
@Component({
  selector: 'app-mfa-setup',
  imports: [ReactiveFormsModule, FormsModule],
  template: `
    @if (recoveryCodes().length === 0) {
      <h2>Configura tu segundo factor</h2>
      @if (required) { <p><small>Tu cuenta administra datos de otras personas: la verificación en dos pasos es obligatoria.</small></p> }
      <p><small>Escanea el código con Google Authenticator, Aegis u otra app TOTP.</small></p>

      @if (qr()) {
        <img [src]="qr()" alt="Código QR para la app autenticadora" width="200" height="200" />
        <p><small>¿No puedes escanear? Escribe esta clave en la app:</small></p>
        <code class="key">{{ manualKey() }}</code>
      } @else if (!error()) {
        <p>Generando código…</p>
      }

      <form [formGroup]="form" (ngSubmit)="enable()">
        <label>
          Código de 6 dígitos de la app
          <input formControlName="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" />
        </label>
        @if (error()) { <p class="error">{{ error() }}</p> }
        <button type="submit" [disabled]="form.invalid || loading()">Activar MFA</button>
      </form>
    } @else {
      <h2>Guarda tus códigos de recuperación</h2>
      <p>
        <small>
          Si pierdes el celular, cada código te deja entrar <strong>una sola vez</strong>.
          No se volverán a mostrar.
        </small>
      </p>
      <pre class="codes">{{ recoveryCodes().join('\\n') }}</pre>
      <button type="button" class="secondary" (click)="download()">Descargar .txt</button>
      <label class="check">
        <input type="checkbox" [(ngModel)]="saved" /> Los guardé en un lugar seguro
      </label>
      <button type="button" [disabled]="!saved" (click)="continue()">Continuar</button>
    }

    @if (required) {
      <p><a href="" (click)="$event.preventDefault(); logout()">Cerrar sesión</a></p>
    } @else if (recoveryCodes().length === 0) {
      <p><a href="" (click)="$event.preventDefault(); back()">← Ahora no</a></p>
    }
  `,
})
export class MfaSetup {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected readonly form = inject(NonNullableFormBuilder).group({
    code: ['', [Validators.required, Validators.pattern(/^\d{6}$/)]],
  });
  protected readonly qr = signal('');
  protected readonly manualKey = signal('');
  protected readonly recoveryCodes = signal<string[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected saved = false;
  protected readonly required = this.auth.stage() === 'MFA_SETUP';

  constructor() {
    this.auth
      .mfaSetup()
      .then((res) => {
        this.qr.set(res.qrDataUrl);
        // En grupos de 4 para que sea fácil copiarla a mano.
        this.manualKey.set(res.manualKey.match(/.{1,4}/g)!.join(' '));
      })
      .catch((e) => this.error.set(errorMessage(e)));
  }

  async enable() {
    this.loading.set(true);
    this.error.set('');
    try {
      this.recoveryCodes.set(await this.auth.mfaEnable(this.form.getRawValue().code));
    } catch (e) {
      this.error.set(errorMessage(e));
      this.form.reset();
      // Tras 5 intentos el backend destruye la sesión: hay que volver a poner la contraseña.
      if (/Demasiados/.test(this.error())) await this.backToLogin();
    } finally {
      this.loading.set(false);
    }
  }

  download() {
    downloadRecoveryCodes(this.recoveryCodes());
  }

  async continue() {
    await this.router.navigateByUrl('/welcome');
  }

  async back() {
    await this.router.navigateByUrl('/settings/security');
  }

  async logout() {
    await this.auth.logout();
    await this.router.navigateByUrl('/login');
  }

  private async backToLogin() {
    this.auth.stage.set(null);
    await this.router.navigateByUrl('/login', { state: { message: this.error() } });
  }
}
