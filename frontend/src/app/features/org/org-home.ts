import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormControl, NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { errorMessage } from '../../core/auth.service';
import { OrgOverview, OrgService, ROLE_LABEL, STATUS_LABEL, can, noticeFor } from '../../core/org.service';

/** "Mi organización": solicitar una, ver las invitaciones, leer el aviso, y salir. */
@Component({
  selector: 'app-org-home',
  imports: [ReactiveFormsModule, RouterLink, DatePipe],
  template: `
    <div class="admin">
      <h2>Mi organización</h2>
      @if (message()) { <p class="ok">{{ message() }}</p> }
      @if (error()) { <p class="error">{{ error() }}</p> }

      @if (data(); as d) {
        @if (d.org && d.membership) {
          <section>
            <h3>{{ d.org.name }} <span class="badge" [class.warn]="d.org.status !== 'ACTIVE'">{{ statusLabel[d.org.status] }}</span></h3>
            <p><small>Tu rol: <strong>{{ roleLabel[d.membership.role] }}</strong></small></p>
            @if (d.org.status === 'PENDING') {
              <p><small>La plataforma está revisando la solicitud. Mientras tanto puedes preparar el nombre y los dominios; invitar a tu equipo será posible cuando se apruebe.</small></p>
            }
            @if (d.org.status === 'SUSPENDED') {
              <p class="error">La organización está suspendida: solo puedes consultar su información y salir de ella.</p>
            }
            @if (d.membership.archived) {
              <p class="error">
                <strong>Tu acceso a esta organización está desactivado.</strong>
                @if (d.membership.archivedAt) { <br /><small>Desde el {{ d.membership.archivedAt | date: 'dd/MM/yyyy' }}.</small> }
              </p>
              <p>
                <small>
                  No recibirás sus simulaciones ni sus lecciones y no puedes usar su apartado. Tu cuenta personal no cambió y tu historial se conserva por si
                  te reactivan. Si crees que es un error, habla con quien administra la organización; si ya no trabajas ahí, puedes salirte abajo.
                </small>
              </p>
            }
          </section>

          <section>
            <h3>Aviso de entrenamiento</h3>
            @for (line of d.org.notice; track $index) { <p>{{ line }}</p> }
            @if (!d.membership.noticeCurrent) {
              <p class="error">El aviso cambió desde la última vez que lo aceptaste. Léelo y acéptalo para seguir participando.</p>
              <button type="button" [disabled]="busy()" (click)="acceptNotice()">Acepto el aviso actualizado</button>
            }
          </section>

          <section>
            @if (can(d, 'training:report') && d.org.status !== 'PENDING') { <p><a routerLink="/org/training">🎓 Capacitación de la organización</a></p> }
            @if (can(d, 'template:read') && d.org.status === 'ACTIVE') { <p><a routerLink="/org/simulations">✉ Plantillas de simulación</a></p> }
            @if (canManage(d)) { <p><a routerLink="/org/manage">⚙ Administrar la organización</a></p> }
            @if (can(d, 'myorg:cancel')) {
              <button type="button" class="secondary" [disabled]="busy()" (click)="cancel()">Retirar la solicitud</button>
            }
            @if (!confirmLeave()) {
              <button type="button" class="secondary" [disabled]="busy()" (click)="confirmLeave.set(true)">Salir de la organización</button>
            } @else {
              <p class="error">¿Seguro? Dejarás de recibir sus lecciones y simulaciones.</p>
              <button type="button" class="danger" [disabled]="busy()" (click)="leave()">Sí, salir</button>
              <button type="button" class="secondary" (click)="confirmLeave.set(false)">No</button>
            }
          </section>
        } @else {
          @if (d.invitations.length > 0) {
            <section>
              <h3>Invitaciones</h3>
              @for (i of d.invitations; track i.id) {
                <div class="reset" style="display:block">
                  <strong>{{ i.orgName }}</strong> <small>te invita como {{ roleLabel[i.role] }} · vence {{ i.expiresAt | date: 'dd/MM/yyyy' }}</small>
                  <div>@for (line of i.notice; track $index) { <p><small>{{ line }}</small></p> }</div>
                  <label><input type="checkbox" [checked]="accepted().has(i.id)" (change)="toggle(i.id, $any($event.target).checked)" /> He leído el aviso y lo acepto</label>
                  <div class="actions">
                    <button type="button" class="small" [disabled]="busy() || !accepted().has(i.id)" (click)="accept(i.id)">Aceptar</button>
                    <button type="button" class="small secondary" [disabled]="busy()" (click)="decline(i.id)">Rechazar</button>
                  </div>
                </div>
              }
            </section>
          }

          <section>
            <h3>Solicitar una organización</h3>
            <p><small>Una empresa entrena a su equipo contra el phishing. Una persona de la plataforma revisa cada solicitud antes de activarla. Solo puedes pertenecer a una organización.</small></p>
            <form [formGroup]="createForm" (ngSubmit)="create()">
              <input formControlName="name" placeholder="Nombre de la organización" maxlength="80" />
              <div>@for (line of preview(); track $index) { <p><small>{{ line }}</small></p> }</div>
              <label><input type="checkbox" [formControl]="acceptCreate" /> He leído el aviso y lo acepto</label>
              <button type="submit" [disabled]="createForm.invalid || !acceptCreate.value || busy()">Solicitar</button>
            </form>
          </section>
        }
      }
      <p><a routerLink="/welcome">← Volver</a></p>
    </div>
  `,
})
export class OrgHome {
  private readonly org = inject(OrgService);
  private readonly router = inject(Router);
  private readonly fb = inject(NonNullableFormBuilder);

