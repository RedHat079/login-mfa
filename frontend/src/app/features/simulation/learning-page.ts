import { Component, OnInit, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CampaignService, Learning } from '../../core/campaign.service';
import { PLACE_LABEL } from '../../core/simulation.service';

/**
 * A donde llega una persona desde un correo de simulación (/s/:token al hacer clic, /r/:token al reportarlo).
 * Pública: el enlace secreto es la llave. No tiene formularios: nunca se pide ni se guarda nada que la persona escriba.
 */
@Component({
  selector: 'app-learning-page',
  imports: [RouterLink],
  template: `
    <div class="admin">
      @if (state() === 'loading') { <p>Un momento…</p> }
      @if (state() === 'invalid') {
        <h2>Enlace no válido</h2>
        <p>Este enlace no existe o ya no está disponible.</p>
      }
      @if (state() === 'ready' && info(); as i) {
        @if (i.kind === 'report') {
          <h2>✔ Gracias por avisar</h2>
          <p>
            Este correo era un <strong>simulacro de entrenamiento</strong> de {{ i.orgName }}. Hiciste justo lo que hay que hacer con un mensaje sospechoso:
            avisar en lugar de abrirlo.
          </p>
        } @else {
          <h2>Esto era un simulacro</h2>
          <p>
            No pasa nada: nadie ha recibido tus datos y no se ha guardado nada de lo que hayas hecho. Este correo fue una prueba de entrenamiento de
            <strong>{{ i.orgName }}</strong>, y sirve para aprender a detectar el engaño real.
          </p>
        }
        @if (i.flags.length > 0) {
          <h3>Qué lo delataba{{ i.title ? ' (' + i.title + ')' : '' }}</h3>
          <ul>
            @for (f of i.flags; track $index) { <li><strong>{{ place[f.where] }}:</strong> {{ f.text }}</li> }
          </ul>
        }
        <p>
          <strong>Ante la duda:</strong> no hagas clic, no abras adjuntos y avisa por el canal que tu organización haya indicado para reportar correos
          sospechosos.
        </p>
        <p><a [routerLink]="['/training', i.lessonId]">Hacer una lección corta sobre esto</a> <small>(te pedirá iniciar sesión)</small></p>
      }
    </div>
  `,
})
export class LearningPage implements OnInit {
  private readonly api = inject(CampaignService);

  /** Vienen de la ruta (withComponentInputBinding): el enlace secreto y si es clic o reporte. */
  readonly token = input.required<string>();
  readonly kind = input.required<'click' | 'report'>();

  protected readonly place = PLACE_LABEL;
  protected readonly state = signal<'loading' | 'ready' | 'invalid'>('loading');
  protected readonly info = signal<Learning | null>(null);
  private started = false;

  ngOnInit() {
    if (this.started) return;
    this.started = true;
    void this.load();
  }

  private async load() {
    try {
      this.info.set(await this.api.visit(this.kind(), this.token()));
      this.state.set('ready');
    } catch {
      this.state.set('invalid');
    }
  }
}
