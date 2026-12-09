import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AccountService } from '../../core/account.service';
import {
  ASSIGNABLE_ROLES,
  AdminService,
  AdminUser,
  Role,
  canActOn,
  capabilitiesFor,
  isReauthRequired,
} from '../../core/admin.service';
import { AuthService, errorMessage } from '../../core/auth.service';
import { HttpErrorResponse } from '@angular/common/http';

@Component({
  selector: 'app-admin-users',
  imports: [ReactiveFormsModule, RouterLink, DatePipe],
  template: `
    <div class="admin">
      <h2>Administración de cuentas</h2>
      <p><small>Tu rol: <strong>{{ role() }}</strong>. Los permisos los decide el servidor.</small></p>
      @if (message()) { <p class="ok">{{ message() }}</p> }
      @if (error()) { <p class="error">{{ error() }}</p> }

      <section>
        <h3>Confirmar identidad</h3>
        @if (sudoActive()) {
          <p class="ok">✔ Confirmada hasta las {{ sudoUntil() | date: 'HH:mm' }}</p>
        } @else {
          <p><small>Para desactivar, activar, cerrar sesiones o cambiar roles hay que confirmar contraseña y código.</small></p>
          <form [formGroup]="reauthForm" (ngSubmit)="reauth()">
            <input formControlName="password" type="password" placeholder="Contraseña" autocomplete="current-password" />
            <input formControlName="code" inputmode="numeric" placeholder="Código de 6 dígitos" autocomplete="one-time-code" maxlength="6" />
            <button type="submit" [disabled]="reauthForm.invalid || busy()">Confirmar</button>
          </form>
        }
      </section>

      <section>
        <h3>Usuarios</h3>
        <form [formGroup]="searchForm" (ngSubmit)="search()" class="row">
          <input formControlName="query" placeholder="Buscar por correo o nombre" maxlength="100" />
          <button type="submit" class="small" [disabled]="busy()">Buscar</button>
        </form>

        <table>
          <thead><tr><th>Usuario</th><th>Rol</th><th>Estado</th><th>Acciones</th></tr></thead>
          <tbody>
            @for (u of users(); track u.id) {
              <tr [class.disabled]="u.disabled">
                <td>
                  <strong>{{ u.name }}</strong><br /><small>{{ u.email }}</small><br />
                  <small>Alta {{ u.createdAt | date: 'dd/MM/yyyy' }}</small>
                </td>
                <td>
                  @if (caps().assignRole && actable(u) && u.role !== 'OWNER') {
                    <select [value]="u.role" [disabled]="busy()" (change)="changeRole(u, $any($event.target).value)" [attr.aria-label]="'Rol de ' + u.email">
                      @for (r of roles; track r) { <option [value]="r" [selected]="r === u.role">{{ r }}</option> }
                    </select>
                  } @else {
                    {{ u.role }}
                  }
                </td>
                <td>
                  @if (u.disabled) { <span class="badge off">Desactivada</span> } @else { <span class="badge">Activa</span> }
                  @if (!u.emailVerified) { <span class="badge warn">Correo sin verificar</span> }
                  @if (!u.mfaEnabled) { <span class="badge warn">Sin MFA</span> }
                </td>
                <td class="actions">
                  @if (actable(u)) {
                    @if (u.disabled) {
                      <button type="button" class="small" [disabled]="busy()" (click)="enable(u)">Activar</button>
                    } @else {
                      <button type="button" class="small danger" [disabled]="busy()" (click)="disable(u)">Desactivar</button>
                    }
                    <button type="button" class="small secondary" [disabled]="busy()" (click)="revoke(u)">Cerrar sesiones</button>
                  } @else {
                    <small>—</small>
                  }
                </td>
              </tr>
            } @empty {
              <tr><td colspan="4"><small>Sin resultados.</small></td></tr>
            }
          </tbody>
        </table>
        @if (nextCursor()) {
          <button type="button" class="secondary" [disabled]="busy()" (click)="more()">Ver más</button>
        }
      </section>

      <p>
        @if (caps().audit) { <a routerLink="/admin/audit">📜 Auditoría</a> · }
        <a routerLink="/welcome">← Volver</a>
      </p>
    </div>
  `,
})
export class AdminUsers {
  private readonly admin = inject(AdminService);
  private readonly account = inject(AccountService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly fb = inject(NonNullableFormBuilder);

  protected readonly roles = ASSIGNABLE_ROLES;
  protected readonly role = signal<Role | null>(null);
  protected readonly myId = signal<string | null>(null);
  protected readonly users = signal<AdminUser[]>([]);
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly sudoUntil = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly error = signal('');
  protected readonly caps = computed(() => capabilitiesFor(this.role()));
  protected readonly sudoActive = computed(() => !!this.sudoUntil() && new Date(this.sudoUntil()!).getTime() > Date.now());

  protected readonly searchForm = this.fb.group({ query: ['', Validators.maxLength(100)] });
  protected readonly reauthForm = this.fb.group({
    password: ['', Validators.required],
    code: ['', [Validators.required, Validators.pattern(/^\d{6}$/)]],
  });
  private query = '';

  constructor() {
    void this.init();
  }

  protected actable(u: AdminUser) {
    return canActOn(this.role(), this.myId(), u);
  }

  private async init() {
    await this.run(async () => {
      const me = await this.admin.me();
      this.role.set(me.role);
      // El id propio sale de la lista de usuarios (por correo) para esconder las acciones sobre uno mismo.
      await this.loadUsers();
      this.myId.set(this.users().find((u) => u.email === me.email)?.id ?? null);
      await this.loadSudo();
    });
  }

  private async loadSudo() {
    this.sudoUntil.set((await this.account.overview()).sudoUntil);
  }

  private async loadUsers(append = false) {
    const page = await this.admin.users(this.query, append ? (this.nextCursor() ?? undefined) : undefined);
    this.users.set(append ? [...this.users(), ...page.users] : page.users);
    this.nextCursor.set(page.nextCursor);
  }

  async search() {
    this.query = this.searchForm.getRawValue().query.trim();
    await this.run(() => this.loadUsers());
  }

  async more() {
    await this.run(() => this.loadUsers(true));
  }

  async reauth() {
    const { password, code } = this.reauthForm.getRawValue();
    await this.run(async () => {
      await this.account.reauth(password, code);
      this.reauthForm.reset();
      await this.loadSudo();
    });
  }

  async disable(u: AdminUser) {
    const reason = window.prompt(`Motivo para desactivar a ${u.email} (opcional, máx. 200 caracteres):`);
    if (reason === null) return;
    await this.mutate(async () => {
      const { closedSessions } = await this.admin.disable(u.id, reason.trim().slice(0, 200));
      this.message.set(`Cuenta desactivada. Se cerraron ${closedSessions} sesiones.`);
    });
  }

  async enable(u: AdminUser) {
    await this.mutate(async () => {
      await this.admin.enable(u.id);
      this.message.set('Cuenta activada.');
    });
  }

  async revoke(u: AdminUser) {
    if (!window.confirm(`¿Cerrar todas las sesiones de ${u.email}?`)) return;
    await this.mutate(async () => {
      const { closedSessions } = await this.admin.revokeSessions(u.id);
      this.message.set(`Se cerraron ${closedSessions} sesiones.`);
    });
  }

  async changeRole(u: AdminUser, role: Role) {
    if (role === u.role) return;
    if (!window.confirm(`¿Cambiar el rol de ${u.email} a ${role}? Se le avisará por correo.`)) {
      await this.run(() => this.loadUsers()); // vuelve el selector a su valor real
      return;
    }
    await this.mutate(async () => {
      await this.admin.assignRole(u.id, role);
      this.message.set(`Rol cambiado a ${role}.`);
    });
  }

  /** Acción que modifica: recarga la lista al terminar, haya ido bien o no. */
  private async mutate(action: () => Promise<void>) {
    await this.run(async () => {
      try {
        await action();
      } finally {
        await this.loadUsers();
      }
    });
  }

  private async run(action: () => Promise<void>) {
    this.busy.set(true);
    this.message.set('');
    this.error.set('');
    try {
      await action();
    } catch (e) {
      if (isReauthRequired(e)) {
        this.sudoUntil.set(null);
        this.error.set('Confirma tu identidad (arriba) para hacer este cambio.');
      } else if (e instanceof HttpErrorResponse && e.status === 401) {
        this.auth.stage.set(null);
        await this.router.navigateByUrl('/login', { state: { message: errorMessage(e) } });
      } else {
        this.error.set(errorMessage(e));
      }
    } finally {
      this.busy.set(false);
    }
  }
}