  protected readonly roleLabel = ROLE_LABEL;
  protected readonly statusLabel = STATUS_LABEL;
  protected readonly can = can;
  protected readonly data = signal<OrgOverview | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly error = signal('');
  protected readonly confirmLeave = signal(false);
  protected readonly accepted = signal<Set<string>>(new Set());

  protected readonly createForm = this.fb.group({ name: ['', [Validators.required, Validators.minLength(3), Validators.maxLength(80)]] });
  protected readonly acceptCreate = new FormControl(false, { nonNullable: true });

  constructor() {
    void this.reload();
  }

  protected preview() {
    return noticeFor(this.createForm.controls.name.value.trim());
  }

  protected canManage(d: OrgOverview) {
    return can(d, 'member:read') || can(d, 'domain:read') || can(d, 'myorg:update');
  }

  protected toggle(id: string, on: boolean) {
    const next = new Set(this.accepted());
    if (on) next.add(id);
    else next.delete(id);
    this.accepted.set(next);
  }

  async create() {
    await this.run(async () => {
      await this.org.create(this.createForm.controls.name.value.trim());
      this.createForm.reset();
      this.acceptCreate.setValue(false);
      this.message.set('Solicitud enviada. Te avisaremos por correo cuando se revise.');
    });
  }

  async accept(id: string) {
    await this.run(async () => {
      await this.org.acceptInvitation(id);
      this.message.set('Te uniste a la organización.');
    });
  }

  async decline(id: string) {
    await this.run(async () => {
      await this.org.declineInvitation(id);
      this.message.set('Invitación rechazada.');
    });
  }

  async acceptNotice() {
    await this.run(async () => {
      await this.org.acceptNotice();
      this.message.set('Aviso aceptado.');
    });
  }

  async cancel() {
    await this.run(async () => {
      await this.org.cancel();
      this.message.set('Solicitud retirada.');
    });
  }

  async leave() {
    await this.run(async () => {
      await this.org.leave();
      this.confirmLeave.set(false);
      this.message.set('Saliste de la organización.');
    });
  }

  private async run(action: () => Promise<void>) {
    this.busy.set(true);
    this.message.set('');
    this.error.set('');
    try {
      await action();
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
    await this.reload();
  }

  private async reload() {
    try {
      this.data.set(await this.org.overview());
    } catch {
      await this.router.navigateByUrl('/login');
    }
  }
}
