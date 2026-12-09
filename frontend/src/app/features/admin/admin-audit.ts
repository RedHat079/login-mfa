import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AdminService, AuditEvent } from '../../core/admin.service';
import { errorMessage } from '../../core/auth.service';

const TYPES = [
  'REGISTER', 'LOGIN_PASSWORD_OK', 'LOGIN_FAILURE', 'LOGIN_BLOCKED', 'MFA_ENABLED', 'MFA_LOGIN_OK',
  'RECOVERY_CODE_USED', 'MFA_FAILURE', 'MFA_LOCKED', 'SUDO_GRANTED', 'PASSWORD_CHANGED',
  'REGISTER_EXISTING_EMAIL', 'EMAIL_VERIFIED', 'PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET',
  'AUTHZ_DENIED', 'ADMIN_READ', 'USER_DISABLED', 'USER_ENABLED', 'SESSIONS_REVOKED_BY_ADMIN', 'ROLE_CHANGED',
  'RECOVERY_CODES_REGENERATED', 'MFA_REPLACE_STARTED', 'MFA_REPLACED', 'SESSION_REVOKED',
  'SESSIONS_REVOKED_OTHERS', 'LOGOUT',
];

@Component({
  selector: 'app-admin-audit',
  imports: [ReactiveFormsModule, RouterLink, DatePipe],
  template: `
    <div class="admin">
      <h2>Auditoría</h2>
      @if (error()) { <p class="error">{{ error() }}</p> }
      <form [formGroup]="form" (ngSubmit)="apply()" class="row">
        <select formControlName="type" aria-label="Tipo de evento">
          <option value="">Todos los tipos</option>
          @for (t of types; track t) { <option [value]="t">{{ t }}</option> }
        </select>
        <input formControlName="userId" placeholder="Id de usuario (opcional)" maxlength="36" />
        <button type="submit" class="small" [disabled]="busy()">Filtrar</button>
      </form>

      <table>
        <thead><tr><th>Fecha</th><th>Evento</th><th>Resultado</th><th>Quién</th><th>Detalle</th></tr></thead>
        <tbody>
          @for (e of events(); track e.id) {
            <tr>
              <td>{{ e.createdAt | date: 'dd/MM HH:mm:ss' }}</td>
              <td>{{ e.type }}</td>
              <td [class.error]="e.outcome !== 'SUCCESS'">{{ e.outcome }}</td>
              <td><small>{{ e.userId ?? '—' }}<br />{{ e.ip ?? '' }}</small></td>
              <td><small>{{ detail(e) }}</small></td>
            </tr>
          } @empty {
            <tr><td colspan="5"><small>Sin eventos.</small></td></tr>
          }
        </tbody>
      </table>
      @if (nextCursor()) {
        <button type="button" class="secondary" [disabled]="busy()" (click)="more()">Ver más</button>
      }
      <p><a routerLink="/admin">← Usuarios</a></p>
    </div>
  `,
})
export class AdminAudit {
  private readonly admin = inject(AdminService);
  private readonly router = inject(Router);
  private readonly fb = inject(NonNullableFormBuilder);

  protected readonly types = TYPES;
  protected readonly events = signal<AuditEvent[]>([]);
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly form = this.fb.group({ type: [''], userId: [''] });

  constructor() {
    void this.load(false);
  }

  /** El metadata no lleva secretos (lo garantiza el backend); se muestra como texto, nunca como HTML. */
  protected detail(e: AuditEvent) {
    return e.metadata ? JSON.stringify(e.metadata) : '';
  }

  apply() {
    return this.load(false);
  }

  more() {
    return this.load(true);
  }

  private async load(append: boolean) {
    this.busy.set(true);
    this.error.set('');
    const { type, userId } = this.form.getRawValue();
    try {
      const page = await this.admin.audit({ type: type || undefined, userId: userId.trim() || undefined }, append ? (this.nextCursor() ?? undefined) : undefined);
      this.events.set(append ? [...this.events(), ...page.events] : page.events);
      this.nextCursor.set(page.nextCursor);
    } catch (e) {
      this.error.set(errorMessage(e));
      if ((e as { status?: number }).status === 403) await this.router.navigateByUrl('/admin');
    } finally {
      this.busy.set(false);
    }
  }
}
