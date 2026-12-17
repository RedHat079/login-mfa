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
  ORG_MEMBER_ARCHIVED: 'Se dio de baja a una persona',
  ORG_MEMBER_REACTIVATED: 'Se reactivó a una persona',
  ORG_ADMIN_TRANSFERRED: 'Se traspasó la administración',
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
        @if (d.membership?.archived) {
          <section>
            <p class="error">
              <strong>Tu acceso a esta organización está desactivado.</strong>
              @if (d.membership!.archivedAt) { <br /><small>Desde el {{ d.membership!.archivedAt | date: 'dd/MM/yyyy' }}.</small> }
            </p>
            <p>
              <small>
                No recibirás simulaciones ni lecciones de {{ d.org?.name }} y no puedes usar su apartado. Tu cuenta personal no cambió y tu historial se
                conserva por si te reactivan. Si crees que es un error, habla con quien administra la organización.
              </small>
            </p>
            <p><a routerLink="/org">← Ir a mi organización</a> <small>(desde ahí puedes salirte si ya no trabajas ahí)</small></p>
          </section>
        }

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
            <h3>Personas</h3>
            <p>
              <small>
                Cuando alguien deja la empresa, <strong>dale de baja</strong>: pierde el acceso y libera su puesto, pero su historial se conserva y los
                informes de las campañas pasadas no cambian. Si vuelve, se reactiva con su mismo rol.
              </small>
            </p>
            <table>
              <thead><tr><th>Persona</th><th>Rol</th><th>Aviso</th><th>Acciones</th></tr></thead>
              <tbody>
                @for (m of members(); track m.id) {
                  <tr [class.disabled]="m.archived">
                    <td>
                      <strong>{{ m.name }}</strong>{{ m.you ? ' (tú)' : '' }}
                      @if (m.archived) { <span class="badge off">De baja</span> }
                      <br /><small>{{ m.email }}</small>
                      @if (m.archived && m.archivedAt) {
                        <br /><small>desde el {{ m.archivedAt | date: 'dd/MM/yyyy' }}@if (m.archiveReason) { · <span class="note">{{ m.archiveReason }}</span> }</small>
                      }
                    </td>
                    <td>
                      @if (can(d, 'member:role') && !m.you && !m.archived) {
                        <select [disabled]="busy()" (change)="changeRole(m, $any($event.target).value)" [attr.aria-label]="'Rol de ' + m.email">
                          @for (r of roles; track r) { <option [value]="r" [selected]="r === m.role">{{ roleLabel[r] }}</option> }
                        </select>
                      } @else { {{ roleLabel[m.role] }} }
                    </td>
                    <td>
                      @if (m.archived) { <small>—</small> } @else if (m.noticeCurrent) { <span class="badge">Al día</span> } @else { <span class="badge warn">Pendiente</span> }
                    </td>
                    <td class="actions">
                      @if (!m.you) {
                        @if (m.archived) {
                          @if (can(d, 'member:archive')) { <button type="button" class="small" [disabled]="busy()" (click)="reactivate(m)">Reactivar</button> }
                          @if (can(d, 'member:remove')) { <button type="button" class="small danger" [disabled]="busy()" (click)="removeMember(m)">Quitar definitivamente</button> }
                        } @else {
                          @if (can(d, 'member:archive')) { <button type="button" class="small secondary" [disabled]="busy()" (click)="askArchive(m)">Dar de baja</button> }
                          @if (can(d, 'member:transfer')) { <button type="button" class="small secondary" [disabled]="busy()" (click)="askTransfer(m)">Pasarle la administración</button> }
                        }
                      }
                    </td>
                  </tr>
                  @if (archiving() === m.id) {
                    <tr>
                      <td colspan="4">
                        <form class="plan-form" (ngSubmit)="archive(m)">
                          <h4>Dar de baja a {{ m.name }}</h4>
                          <p><small>Perderá el acceso y liberará su puesto. Se le avisa por correo. Su historial se conserva y puedes reactivarla cuando quieras.</small></p>
                          <div class="row">
                            <label>Motivo (opcional, solo lo ve tu empresa) <input [formControl]="reasonCtrl" maxlength="200" placeholder="Ej.: dejó la empresa en diciembre" /></label>
                          </div>
                          <div class="row">
                            <button type="submit" class="small danger" [disabled]="busy()">Confirmar la baja</button>
                            <button type="button" class="small secondary" [disabled]="busy()" (click)="archiving.set(null)">Cancelar</button>
                          </div>
                        </form>
                      </td>
                    </tr>
                  }
                  @if (transferring() === m.id) {
                    <tr>
                      <td colspan="4">
                        <form class="plan-form" (ngSubmit)="transfer(m)">
                          <h4>Pasarle la administración a {{ m.name }}</h4>
                          <p class="warn-text">
                            <small>{{ m.name }} pasará a administrar la organización y tú dejarás de hacerlo. Solo esa persona podrá devolvértela.</small>
                          </p>
                          <div class="row">
                            <label>
                              Tú te quedas como
                              <select [formControl]="myNewRoleCtrl" aria-label="Mi rol después del traspaso">
                                <option value="EMPLOYEE">Empleado</option>
                                <option value="REPORT_VIEWER">Lector de reportes</option>
                                <option value="CAMPAIGN_MANAGER">Gestor de campañas</option>
                              </select>
                            </label>
                          </div>
                          <div class="row">
                            <button type="submit" class="small danger" [disabled]="busy()">Confirmar el traspaso</button>
                            <button type="button" class="small secondary" [disabled]="busy()" (click)="transferring.set(null)">Cancelar</button>
                          </div>
                        </form>
                      </td>
                    </tr>
                  }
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
  /** A quién se está dando de baja o a quién se le traspasa la administración (null = a nadie). */
  protected readonly archiving = signal<string | null>(null);
  protected readonly transferring = signal<string | null>(null);
  protected readonly reasonCtrl = this.fb.control('');
  protected readonly myNewRoleCtrl = this.fb.control<'CAMPAIGN_MANAGER' | 'REPORT_VIEWER' | 'EMPLOYEE'>('EMPLOYEE');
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

  askArchive(m: OrgMemberView) {
    this.transferring.set(null);
    this.reasonCtrl.setValue('');
    this.archiving.set(m.id);
  }

  async archive(m: OrgMemberView) {
    const reason = this.reasonCtrl.value.trim();
    await this.run(async () => {
      await this.org.archiveMember(m.id, reason || undefined);
      this.archiving.set(null);
      this.message.set(`${m.name} quedó de baja. Su puesto está libre y su historial se conserva.`);
    });
  }

  async reactivate(m: OrgMemberView) {
    await this.run(async () => {
      await this.org.reactivateMember(m.id);
      this.message.set(`${m.name} vuelve a tener acceso, con su rol de antes.`);
    });
  }

  askTransfer(m: OrgMemberView) {
    this.archiving.set(null);
    this.myNewRoleCtrl.setValue('EMPLOYEE');
    this.transferring.set(m.id);
  }

  async transfer(m: OrgMemberView) {
    const myNewRole = this.myNewRoleCtrl.value;
    await this.run(async () => {
      await this.org.transferAdmin(m.id, myNewRole);
      this.transferring.set(null);
      this.message.set(`${m.name} administra ahora la organización. Tú te quedaste como ${ROLE_LABEL[myNewRole].toLowerCase()}.`);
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
