import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { errorMessage } from '../../core/auth.service';
import { DIFFICULTY_LABEL, PLACE_LABEL, SimulationService, TemplatePreview, TemplateSummary } from '../../core/simulation.service';

/** Plantillas de simulación: ver el correo tal como llegaría y las señales que delatan el engaño. Nada se envía desde aquí. */
@Component({
  selector: 'app-templates-page',
  imports: [RouterLink],
  template: `
    <div class="admin">
      <h2>Plantillas de simulación</h2>
      <p><small>Correos de prueba genéricos, sin marcas ni personas reales. Todos llevan una marca visible de simulacro. Por ahora solo puedes verlos; el envío de campañas llegará más adelante.</small></p>
      @if (error()) { <p class="error">{{ error() }}</p> }

      @for (t of templates(); track t.id) {
        <section>
          <h3>{{ t.title }} <span class="badge">{{ t.categoryLabel }}</span> <span class="badge" [class.warn]="t.difficulty === 3">{{ difficulty[t.difficulty] }}</span></h3>
          <p><small>De: {{ t.sender }} · Asunto: {{ t.subject }}</small></p>
          @if (open()?.id === t.id) {
            @let p = open()!;
            <div class="reset" style="display:block">
              <p><strong>{{ p.subject }}</strong><br /><small>De: {{ p.sender }}</small></p>
              @for (line of p.paragraphs; track $index) { <p>{{ line }}</p> }
              <p><u>{{ p.linkLabel }}</u> <small>(el destino lo pone el sistema al enviar)</small></p>
              <p><small>{{ p.footer }}</small></p>
            </div>
            <h4>Señales para detectarlo</h4>
            <ul>
              @for (f of p.flags; track $index) { <li><strong>{{ place[f.where] }}:</strong> {{ f.text }}</li> }
            </ul>
            <button type="button" class="secondary" (click)="open.set(null)">Cerrar</button>
          } @else {
            <button type="button" [disabled]="busy()" (click)="show(t.id)">Ver vista previa</button>
          }
        </section>
      }
      <p><a routerLink="/org">← Mi organización</a></p>
    </div>
  `,
})
export class TemplatesPage {
  private readonly sim = inject(SimulationService);
  private readonly router = inject(Router);

  protected readonly difficulty = DIFFICULTY_LABEL;
  protected readonly place = PLACE_LABEL;
  protected readonly templates = signal<TemplateSummary[]>([]);
  protected readonly open = signal<TemplatePreview | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  constructor() {
    void this.load();
  }

  async show(id: string) {
    this.busy.set(true);
    this.error.set('');
    try {
      this.open.set(await this.sim.preview(id));
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }

  private async load() {
    try {
      this.templates.set(await this.sim.templates());
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 401) await this.router.navigateByUrl('/login');
      else if (status === 404 || status === 403 || status === 409) await this.router.navigateByUrl('/org');
      else this.error.set(errorMessage(e));
    }
  }
}
