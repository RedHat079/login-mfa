import { DatePipe } from '@angular/common';
import { Component, inject, signal, viewChild } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { isReauthRequired } from '../../core/admin.service';
import { errorMessage } from '../../core/auth.service';
import {
  ORG_ROLES,
  OrgAuditEntry,
  OrgDomainView,
  OrgMemberView,
  OrgOverview,
  OrgPendingInvite,
  OrgRole,
  OrgService,
  ROLE_LABEL,
  STATUS_LABEL,
  SUB_STATUS_LABEL,
  Visibility,
  can,
  usd,
} from '../../core/org.service';
import { SudoBar } from '../shared/sudo-bar';

const AUDIT_LABEL: Record<string, string> = {
  ORG_REQUESTED: 'Se solicitó la organización',
  ORG_APPROVED: 'Aprobada',
  ORG_REJECTED: 'Rechazada',
  ORG_SUSPENDED: 'Suspendida',
  ORG_REACTIVATED: 'Reactivada',
  ORG_UPDATED: 'Ajustes cambiados',
  ORG_DOMAIN_ADDED: 'Dominio añadido',
  ORG_DOMAIN_VERIFIED: 'Dominio verificado',
  ORG_DOMAIN_REMOVED: 'Dominio quitado',
  ORG_MEMBER_INVITED: 'Invitación enviada',
  ORG_INVITE_REVOKED: 'Invitación retirada o rechazada',
  ORG_MEMBER_JOINED: 'Se unió una persona',
  ORG_MEMBER_REMOVED: 'Se quitó a una persona',
  ORG_MEMBER_ROLE_CHANGED: 'Cambio de rol',
  ORG_MEMBER_LEFT: 'Salió una persona',
  ORG_NOTICE_ACCEPTED: 'Aviso aceptado',
  ORG_SUBSCRIPTION_CHANGED: 'Plan o suscripción',
};

