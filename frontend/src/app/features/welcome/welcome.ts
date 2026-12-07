import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';

@Component({
  selector: 'app-welcome',
  imports: [RouterLink],
  template: `
    @if (name()) {
      <h2>Bienvenido, {{ name() }}</h2>
    }
    @if (remainingRecoveryCodes !== undefined) {
      <p class="error">
        Entraste con un código de recuperación. Te quedan {{ remainingRecoveryCodes }}.
      </p>
    }
    <p><a routerLink="/settings/security">🔒 Seguridad de la cuenta</a></p>
    <button type="button" (click)="logout()">Cerrar sesión</button>
  `,
})
export class Welcome {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  // Angular escapa {{ name() }} automáticamente: un nombre con <script> se muestra como texto.
  protected readonly name = signal('');
  // Llega desde la verificación si se usó un código de recuperación.
  protected readonly remainingRecoveryCodes: number | undefined = history.state?.remainingRecoveryCodes;

  constructor() {
    inject(HttpClient)
      .get<{ name: string }>('/api/users/me')
      .subscribe({
        next: (user) => this.name.set(user.name),
        error: () => void this.router.navigateByUrl('/login'),
      });
  }

  async logout() {
    await this.auth.logout();
    await this.router.navigateByUrl('/login');
  }
}
