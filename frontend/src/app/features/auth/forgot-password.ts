import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthService, errorMessage } from '../../core/auth.service';

@Component({
  selector: 'app-forgot-password',
  imports: [ReactiveFormsModule, RouterLink],
  template: `
    @if (sent()) {
      <h2>Revisa tu correo</h2>
      <p>Si hay una cuenta con ese correo, te enviamos un enlace para restablecer la contraseña. Vale 30 minutos.</p>
      <p><small>Por seguridad, este mensaje es el mismo exista o no la cuenta. Para terminar necesitarás también un código de tu app autenticadora (o uno de recuperación).</small></p>
      <p><a routerLink="/login">Volver a iniciar sesión</a></p>
    } @else {
      <h2>Recuperar contraseña</h2>
      <form [formGroup]="form" (ngSubmit)="submit()">
        <label>Correo <input formControlName="email" type="email" autocomplete="username" /></label>
        @if (error()) { <p class="error">{{ error() }}</p> }
        <button type="submit" [disabled]="form.invalid || loading()">{{ loading() ? 'Enviando…' : 'Enviar enlace' }}</button>
      </form>
      <p><a routerLink="/login">← Volver</a></p>
    }
  `,
})
export class ForgotPassword {
  private readonly auth = inject(AuthService);

  protected readonly form = inject(NonNullableFormBuilder).group({
    email: ['', [Validators.required, Validators.email]],
  });
  protected readonly loading = signal(false);
  protected readonly sent = signal(false);
  protected readonly error = signal('');

  async submit() {
    this.loading.set(true);
    this.error.set('');
    try {
      await this.auth.forgotPassword(this.form.getRawValue().email);
      this.sent.set(true);
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.loading.set(false);
    }
  }
}