/** Administración de la organización: ajustes, dominios, miembros, invitaciones y registro de actividad. */
@Component({
  selector: 'app-org-manage',
  imports: [ReactiveFormsModule, RouterLink, DatePipe, SudoBar],
  template: `
    <div class="admin">
      <h2>Administrar la organización</h2>
      @if (data(); as d) {
        <p><small>{{ d.org?.name }} · {{ statusLabel[d.org!.status] }}</small></p>
      }
      @if (message()) { <p class="ok">{{ message() }}</p> }
      @if (error()) { <p class="error">{{ error() }}</p> }

      <app-sudo-bar />

      @if (data(); as d) {
        @if (can(d, 'myorg:billing-read')) {
          <section>
            <h3>Tu plan</h3>
            @if (d.plan; as p) {
              <p>
                <strong>{{ p.planName }}</strong> · <span class="badge" [class.warn]="p.status !== 'ACTIVE'">{{ subStatusLabel[p.status] }}</span>
                @if (p.priceCentsPerSeat > 0) { <small> · {{ money(p.priceCentsPerSeat) }} por persona al mes</small> }
              </p>
              <p>
                <strong>{{ p.seatsUsed }} de {{ p.seatsPurchased }}</strong> puestos ocupados
                <small>(cuentan las invitaciones sin aceptar)</small>
                @if (p.seatsAvailable > 0) { <small> · quedan {{ p.seatsAvailable }}</small> }
              </p>
              @if (p.seatsFull) {
                <p class="error">
                  Ocupaste todos los puestos de tu plan. Todavía puedes invitar a {{ p.seatsAvailable }} persona(s) más por el margen incluido;
                  después necesitarás ampliarlo.
                </p>
              }
              <p>
                @if (p.campaignsPerMonth !== null) {
                  <small>Campañas del periodo: {{ p.campaignsUsed }} de {{ p.campaignsPerMonth }}.</small>
                } @else {
                  <small>Campañas: sin límite.</small>
                }
                @if (p.trialEndsAt) { <small> · Tu prueba termina el {{ p.trialEndsAt | date: 'dd/MM/yyyy' }}.</small> }
                @if (p.currentPeriodEnd) { <small> · Vence el {{ p.currentPeriodEnd | date: 'dd/MM/yyyy' }}.</small> }
              </p>
              <p><small>Para ampliar o cambiar tu plan, escríbenos: por ahora lo hacemos nosotros a mano.</small></p>
            } @else {
              <p><small>Tu empresa todavía no tiene un plan asignado. Escríbenos para activarlo.</small></p>
            }
          </section>
        }
        @if (can(d, 'myorg:update')) {
          <section>
            <h3>Ajustes</h3>
            <form [formGroup]="settingsForm" (ngSubmit)="saveSettings()">
              <input formControlName="name" maxlength="80" aria-label="Nombre" />
              <select formControlName="visibility" aria-label="Qué ve la organización de los resultados">
                <option value="AGGREGATE">Resultados solo como totales (recomendado)</option>
                <option value="NAMED">Resultados con nombre de cada persona</option>
              </select>
              <small>Si cambias lo que ve la organización, todas las personas deberán aceptar el aviso de nuevo.</small>
              <button type="submit" [disabled]="settingsForm.invalid || busy()">Guardar</button>
            </form>
          </section>
        }

        @if (can(d, 'domain:read')) {
          <section>
            <h3>Dominios</h3>
            <p><small>Solo se puede invitar a correos de un dominio verificado. Demuestras que es tuyo creando un registro DNS.</small></p>
            @for (dom of domains(); track dom.id) {
              <div class="reset" style="display:block">
                <strong>{{ dom.domain }}</strong>
                @if (dom.verified) { <span class="badge">Verificado</span> } @else { <span class="badge warn">Sin verificar</span> }
                @if (dom.record) {
                  <p><small>Crea este registro en el DNS de {{ dom.domain }} y pulsa Verificar (puede tardar unos minutos):</small><br />
                    <small>Tipo <strong>{{ dom.record.type }}</strong> · Nombre <strong>{{ dom.record.host }}</strong></small><br />
                    <small>Valor <code>{{ dom.record.value }}</code></small></p>
                }
                <div class="actions">
                  @if (!dom.verified) { <button type="button" class="small" [disabled]="busy()" (click)="verifyDomain(dom)">Verificar</button> }
                  <button type="button" class="small secondary" [disabled]="busy()" (click)="removeDomain(dom)">Quitar</button>
                </div>
              </div>
            } @empty {
              <p><small>Aún no hay dominios.</small></p>
            }
            @if (can(d, 'domain:manage')) {
              <form [formGroup]="domainForm" (ngSubmit)="addDomain()" class="row">
                <input formControlName="domain" placeholder="miempresa.com" maxlength="253" />
                <button type="submit" class="small" [disabled]="domainForm.invalid || busy()">Añadir dominio</button>
              </form>
            }
          </section>
        }

        @if (can(d, 'member:read')) {
          <section>
            <h3>Miembros</h3>
            <table>
              <thead><tr><th>Persona</th><th>Rol</th><th>Aviso</th><th></th></tr></thead>
              <tbody>
                @for (m of members(); track m.id) {
                  <tr>
                    <td><strong>{{ m.name }}</strong>{{ m.you ? ' (tú)' : '' }}<br /><small>{{ m.email }}</small></td>
                    <td>
                      @if (can(d, 'member:role') && !m.you) {
                        <select [disabled]="busy()" (change)="changeRole(m, $any($event.target).value)" [attr.aria-label]="'Rol de ' + m.email">
                          @for (r of roles; track r) { <option [value]="r" [selected]="r === m.role">{{ roleLabel[r] }}</option> }
                        </select>
                      } @else { {{ roleLabel[m.role] }} }
                    </td>
                    <td>@if (m.noticeCurrent) { <span class="badge">Al día</span> } @else { <span class="badge warn">Pendiente</span> }</td>
                    <td>@if (can(d, 'member:remove') && !m.you) { <button type="button" class="small danger" [disabled]="busy()" (click)="removeMember(m)">Quitar</button> }</td>
                  </tr>
                }
              </tbody>
            </table>
          </section>
        }

        @if (can(d, 'member:invite')) {
          <section>
            <h3>Invitar</h3>
            <p><small>La persona verá la invitación al iniciar sesión con ese correo (debe ser de un dominio verificado). Vale 7 días.</small></p>
            <form [formGroup]="inviteForm" (ngSubmit)="invite()" class="row">
              <input formControlName="email" type="email" placeholder="persona@miempresa.com" maxlength="254" />
              <select formControlName="role" aria-label="Rol">
                @for (r of roles; track r) { <option [value]="r">{{ roleLabel[r] }}</option> }
              </select>
              <button type="submit" class="small" [disabled]="inviteForm.invalid || busy()">Invitar</button>
            </form>
            @for (i of invitations(); track i.id) {
              <div class="reset">
                <small>{{ i.email }} · {{ roleLabel[i.role] }} · vence {{ i.expiresAt | date: 'dd/MM HH:mm' }}</small>
                <button type="button" class="small secondary" [disabled]="busy()" (click)="revoke(i)">Retirar</button>
              </div>
            }
          </section>
        }

        @if (can(d, 'myorg:audit-read')) {
          <section>
            <h3>Registro de actividad</h3>
            <table>
              <thead><tr><th>Cuándo</th><th>Qué</th><th>Quién</th></tr></thead>
              <tbody>
                @for (e of audit(); track e.id) {
                  <tr>
                    <td>{{ e.createdAt | date: 'dd/MM/yyyy HH:mm' }}</td>
                    <td>{{ auditLabel[e.type] ?? e.type }}@if (e.outcome === 'FAILURE') { <span class="badge off">Falló</span> }</td>
                    <td>{{ e.actor }}</td>
                  </tr>
                }
              </tbody>
            </table>
            @if (moreAudit()) { <button type="button" class="secondary" [disabled]="busy()" (click)="loadMoreAudit()">Ver más</button> }
          </section>
        }
      }
      <p><a routerLink="/org">← Mi organización</a></p>
    </div>
  `,
})
export class OrgManage {
  private readonly org = inject(OrgService);
  private readonly router = inject(Router);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly sudoBar = viewChild(SudoBar);

