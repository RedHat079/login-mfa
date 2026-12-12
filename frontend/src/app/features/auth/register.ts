import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthService, errorMessage } from '../../core/auth.service';
import { INTENT_OPTIONS, SignupIntent } from '../../core/profile';

@Component({
  selector: 'app-register',
  imports: [ReactiveFormsModule, RouterLink],
  template: `
    @if (sentTo(); as email) {
      <h2>Revisa tu correo</h2>
      <p>Si <strong>{{ email }}</strong> puede crear una cuenta, te enviamos un enlace para confirmarla. Vale 24 horas.</p>
      <p><small>¿No llega? Mira en spam. Por seguridad, este mensaje es el mismo exista o no ya una cuenta con ese correo.</small></p>
      @if (resent()) { <p class="ok">Listo. Si corresponde, te llegará un correo nuevo.</p> }
      @if (error()) { <p class="error">{{ error() }}</p> }
      <button type="button" class="secondary" [disabled]="loading() || resent()" (click)="resend(email)">Reenviar el correo</button>
      <p><a routerLink="/login">Ir a iniciar sesión</a></p>
    } @else {
    <h2>Crear cuenta</h2>
    <form [formGroup]="form" (ngSubmit)="submit()">
      <fieldset>
        <legend>¿Cómo vas a usar la plataforma?</legend>
        @for (o of intents; track o.value) {
          <label style="display:block;margin-bottom:.5rem">
            <input type="radio" formControlName="intent" [value]="o.value" /> <strong>{{ o.title }}</strong><br />
            <small>{{ o.text }}</small>
          </label>
        }
      </fieldset>
      <label>Nombre <input formControlName="name" autocomplete="name" /></label>
      <label>Correo <input formControlName="email" type="email" autocomplete="email" /></label>
      <label>
        Contraseña <small>(mínimo 12 caracteres)</small>
        <input formControlName="password" type="password" autocomplete="new-password" />
      </label>
      @if (error()) { <p class="error">{{ error() }}</p> }
      <button type="submit" [disabled]="form.invalid || loading()">
        {{ loading() ? 'Creando…' : 'Crear cuenta' }}
      </button>
    </form>
    <p>¿Ya tienes cuenta? <a routerLink="/login">Inicia sesión</a></p>
    <p><small>¿Eres del equipo de la plataforma? Tu cuenta no se crea aquí: te la prepara un administrador y entras por el <a routerLink="/staff/login">acceso del equipo</a>.</small></p>
    }
  `,
})
export class Register {
  private readonly auth = inject(AuthService);

  // Las mismas reglas que el backend, para avisar antes de enviar.
  // (El backend vuelve a validar: el frontend se puede saltar.)
  protected readonly form = inject(NonNullableFormBuilder).group({
    name: ['', [Validators.required, Validators.maxLength(100)]],
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required, Validators.minLength(12), Validators.maxLength(128)]],
    // Solo orienta la bienvenida: elegir "empresa" no da ningún poder (la plataforma revisa cada empresa).
    intent: ['PERSONAL' as SignupIntent, Validators.required],
  });
  protected readonly intents = INTENT_OPTIONS;
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  /** Correo al que se acaba de pedir la verificación; mientras sea null se muestra el formulario. */
  protected readonly sentTo = signal<string | null>(null);
  protected readonly resent = signal(false);

  async submit() {
    this.loading.set(true);
    this.error.set('');
    try {
      const { name, email, password, intent } = this.form.getRawValue();
      await this.auth.register(name, email, password, intent);
      this.form.reset(); // la contraseña no se queda en memoria del formulario
      this.sentTo.set(email.trim().toLowerCase());
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.loading.set(false);
    }
  }

  async resend(email: string) {
    this.loading.set(true);
    this.error.set('');
    try {
      await this.auth.resendVerification(email);
      this.resent.set(true);
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.loading.set(false);
    }
  }
}
