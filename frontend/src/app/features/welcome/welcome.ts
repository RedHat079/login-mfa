import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { ROLE_LABEL, STATUS_LABEL } from '../../core/org.service';
import { Me, MenuItem, PROFILE_LABEL, ProfileService, menuFor } from '../../core/profile';

const STAFF_ROLE_LABEL: Record<string, string> = { SUPPORT: 'Soporte', SECURITY_ADMIN: 'Administración de seguridad', OWNER: 'Propietario' };

/** Inicio: cada perfil ve lo suyo (y solo lo suyo). El servidor decide igualmente en cada petición. */
@Component({
  selector: 'app-welcome',
  imports: [RouterLink],
  template: `
    @if (me(); as m) {
      <div class="greet">
        <span class="avatar" aria-hidden="true">{{ m.name.charAt(0) }}</span>
        <div>
          <h2>Bienvenido, {{ m.name }}</h2>
          <p>
            <span class="badge">{{ profileLabel[m.profile.kind] }}</span>
            @switch (m.profile.kind) {
              @case ('STAFF') { <small> · {{ staffRole[m.role] }}</small> }
              @case ('ORG_MANAGER') { <small> · {{ orgRole[m.profile.org!.role] }} de <strong>{{ m.profile.org!.name }}</strong> ({{ orgStatus[m.profile.org!.status] }})</small> }
              @case ('EMPLOYEE') { <small> · <strong>{{ m.profile.org!.name }}</strong></small> }
            }
          </p>
        </div>
      </div>

      @if (!m.mfaEnabled) {
        <p class="notice warn">Tu cuenta solo tiene contraseña. <a routerLink="/settings/security">Activa la verificación en dos pasos</a> para protegerla mejor.</p>
      }

      @if (remainingRecoveryCodes !== undefined) {
        <p class="notice warn">Entraste con un código de recuperación. Te quedan {{ remainingRecoveryCodes }}.</p>
      }

      @switch (m.profile.kind) {
        @case ('STAFF') {
          <p><small>Tu cuenta es del equipo de la plataforma: administra cuentas y aprueba empresas, pero no pertenece a ninguna ni ve sus datos internos. Tu sesión se cierra tras 15 minutos sin actividad.</small></p>
        }
        @case ('ORG_MANAGER') {
          @if (m.profile.org!.status === 'PENDING') {
            <p><small>Tu empresa está pendiente de aprobación. Mientras tanto puedes preparar el nombre y los dominios.</small></p>
          }
        }
        @case ('PERSONAL') {
          @if (m.profile.pendingInvitations > 0) {
            <p class="notice good">Tienes {{ m.profile.pendingInvitations }} {{ m.profile.pendingInvitations === 1 ? 'invitación' : 'invitaciones' }} de una empresa.</p>
          } @else if (m.profile.signupIntent === 'ORGANIZATION') {
            <p><small>Te registraste para tu empresa. El siguiente paso es solicitarla: la plataforma la revisa antes de activarla.</small></p>
          } @else if (m.profile.signupIntent === 'INVITED') {
            <p><small>Aún no tienes ninguna invitación. Pide a tu empresa que te invite a <strong>{{ m.email }}</strong>; aparecerá aquí al entrar. Mientras tanto, puedes estudiar las lecciones.</small></p>
          }
        }
      }
      @if (m.profile.org && !m.profile.org.noticeCurrent) {
        <p class="notice warn">El aviso de tu organización cambió: entra en Mi organización para leerlo y aceptarlo.</p>
      }

      <nav class="tiles" aria-label="Tus apartados">
        @for (item of menu(); track item.link) {
          <a class="tile" [routerLink]="item.link">
            <span class="ico" aria-hidden="true">{{ iconOf(item.label) }}</span>
            <span>{{ textOf(item.label) }}</span>
          </a>
        }
      </nav>
    }
    <button type="button" class="secondary" (click)="logout()">Cerrar sesión</button>
  `,
})
export class Welcome {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  // Angular escapa todo lo que muestra: un nombre con <script> se ve como texto.
  protected readonly me = signal<Me | null>(null);
  protected readonly menu = signal<MenuItem[]>([]);
  protected readonly profileLabel = PROFILE_LABEL;
  protected readonly staffRole = STAFF_ROLE_LABEL;
  protected readonly orgRole = ROLE_LABEL;
  protected readonly orgStatus = STATUS_LABEL;
  // Llega desde la verificación si se usó un código de recuperación.
  protected readonly remainingRecoveryCodes: number | undefined = history.state?.remainingRecoveryCodes;

  constructor() {
    inject(ProfileService)
      .me()
      .then((m) => {
        this.me.set(m);
        this.menu.set(menuFor(m.profile));
      })
      .catch(() => void this.router.navigateByUrl('/login'));
  }

  /** Las etiquetas del menú empiezan con un símbolo ("🎓 Mis lecciones"): se separa para dibujarlo aparte. */
  protected iconOf(label: string): string {
    const i = label.indexOf(' ');
    return i > 0 ? label.slice(0, i) : '•';
  }
  protected textOf(label: string): string {
    const i = label.indexOf(' ');
    return i > 0 ? label.slice(i + 1) : label;
  }

  async logout() {
    const staff = this.me()?.profile.portal === 'STAFF';
    await this.auth.logout();
    await this.router.navigateByUrl(staff ? '/staff/login' : '/login');
  }
}
