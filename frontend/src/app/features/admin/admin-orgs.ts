import { DatePipe } from '@angular/common';
import { Component, inject, signal, viewChild } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { isReauthRequired } from '../../core/admin.service';
import { errorMessage } from '../../core/auth.service';
import { OrgService, OrgStatus, PlatformOrg, STATUS_LABEL } from '../../core/org.service';
import { SudoBar } from '../shared/sudo-bar';

/** Organizaciones vistas por la plataforma: aprobar, rechazar, suspender y reactivar. No muestra empleados. */
@Component({
  selector: 'app-admin-orgs',
  imports: [ReactiveFormsModule, RouterLink, DatePipe, SudoBar],
  template: `
    <div class="admin">
      <h2>Organizaciones</h2>
      <p><small>Revisa quién pide usar el servicio antes de activarlo. No verás a sus empleados ni sus resultados.</small></p>
      @if (message()) { <p class="ok">{{ message() }}</p> }
      @if (error()) { <p class="error">{{ error() }}</p> }

      <app-sudo-bar />

      <section>
        <h3>Lista</h3>
        <div class="row">
          <select [formControl]="filter" aria-label="Estado" (change)="reload()">
            <option value="">Todas</option>
            <option value="PENDING">Pendientes</option>
            <option value="ACTIVE">Activas</option>
            <option value="SUSPENDED">Suspendidas</option>
          </select>
          <input [formControl]="reason" placeholder="Motivo (opcional, se envía a la organización)" maxlength="200" />
        </div>
        <table>
          <thead><tr><th>Organización</th><th>Solicitó</th><th>Dominios</th><th>Estado</th><th>Acciones</th></tr></thead>
          <tbody>
            @for (o of orgs(); track o.id) {
              <tr [class.disabled]="o.status === 'SUSPENDED'">
                <td><strong>{{ o.name }}</strong><br /><small>{{ o.createdAt | date: 'dd/MM/yyyy' }} · {{ o.memberCount }} miembro(s)</small></td>
                <td>@if (o.requestedBy) { {{ o.requestedBy.name }}<br /><small>{{ o.requestedBy.email }}</small> } @else { <small>Cuenta eliminada</small> }</td>
                <td>
                  @for (d of o.domains; track d.domain) {
                    <div><small>{{ d.domain }}</small> @if (d.verified) { <span class="badge">verificado</span> } @else { <span class="badge warn">sin verificar</span> }</div>
                  } @empty { <small>—</small> }
                </td>
                <td><span class="badge" [class.warn]="o.status === 'PENDING'" [class.off]="o.status === 'SUSPENDED'">{{ statusLabel[o.status] }}</span></td>
                <td class="actions">
                  @if (o.status === 'PENDING') {
                    <button type="button" class="small" [disabled]="busy()" (click)="approve(o)">Aprobar</button>
                    <button type="button" class="small danger" [disabled]="busy()" (click)="reject(o)">Rechazar</button>
                  }
                  @if (o.status === 'ACTIVE') { <button type="button" class="small danger" [disabled]="busy()" (click)="suspend(o)">Suspender</button> }
                  @if (o.status === 'SUSPENDED') { <button type="button" class="small" [disabled]="busy()" (click)="reactivate(o)">Reactivar</button> }
                </td>
              </tr>
            } @empty {
              <tr><td colspan="5"><small>No hay organizaciones.</small></td></tr>
            }
          </tbody>
        </table>
      </section>
      <p><a routerLink="/admin">← Administración</a></p>
    </div>
  `,
})
export class AdminOrgs {
  private readonly org = inject(OrgService);
  private readonly sudoBar = viewChild(SudoBar);

  protected readonly statusLabel = STATUS_LABEL;
  protected readonly orgs = signal<PlatformOrg[]>([]);
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly error = signal('');
  protected readonly filter = new FormControl<'' | OrgStatus>('PENDING', { nonNullable: true });
  protected readonly reason = new FormControl('', { nonNullable: true });

  constructor() {
    void this.reload();
  }

  async reload() {
    try {
      this.orgs.set(await this.org.platformOrgs(this.filter.value || undefined));
    } catch (e) {
      this.error.set(errorMessage(e));
    }
  }

  private reasonText() {
    return this.reason.value.trim() || undefined;
  }

  approve(o: PlatformOrg) {
    return this.run(async () => {
      await this.org.approveOrg(o.id);
      this.message.set(`${o.name} aprobada.`);
    });
  }

  reject(o: PlatformOrg) {
    return this.run(async () => {
      await this.org.rejectOrg(o.id, this.reasonText());
      this.message.set(`${o.name} rechazada.`);
    });
  }

  suspend(o: PlatformOrg) {
    return this.run(async () => {
      await this.org.suspendOrg(o.id, this.reasonText());
      this.message.set(`${o.name} suspendida.`);
    });
  }

  reactivate(o: PlatformOrg) {
    return this.run(async () => {
      await this.org.reactivateOrg(o.id);
      this.message.set(`${o.name} reactivada.`);
    });
  }

  private async run(action: () => Promise<void>) {
    this.busy.set(true);
    this.message.set('');
    this.error.set('');
    try {
      await action();
      this.reason.reset();
    } catch (e) {
      if (isReauthRequired(e)) {
        this.error.set('Confirma tu identidad arriba (contraseña y código) y vuelve a intentarlo.');
        await this.sudoBar()?.refresh();
      } else {
        this.error.set(errorMessage(e));
      }
    } finally {
      this.busy.set(false);
    }
    await this.reload();
  }
}
