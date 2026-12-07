import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AuthService, errorMessage, routeForStage } from '../../core/auth.service';

@Component({
  selector: 'app-login',
  imports: [ReactiveFormsModule, RouterLink],
  template: `
    <h2>Iniciar sesión</h2>
    <form [formGroup]="form" (ngSubmit)="submit()">
      <label>Correo <input formControlName="email" type="email" autocomplete="username" /></label>
      <label>Contraseña <input formControlName="password" type="password" autocomplete="current-password" /></label>
      @if (error()) { <p class="error">{{ error() }}</p> }
      <button type="submit" [disabled]="form.invalid || loading()">
        {{ loading() ? 'Entrando…' : 'Entrar' }}
      </button>
    </form>
    <p>¿No tienes cuenta? <a routerLink="/register">Regístrate</a></p>
  `,
})
export class Login {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected readonly form = inject(NonNullableFormBuilder).group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', Validators.required],
  });
  protected readonly loading = signal(false);
  // Mensaje que llega desde otra pantalla (por ejemplo, "Demasiados intentos").
  protected readonly error = signal<string>(history.state?.message ?? '');

  async submit() {
    this.loading.set(true);
    this.error.set('');
    try {
      const { email, password } = this.form.getRawValue();
      const stage = await this.auth.login(email, password);
      await this.router.navigateByUrl(routeForStage(stage));
    } catch (e) {
      this.error.set(errorMessage(e));
      this.form.controls.password.reset();
    } finally {
      this.loading.set(false);
    }
  }
}
