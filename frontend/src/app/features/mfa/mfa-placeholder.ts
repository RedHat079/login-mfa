import { Component, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';

// TEMPORAL (fase 2): marca el lugar de las pantallas de MFA, que llegan en la fase 3.
@Component({
  selector: 'app-mfa-placeholder',
  template: `
    <h2>{{ title }}</h2>
    <p>Contraseña correcta ✔. Falta el segundo factor.</p>
    <p><small>Esta pantalla se construye en la fase 3.</small></p>
    <button type="button" (click)="logout()">Cerrar sesión</button>
  `,
})
export class MfaPlaceholder {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  protected readonly title: string = inject(ActivatedRoute).snapshot.data['title'];

  async logout() {
    await this.auth.logout();
    await this.router.navigateByUrl('/login');
  }
}
