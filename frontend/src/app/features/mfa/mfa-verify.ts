import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService, errorMessage } from '../../core/auth.service';

/** Segundo paso del login: código de la app o, si se perdió el celular, código de recuperación. */
@Component({
  selector: 'app-mfa-verify',
  imports: [ReactiveFormsModule],
  template: `
    <h2>Verificación en dos pasos</h2>

    @if (mode() === 'totp') {
      <form [formGroup]="totpForm" (ngSubmit)="submit()">
        <label>
          Código de 6 dígitos de tu app
          <input formControlName="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" />
        </label>
        @if (error()) { <p class="error">{{ error() }}</p> }
        <button type="submit" [disabled]="totpForm.invalid || loading()">Verificar</button>
      </form>
      <p><a href="" (click)="$event.preventDefault(); switchMode('recovery')">¿Perdiste el celular? Usa un código de recuperación</a></p>
    } @else {
      <form [formGroup]="recoveryForm" (ngSubmit)="submit()">
        <label>
          Código de recuperación
          <input formControlName="code" autocomplete="off" placeholder="XXXX-XXXX-XXXX-XXXX" />
        </label>
        @if (error()) { <p class="error">{{ error() }}</p> }
        <button type="submit" [disabled]="recoveryForm.invalid || loading()">Verificar</button>
      </form>
      <p><a href="" (click)="$event.preventDefault(); switchMode('totp')">Usar el código de la app</a></p>
    }

    <p><a href="" (click)="$event.preventDefault(); logout()">Cancelar</a></p>
  `,
})
export class MfaVerify {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly fb = inject(NonNullableFormBuilder);

  protected readonly mode = signal<'totp' | 'recovery'>('totp');
  protected readonly totpForm = this.fb.group({ code: ['', [Validators.required, Validators.pattern(/^\d{6}$/)]] });
  protected readonly recoveryForm = this.fb.group({ code: ['', [Validators.required, Validators.minLength(16)]] });
  protected readonly loading = signal(false);
  protected readonly error = signal('');

  switchMode(mode: 'totp' | 'recovery') {
    this.mode.set(mode);
    this.error.set('');
  }

  async submit() {
    this.loading.set(true);
    this.error.set('');
    try {
      if (this.mode() === 'totp') {
        await this.auth.mfaVerify(this.totpForm.getRawValue().code);
        await this.router.navigateByUrl('/welcome');
      } else {
        const remaining = await this.auth.mfaRecovery(this.recoveryForm.getRawValue().code);
        await this.router.navigateByUrl('/welcome', { state: { remainingRecoveryCodes: remaining } });
      }
    } catch (e) {
      this.error.set(errorMessage(e));
      this.totpForm.reset();
      this.recoveryForm.reset();
      // Tras 5 intentos el backend destruye la sesión: hay que volver a poner la contraseña.
      if (/Demasiados/.test(this.error())) {
        this.auth.stage.set(null);
        await this.router.navigateByUrl('/login', { state: { message: this.error() } });
      }
    } finally {
      this.loading.set(false);
    }
  }

  async logout() {
    await this.auth.logout();
    await this.router.navigateByUrl('/login');
  }
}
