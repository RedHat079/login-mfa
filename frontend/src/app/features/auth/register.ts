import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AuthService, errorMessage, routeForStage } from '../../core/auth.service';

@Component({
  selector: 'app-register',
  imports: [ReactiveFormsModule, RouterLink],
  template: `
    <h2>Crear cuenta</h2>
    <form [formGroup]="form" (ngSubmit)="submit()">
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
  `,
})
export class Register {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  // Las mismas reglas que el backend, para avisar antes de enviar.
  // (El backend vuelve a validar: el frontend se puede saltar.)
  protected readonly form = inject(NonNullableFormBuilder).group({
    name: ['', [Validators.required, Validators.maxLength(100)]],
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required, Validators.minLength(12), Validators.maxLength(128)]],
  });
  protected readonly loading = signal(false);
  protected readonly error = signal('');

  async submit() {
    this.loading.set(true);
    this.error.set('');
    try {
      const { name, email, password } = this.form.getRawValue();
      const stage = await this.auth.register(name, email, password);
      await this.router.navigateByUrl(routeForStage(stage));
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.loading.set(false);
    }
  }
}
