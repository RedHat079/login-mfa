import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { isReauthRequired } from '../../core/admin.service';
import { errorMessage } from '../../core/auth.service';
import { CampaignResults, CampaignService, CampaignSummary, STATUS_LABEL, canApprove, canCancel, canPause, canResume, startIso } from '../../core/campaign.service';
import { OrgOverview, OrgService, can } from '../../core/org.service';
import { SimulationService, TemplateSummary, DIFFICULTY_LABEL } from '../../core/simulation.service';
import { SudoBar } from '../shared/sudo-bar';

/**
 * Campañas de simulación de la organización: preparar, aprobar (otra persona), frenar y ver resultados.
 * Es solo la interfaz: cada regla (doble aprobación, destinatarios, límites) la aplica el servidor.
 */
@Component({
  selector: 'app-campaigns-page',
  imports: [RouterLink, DatePipe, FormsModule, SudoBar],
  template: `
    <div class="admin">
      <h2>Campañas de simulación</h2>
      <p>
        <small>
          Se envían correos de prueba a las personas de tu organización que aceptaron el aviso y tienen un correo de un dominio verificado. Toda campaña
          la prepara una persona y <strong>la aprueba otra</strong>. Los envíos se reparten al azar durante la ventana elegida.
        </small>
      </p>
      @if (message()) { <p class="ok">{{ message() }}</p> }
      @if (error()) { <p class="error">{{ error() }}</p> }

      @if (canManage() || canApprove()) { <app-sudo-bar /> }

      @if (canStop() && running() > 0) {
        <section>
          <h3>Freno de emergencia</h3>
          <p><small>Pausa de inmediato todas las campañas en marcha. No pide confirmar identidad. Se puede reanudar después.</small></p>
          <button type="button" class="secondary" [disabled]="busy()" (click)="emergency()">⛔ Parar todas las campañas</button>
        </section>
      }

      @if (canManage()) {
        <section>
          <h3>Preparar una campaña</h3>
          <form (ngSubmit)="create()">
            <label>Nombre <input name="name" [(ngModel)]="name" maxlength="80" placeholder="Por ejemplo: Simulacro de enero" /></label>
            <label>
              Plantilla
              <select name="tpl" [(ngModel)]="templateId">
                @for (t of templates(); track t.id) { <option [value]="t.id">{{ t.title }} · {{ difficulty[t.difficulty] }}</option> }
              </select>
            </label>
            <label>
              Repartir los envíos durante
              <select name="win" [(ngModel)]="windowHours">
                @for (h of windows; track h) { <option [ngValue]="h">{{ h }} {{ h === 1 ? 'hora' : 'horas' }}{{ h >= 24 ? ' (' + h / 24 + ' d)' : '' }}</option> }
              </select>
            </label>
            <label>Empezar <small>(vacío = al aprobarla)</small> <input name="start" type="datetime-local" [(ngModel)]="start" /></label>
            <button type="submit" [disabled]="busy() || name.trim().length < 3">Preparar (queda pendiente de aprobación)</button>
          </form>
        </section>
      }

      <section>
        <h3>Campañas</h3>
        @if (campaigns().length === 0) { <p>Todavía no hay campañas.</p> }
        @for (c of campaigns(); track c.id) {
          <div class="reset" style="display:block">
            <strong>{{ c.name }}</strong> <span class="badge" [class.warn]="c.status === 'PAUSED'" [class.off]="c.status === 'CANCELLED'">{{ statusLabel[c.status] }}</span>
            <p>
              <small>
                {{ c.template }} · {{ c.audience }} personas{{ c.status === 'PENDING_APPROVAL' ? ' (estimado)' : '' }} · envíos en {{ c.windowHours }} h desde
                {{ c.startAt | date: 'dd/MM/yyyy HH:mm' }}
              </small>
            </p>
            <div class="actions">
              @if (canApproveIt(c)) { <button type="button" class="small" [disabled]="busy()" (click)="act(c, 'approve')">Aprobar y programar</button> }
              @if (c.status === 'PENDING_APPROVAL' && c.createdByMe && canApprove()) {
                <small>La aprobará otra persona: tú la preparaste.</small>
              }
              @if (pause(c)) { <button type="button" class="small secondary" [disabled]="busy()" (click)="act(c, 'pause')">Pausar</button> }
              @if (resume(c)) { <button type="button" class="small" [disabled]="busy()" (click)="act(c, 'resume')">Reanudar</button> }
              @if (cancel(c)) {
                <button type="button" class="small secondary" [disabled]="busy()" (click)="act(c, 'cancel')">
                  {{ c.status === 'PENDING_APPROVAL' && !c.createdByMe ? 'Rechazar' : 'Cancelar' }}
                </button>
              }
              @if (canRead() && c.status !== 'PENDING_APPROVAL') {
                <button type="button" class="small secondary" [disabled]="busy()" (click)="showResults(c.id)">Ver resultados</button>
              }
            </div>
            @if (results()?.campaign?.id === c.id) {
              @let r = results()!;
              <p><small>Cada vez que abres los resultados queda anotado en el registro de la organización.</small></p>
              @if (r.hidden) {
                <p class="error">Con menos de 3 personas no se muestran cifras, para que unos totales no delaten a nadie.</p>
              } @else if (r.totals; as t) {
                <ul>
                  <li>Correos enviados: <strong>{{ t.sent }}</strong> de {{ t.audience }}{{ t.notSent > 0 ? ' (' + t.notSent + ' no salieron: ya no cumplían las condiciones o falló el envío)' : '' }}</li>
                  <li>Hicieron clic: <strong>{{ t.clicked }}</strong> ({{ t.clickRate }} %)</li>
                  <li>Lo reportaron: <strong>{{ t.reported }}</strong> ({{ t.reportRate }} %){{ t.medianMinutesToReport !== null ? ' · mediana ' + t.medianMinutesToReport + ' min' : '' }}</li>
                  <li><small>Visitas de robots descartadas (filtros de correo, previsualizadores): {{ t.botFiltered }} personas</small></li>
                </ul>
                <p><small>Reportar es la métrica más importante: quien avisa protege a los demás.</small></p>
              }
              @if (r.withoutNotice > 0) { <p><small>{{ r.withoutNotice }} personas no cuentan (salieron o no tienen el aviso al día).</small></p> }
              @if (r.people) {
                <table>
                  <thead><tr><th>Persona</th><th>Envío</th><th>Clic</th><th>Reportó</th></tr></thead>
                  <tbody>
                    @for (p of r.people; track $index) {
                      <tr><td>{{ p.name }}</td><td>{{ p.status === 'SENT' ? 'Enviado' : p.status }}</td><td>{{ p.clicked ? 'Sí' : '—' }}</td><td>{{ p.reported ? 'Sí' : '—' }}</td></tr>
                    }
                  </tbody>
                </table>
              }
              <button type="button" class="small secondary" (click)="results.set(null)">Cerrar resultados</button>
            }
          </div>
        }
      </section>
      <p><a routerLink="/org/simulations">Ver plantillas</a> · <a routerLink="/org">← Mi organización</a></p>
    </div>
  `,
})
export class CampaignsPage {
  private readonly api = inject(CampaignService);
  private readonly sim = inject(SimulationService);
  private readonly orgApi = inject(OrgService);
  private readonly router = inject(Router);
  private readonly sudoBar = viewChild(SudoBar);

