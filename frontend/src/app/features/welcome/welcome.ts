import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';

@Component({
  selector: 'app-welcome',
  template: `
    @if (name()) {
      <h2>Bienvenido, {{ name() }}</h2>
    }
    <button type="button" (click)="logout()">Cerrar sesión</button>
  `,
})
export class Welcome {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  // Angular escapa {{ name() }} automáticamente: un nombre con <script> se muestra como texto.
  protected readonly name = signal('');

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
