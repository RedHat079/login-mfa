import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { capabilitiesFor, Role } from '../../core/admin.service';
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
    <p><a routerLink="/training">🎓 Capacitación</a></p>
    <p><a routerLink="/org">🏢 Mi organización</a></p>
    @if (isAdmin()) {
      <p><a routerLink="/admin">🛠 Administración</a></p>
    }
    <button type="button" (click)="logout()">Cerrar sesión</button>
  `,
})
export class Welcome {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  // Angular escapa {{ name() }} automáticamente: un nombre con <script> se muestra como texto.
  protected readonly name = signal('');
  // Solo una pista para mostrar el enlace; la API decide de verdad.
  protected readonly isAdmin = signal(false);
  // Llega desde la verificación si se usó un código de recuperación.
  protected readonly remainingRecoveryCodes: number | undefined = history.state?.remainingRecoveryCodes;

  constructor() {
    inject(HttpClient)
      .get<{ name: string; role: Role }>('/api/users/me')
      .subscribe({
        next: (user) => {
          this.name.set(user.name);
          this.isAdmin.set(capabilitiesFor(user.role).admin);
        },
        error: () => void this.router.navigateByUrl('/login'),
      });
  }

  async logout() {
    await this.auth.logout();
    await this.router.navigateByUrl('/login');
  }
}