  protected readonly statusLabel = STATUS_LABEL;
  protected readonly difficulty = DIFFICULTY_LABEL;
  protected readonly windows = [1, 2, 6, 12, 24, 48, 72, 168];
  protected readonly overview = signal<OrgOverview | null>(null);
  protected readonly campaigns = signal<CampaignSummary[]>([]);
  protected readonly templates = signal<TemplateSummary[]>([]);
  protected readonly results = signal<CampaignResults | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly error = signal('');
  protected readonly running = computed(() => this.campaigns().filter((c) => c.status === 'APPROVED').length);

  protected name = '';
  protected templateId = '';
  protected windowHours = 24;
  protected start = '';

  constructor() {
    void this.load();
  }

  protected canManage = () => can(this.overview(), 'campaign:manage');
  protected canApprove = () => can(this.overview(), 'campaign:approve');
  protected canStop = () => can(this.overview(), 'campaign:stop');
  protected canRead = () => can(this.overview(), 'campaign:read');
  protected canApproveIt = (c: CampaignSummary) => this.canApprove() && canApprove(c);
  protected pause = (c: CampaignSummary) => this.canStop() && canPause(c.status);
  protected resume = (c: CampaignSummary) => this.canManage() && canResume(c.status);
  protected cancel = (c: CampaignSummary) => this.canStop() && canCancel(c.status);

  async create() {
    const startAt = startIso(this.start);
    if (startAt === null) return void this.error.set('La fecha de inicio no es válida.');
    await this.run(async () => {
      await this.api.create({ name: this.name.trim(), templateId: this.templateId, windowHours: this.windowHours, ...(startAt && { startAt }) });
      this.name = '';
      this.start = '';
      this.message.set('Campaña preparada. Ahora otra persona con rol de administrador debe aprobarla; hasta entonces no sale ningún correo.');
    });
  }

  async act(c: CampaignSummary, what: 'approve' | 'pause' | 'resume' | 'cancel') {
    const done = { approve: 'Campaña aprobada: los envíos quedan programados.', pause: 'Campaña en pausa.', resume: 'Campaña reanudada.', cancel: 'Campaña cancelada.' }[what];
    await this.run(async () => {
      await this.api[what](c.id);
      this.message.set(done);
    });
  }

  async emergency() {
    await this.run(async () => {
      const r = await this.api.emergencyStop();
      this.message.set(`Pausadas ${r.paused} campañas.`);
    });
  }

  async showResults(id: string) {
    await this.run(async () => {
      this.results.set(await this.api.results(id));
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
    try {
      this.campaigns.set(await this.api.list());
    } catch {
      // sin permiso de lectura: la lista queda como está
    }
  }

  private async load() {
    try {
      this.overview.set(await this.orgApi.overview());
    } catch {
      return void (await this.router.navigateByUrl('/login'));
    }
    if (!this.overview()?.membership) return void (await this.router.navigateByUrl('/org'));
    await this.reload();
    if (this.canManage()) {
      try {
        this.templates.set(await this.sim.templates());
        this.templateId = this.templates()[0]?.id ?? '';
      } catch (e) {
        this.error.set(errorMessage(e));
      }
    }
  }
}
