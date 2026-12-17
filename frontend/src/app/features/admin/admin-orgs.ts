import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AdminService, capabilitiesFor, isReauthRequired, type Role } from '../../core/admin.service';
import { errorMessage } from '../../core/auth.service';
import {
  OrgService,
  OrgStatus,
  PlanView,
  PlatformOrg,
  STATUS_LABEL,
  SUB_ACTION_LABEL,
  SUB_STATUS_LABEL,
  SubscriptionHistoryEntry,
  subscriptionChanges,
  usd,
  type SubscriptionChange,
  type SubscriptionStatus,
} from '../../core/org.service';
import { SudoBar } from '../shared/sudo-bar';

/**
 * Organizaciones vistas por la plataforma: aprobar, rechazar, suspender, reactivar y asignar su plan.
 * No muestra empleados ni resultados. Soporte solo mira: no ve estos botones (y la API se lo niega igual).
 */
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
          <thead><tr><th>Organización</th><th>Solicitó</th><th>Dominios</th><th>Estado</th><th>Plan</th><th>Acciones</th></tr></thead>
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
                <td>
                  @if (o.subscription; as s) {
                    <strong>{{ s.planName }}</strong> <span class="badge" [class.warn]="s.status !== 'ACTIVE'">{{ subStatusLabel[s.status] }}</span><br />
                    <small [class.warn-text]="s.seatsUsed >= s.seatsPurchased">{{ s.seatsUsed }}/{{ s.seatsPurchased }} puestos</small>
                    <small> · {{ money(s.priceCentsPerSeat) }}/persona</small>
                    @if (s.trialEndsAt) { <br /><small>prueba hasta {{ s.trialEndsAt | date: 'dd/MM/yyyy' }}</small> }
                    @if (s.currentPeriodEnd) { <br /><small>vence {{ s.currentPeriodEnd | date: 'dd/MM/yyyy' }}</small> }
                    @if (s.note) { <br /><small class="note">{{ s.note }}</small> }
                  } @else {
                    <small>Sin plan</small>
                  }
                </td>
                <td class="actions">
                  @if (caps().orgDecide) {
                    @if (o.status === 'PENDING') {
                      <button type="button" class="small" [disabled]="busy()" (click)="approve(o)">Aprobar</button>
                      <button type="button" class="small danger" [disabled]="busy()" (click)="reject(o)">Rechazar</button>
                    }
                    @if (o.status === 'ACTIVE') { <button type="button" class="small danger" [disabled]="busy()" (click)="suspend(o)">Suspender</button> }
                    @if (o.status === 'SUSPENDED') { <button type="button" class="small" [disabled]="busy()" (click)="reactivate(o)">Reactivar</button> }
                  }
                  @if (caps().billing) { <button type="button" class="small" [disabled]="busy()" (click)="edit(o)">Plan…</button> }
                  <button type="button" class="small" [disabled]="busy()" (click)="showHistory(o)">Historial</button>
                </td>
              </tr>
              @if (editing() === o.id) {
                <tr>
                  <td colspan="6">
                    <form class="plan-form" [formGroup]="form" (ngSubmit)="save(o)">
                      <h4>Plan de {{ o.name }}</h4>
                      <div class="row">
                        <label>
                          Plan
                          <select formControlName="planCode">
                            @for (p of plans(); track p.code) {
                              <option [value]="p.code">{{ p.name }} — {{ money(p.priceCentsPerSeat) }}/persona · mín. {{ p.minSeats }}@if (!p.sellable) { (no se vende aún) }</option>
                            }
                          </select>
                        </label>
                        <label>Puestos contratados <input type="number" formControlName="seatsPurchased" min="1" max="100000" /></label>
                        <label>
                          Estado
                          <select formControlName="status">
                            <option value="TRIALING">En prueba</option>
                            <option value="ACTIVE">Al día</option>
                          </select>
                        </label>
                      </div>
                      <div class="row">
                        <label>Fin de la prueba <input type="date" formControlName="trialEndsAt" /></label>
                        <label>Vencimiento <input type="date" formControlName="currentPeriodEnd" /></label>
                        <label>Nota interna <input formControlName="note" maxlength="200" placeholder="Ej.: pagó por transferencia, factura 0001" /></label>
                      </div>
                      <p><small>El precio se copia del plan al cambiarlo y queda congelado: subir la tarifa no reescribe lo pactado. Cada cambio pide tu contraseña y queda en el historial.</small></p>
                      <div class="row">
                        <button type="submit" [disabled]="busy()">Guardar plan</button>
                        <button type="button" class="secondary" [disabled]="busy()" (click)="editing.set(null)">Cancelar</button>
                      </div>
                    </form>
                  </td>
                </tr>
              }
              @if (historyOf() === o.id) {
                <tr>
                  <td colspan="6">
                    <h4>Historial de {{ o.name }}</h4>
                    @for (h of historyLines(); track h.id) {
                      <div class="change">
                        <small>{{ h.createdAt | date: 'dd/MM/yyyy HH:mm' }} · <strong>{{ actionLabel[h.action] ?? h.action }}</strong> · {{ h.actor }}</small>
                        <ul>
                          @for (c of h.lines; track c.label) {
                            <li>
                              <small>{{ c.label }}: @if (c.from !== null) { <span class="note">{{ c.from }}</span> → }<strong>{{ c.to }}</strong></small>
                            </li>
                          } @empty {
                            <li><small>No cambió ningún dato.</small></li>
                          }
                        </ul>
                      </div>
                    } @empty { <small>Sin cambios todavía.</small> }
                    <p><button type="button" class="small secondary" (click)="historyOf.set(null)">Cerrar</button></p>
                  </td>
                </tr>
              }
            } @empty {
              <tr><td colspan="6"><small>No hay organizaciones.</small></td></tr>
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
  private readonly admin = inject(AdminService);
  private readonly sudoBar = viewChild(SudoBar);

  protected readonly statusLabel = STATUS_LABEL;
  protected readonly subStatusLabel = SUB_STATUS_LABEL;
  protected readonly actionLabel = SUB_ACTION_LABEL;
  protected readonly money = usd;
  protected readonly orgs = signal<PlatformOrg[]>([]);
  protected readonly plans = signal<PlanView[]>([]);
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly error = signal('');
  protected readonly filter = new FormControl<'' | OrgStatus>('PENDING', { nonNullable: true });
  protected readonly reason = new FormControl('', { nonNullable: true });
  /** Qué organización se está editando o cuyo historial se mira (null = ninguna). */
  protected readonly editing = signal<string | null>(null);
  protected readonly historyOf = signal<string | null>(null);
  protected readonly history = signal<SubscriptionHistoryEntry[]>([]);
  private readonly role = signal<Role | null>(null);
  protected readonly caps = computed(() => capabilitiesFor(this.role()));
  /** Códigos del catálogo a nombres, para que el historial diga "Básico" y no "BASICO". */
  private readonly planNames = computed(() => Object.fromEntries(this.plans().map((p) => [p.code, p.name])));
  /** Cada registro del historial con el detalle de qué cambió, dato por dato. */
  protected readonly historyLines = computed(() => this.history().map((h) => ({ ...h, lines: subscriptionChanges(h, this.planNames()) })));

  protected readonly form = new FormGroup({
    planCode: new FormControl('PRUEBA', { nonNullable: true }),
    seatsPurchased: new FormControl(10, { nonNullable: true }),
    status: new FormControl<SubscriptionStatus>('TRIALING', { nonNullable: true }),
    trialEndsAt: new FormControl('', { nonNullable: true }),
    currentPeriodEnd: new FormControl('', { nonNullable: true }),
    note: new FormControl('', { nonNullable: true }),
  });

  constructor() {
    void this.load();
  }

  private async load() {
    try {
      this.role.set((await this.admin.me()).role);
      this.plans.set(await this.org.plans());
    } catch {
      // Si no se puede leer el catálogo, la lista sigue funcionando: solo no se podrá editar el plan.
    }
    await this.reload();
  }

  async reload() {
    try {
      this.orgs.set(await this.org.platformOrgs(this.filter.value || undefined));
    } catch (e) {
      this.error.set(errorMessage(e));
    }
  }

  /** Abre el panel con lo que la empresa tiene hoy. */
  edit(o: PlatformOrg) {
    this.historyOf.set(null);
    this.editing.set(o.id);
    const s = o.subscription;
    const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '');
    this.form.reset({
      planCode: s?.planCode ?? 'PRUEBA',
      seatsPurchased: s?.seatsPurchased ?? 10,
      status: s?.status ?? 'TRIALING',
      trialEndsAt: day(s?.trialEndsAt ?? null),
      currentPeriodEnd: day(s?.currentPeriodEnd ?? null),
      note: s?.note ?? '',
    });
  }

  save(o: PlatformOrg) {
    const v = this.form.getRawValue();
    // Una fecha vacía se manda como null a propósito: así se puede quitar un vencimiento.
    const changes: SubscriptionChange = {
      planCode: v.planCode,
      seatsPurchased: Number(v.seatsPurchased),
      status: v.status,
      trialEndsAt: v.trialEndsAt ? new Date(`${v.trialEndsAt}T12:00:00`).toISOString() : null,
      currentPeriodEnd: v.currentPeriodEnd ? new Date(`${v.currentPeriodEnd}T12:00:00`).toISOString() : null,
      note: v.note.trim(),
    };
    return this.run(async () => {
      const plan = await this.org.setSubscription(o.id, changes);
      this.editing.set(null);
      this.message.set(`${o.name}: plan ${plan.planName} con ${plan.seatsPurchased} puestos.`);
    });
  }

  async showHistory(o: PlatformOrg) {
    this.editing.set(null);
    this.error.set('');
    try {
      this.history.set(await this.org.subscriptionHistory(o.id));
      this.historyOf.set(o.id);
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
