import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService, errorMessage } from '../../core/auth.service';
import { tokenFromFragment } from '../../core/fragment-token';
import { passwordsMatch } from '../../core/validators';

@Component({
  selector: 'app-reset-password',
  imports: [ReactiveFormsModule, RouterLink],
  template: `
    @if (done()) {
      <h2>Contraseña restablecida</h2>
      <p class="ok">Se cerraron todas tus sesiones. Inicia sesión con tu contraseña nueva.</p>
      @if (mfaSetupPending()) {
        <p class="error"><strong>Importante:</strong> tu cuenta aún no tiene MFA y esta web lo exige. Al iniciar sesión te pediremos configurarlo con tu app autenticadora antes de dejarte entrar.</p>
      }
      <p><a routerLink="/login">Iniciar sesión</a></p>
    } @else if (!token || expired()) {
      <h2>Enlace no válido</h2>
      <p class="error">{{ expired() ? error() : 'Este enlace está incompleto. Abre el que te llegó por correo, completo.' }}</p>
      <p><a routerLink="/forgot-password">Pedir un enlace nuevo</a></p>
    } @else {
      <h2>Nueva contraseña</h2>
      <form [formGroup]="form" (ngSubmit)="submit()">
        <label>
          Contraseña nueva <small>(mínimo 12 caracteres)</small>
          <input formControlName="newPassword" type="password" autocomplete="new-password" />
        </label>
        <label>Repite la contraseña <input formControlName="confirm" type="password" autocomplete="new-password" /></label>
        @if (form.hasError('mismatch') && form.controls.confirm.dirty) { <p class="error">Las contraseñas no coinciden.</p> }
        <label>
          Código de tu app autenticadora <small>(opcional)</small>
          <input formControlName="code" autocomplete="one-time-code" />
        </label>
        <p><small>Solo si ya configuraste el MFA: escribe el código de tu app o uno de recuperación. Si te registraste pero nunca llegaste a configurarlo, <strong>déjalo vacío</strong>. Recuerda que esta web exige MFA: lo configurarás obligatoriamente la próxima vez que inicies sesión.</small></p>
        @if (error()) { <p class="error">{{ error() }}</p> }
        <button type="submit" [disabled]="form.invalid || loading()">{{ loading() ? 'Guardando…' : 'Restablecer contraseña' }}</button>
      </form>
      <p><small>Se cerrarán todas tus sesiones. Si ya tenías MFA y perdiste tu celular y tus códigos de recuperación, no podrás completar este paso.</small></p>
    }
  `,
})
export class ResetPassword {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected readonly token = tokenFromFragment(inject(ActivatedRoute).snapshot.fragment);
  protected readonly form = inject(NonNullableFormBuilder).group(
    {
      newPassword: ['', [Validators.required, Validators.minLength(12), Validators.maxLength(128)]],
      confirm: ['', Validators.required],
      code: [''], // obligatorio en el servidor si la cuenta tiene MFA
    },
    { validators: passwordsMatch },
  );
  protected readonly loading = signal(false);
  protected readonly done = signal(false);
  /** La cuenta no tenía MFA: el servidor lo dice solo tras restablecer con éxito. */
  protected readonly mfaSetupPending = signal(false);
  protected readonly error = signal('');
  /** El enlace ya no sirve (venció, se usó o se agotaron los intentos): hay que pedir otro. */
  protected readonly expired = signal(false);

  constructor() {
    // El token ya está en memoria: se quita de la URL para que no quede en el historial.
    if (this.token) void this.router.navigate([], { fragment: undefined, replaceUrl: true });
  }

  async submit() {
    if (!this.token) return;
    this.loading.set(true);
    this.error.set('');
    try {
      const { newPassword, code } = this.form.getRawValue();
      const res = await this.auth.resetPassword(this.token, newPassword, code.trim());
      this.mfaSetupPending.set(res.mfaSetupPending);
      this.form.reset(); // ni la contraseña ni el código se quedan en memoria del formulario
      this.done.set(true);
    } catch (e) {
      this.error.set(errorMessage(e));
      // 400 con enlace malo o 401 con "Demasiados intentos": este enlace ya no sirve. Un código
      // equivocado (401 normal) o un campo inválido (400) permiten reintentar.
      const dead = e instanceof HttpErrorResponse && /enlace|Demasiados intentos/i.test(String(e.error?.message ?? ''));
      this.expired.set(dead);
      this.form.controls.code.reset();
    } finally {
      this.loading.set(false);
    }
  }
}
