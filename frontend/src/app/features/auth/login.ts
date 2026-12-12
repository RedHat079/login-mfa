import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService, errorMessage, routeForStage } from '../../core/auth.service';

@Component({
  selector: 'app-login',
  imports: [ReactiveFormsModule, RouterLink],
  template: `
    @if (staff) {
      <h2>Acceso del equipo de la plataforma</h2>
      <p><small>Solo para administración de la plataforma. Las sesiones del equipo duran menos (15 minutos sin actividad).</small></p>
    } @else {
      <h2>Iniciar sesión</h2>
    }
    <form [formGroup]="form" (ngSubmit)="submit()">
      <label>Correo <input formControlName="email" type="email" autocomplete="username" /></label>
      <label>Contraseña <input formControlName="password" type="password" autocomplete="current-password" /></label>
      @if (error()) { <p class="error">{{ error() }}</p> }
      <button type="submit" [disabled]="form.invalid || loading()">
        {{ loading() ? 'Entrando…' : 'Entrar' }}
      </button>
    </form>
    @if (unverified()) {
      @if (resent()) {
        <p class="ok">Listo: te enviamos un correo nuevo. Solo vale el enlace del último.</p>
      } @else {
        <button type="button" class="secondary" [disabled]="loading()" (click)="resend()">Reenviar el correo de verificación</button>
      }
    }
    @if (wrongPortal()) {
      <p><a [routerLink]="staff ? '/login' : '/staff/login'">{{ staff ? 'Ir al acceso normal' : 'Ir al acceso del equipo' }}</a></p>
    }
    <p><a routerLink="/forgot-password">¿Olvidaste tu contraseña?</a></p>
    @if (staff) {
      <p><a routerLink="/login">← Acceso normal</a></p>
    } @else {
      <p>¿No tienes cuenta? <a routerLink="/register">Regístrate</a></p>
      <p><small><a routerLink="/staff/login">Acceso del equipo de la plataforma</a></small></p>
    }
  `,
})
export class Login {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  /** Entrada del equipo: la ruta /staff/login la marca con data.portal = 'STAFF'. */
  protected readonly staff = inject(ActivatedRoute).snapshot.data['portal'] === 'STAFF';
  protected readonly wrongPortal = signal(false);

  protected readonly form = inject(NonNullableFormBuilder).group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', Validators.required],
  });
  protected readonly loading = signal(false);
  /** La contraseña era correcta pero falta confirmar el correo: se ofrece reenviarlo. */
  protected readonly unverified = signal(false);
  protected readonly resent = signal(false);
  // Mensaje que llega desde otra pantalla (por ejemplo, "Demasiados intentos").
  protected readonly error = signal<string>(history.state?.message ?? '');

  async submit() {
    this.loading.set(true);
    this.error.set('');
    this.unverified.set(false);
    this.wrongPortal.set(false);
    this.resent.set(false);
    try {
      const { email, password } = this.form.getRawValue();
      const stage = await this.auth.login(email, password, this.staff ? 'STAFF' : 'MEMBER');
      await this.router.navigateByUrl(routeForStage(stage));
    } catch (e) {
      this.error.set(errorMessage(e));
      this.unverified.set(e instanceof HttpErrorResponse && e.status === 403 && e.error?.code === 'EMAIL_NOT_VERIFIED');
      this.wrongPortal.set(e instanceof HttpErrorResponse && e.status === 403 && e.error?.code === 'WRONG_PORTAL');
      this.form.controls.password.reset();
    } finally {
      this.loading.set(false);
    }
  }

  async resend() {
    this.loading.set(true);
    try {
      await this.auth.resendVerification(this.form.getRawValue().email);
      this.resent.set(true);
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.loading.set(false);
    }
  }
}