  protected readonly roles = ORG_ROLES;
  protected readonly roleLabel = ROLE_LABEL;
  protected readonly statusLabel = STATUS_LABEL;
  protected readonly subStatusLabel = SUB_STATUS_LABEL;
  protected readonly money = usd;
  protected readonly auditLabel = AUDIT_LABEL;
  protected readonly can = can;

  protected readonly data = signal<OrgOverview | null>(null);
  protected readonly domains = signal<OrgDomainView[]>([]);
  protected readonly members = signal<OrgMemberView[]>([]);
  protected readonly invitations = signal<OrgPendingInvite[]>([]);
  protected readonly audit = signal<OrgAuditEntry[]>([]);
  protected readonly moreAudit = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly error = signal('');

  protected readonly settingsForm = this.fb.group({
    name: ['', [Validators.required, Validators.minLength(3), Validators.maxLength(80)]],
    visibility: ['AGGREGATE' as Visibility],
  });
  protected readonly domainForm = this.fb.group({ domain: ['', [Validators.required, Validators.maxLength(253)]] });
  protected readonly inviteForm = this.fb.group({
    email: ['', [Validators.required, Validators.email, Validators.maxLength(254)]],
    role: ['EMPLOYEE' as OrgRole],
  });

  constructor() {
    void this.reload();
  }

  async saveSettings() {
    const { name, visibility } = this.settingsForm.getRawValue();
    await this.run(async () => {
      const res = await this.org.settings({ name: name.trim(), resultsVisibility: visibility });
      this.message.set(res.noticeRevisionBumped ? 'Guardado. Todas las personas deberán aceptar el aviso de nuevo.' : 'Guardado.');
    });
  }

  async addDomain() {
    await this.run(async () => {
      await this.org.addDomain(this.domainForm.controls.domain.value);
      this.domainForm.reset();
      this.message.set('Dominio añadido. Crea el registro DNS y verifícalo.');
    });
  }

  async verifyDomain(d: OrgDomainView) {
    await this.run(async () => {
      await this.org.verifyDomain(d.id);
      this.message.set(`${d.domain} verificado.`);
    });
  }

  async removeDomain(d: OrgDomainView) {
    await this.run(async () => {
      await this.org.removeDomain(d.id);
      this.message.set(`${d.domain} quitado.`);
    });
  }

  async invite() {
    const { email, role } = this.inviteForm.getRawValue();
    await this.run(async () => {
      await this.org.invite(email.trim().toLowerCase(), role);
      this.inviteForm.controls.email.reset();
      this.message.set('Invitación enviada.');
    });
  }

  async revoke(i: OrgPendingInvite) {
    await this.run(async () => {
      await this.org.revokeInvitation(i.id);
      this.message.set('Invitación retirada.');
    });
  }

  async changeRole(m: OrgMemberView, role: OrgRole) {
    await this.run(async () => {
      await this.org.changeRole(m.id, role);
      this.message.set(`Ahora ${m.name} es ${ROLE_LABEL[role].toLowerCase()}.`);
    });
  }

  async removeMember(m: OrgMemberView) {
    await this.run(async () => {
      await this.org.removeMember(m.id);
      this.message.set(`${m.name} ya no pertenece a la organización.`);
    });
  }

  async loadMoreAudit() {
    const last = this.audit().at(-1);
    await this.run(async () => {
      const more = await this.org.audit(last?.createdAt);
      this.audit.update((all) => [...all, ...more]);
      this.moreAudit.set(more.length >= 50);
    }, false);
  }

  private async run(action: () => Promise<void>, reload = true) {
    this.busy.set(true);
    this.message.set('');
    this.error.set('');
    try {
      await action();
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
    if (reload) await this.reload();
  }

  private async reload() {
    let overview: OrgOverview;
    try {
      overview = await this.org.overview();
    } catch {
      await this.router.navigateByUrl('/login');
      return;
    }
    if (!overview.org) {
      await this.router.navigateByUrl('/org');
      return;
    }
    this.data.set(overview);
    this.settingsForm.patchValue({ name: overview.org.name, visibility: overview.org.resultsVisibility });
    try {
      if (can(overview, 'domain:read')) this.domains.set(await this.org.domains());
      if (can(overview, 'member:read')) {
        const m = await this.org.members();
        this.members.set(m.members);
        this.invitations.set(m.invitations);
      }
      if (can(overview, 'myorg:audit-read')) {
        const events = await this.org.audit();
        this.audit.set(events);
        this.moreAudit.set(events.length >= 50);
      }
    } catch (e) {
      this.error.set(errorMessage(e));
    }
  }
}
