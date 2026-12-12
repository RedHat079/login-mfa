import { Component, OnInit, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { errorMessage } from '../../core/auth.service';
import { LessonDetail, QuizResult, STATUS_TEXT, TrainingService } from '../../core/training.service';

/** Una lección: se lee, se responde el cuestionario y se ve el resultado con la explicación de cada pregunta. */
@Component({
  selector: 'app-lesson-page',
  imports: [RouterLink],
  template: `
    <div class="admin">
      @if (error()) { <p class="error">{{ error() }}</p> }
      @if (lesson(); as l) {
        <h2>{{ l.title }}</h2>
        <p><small>{{ l.minutes }} min de lectura</small></p>

        @if (!result()) {
          @for (s of l.sections; track $index) {
            <section>
              <h3>{{ s.title }}</h3>
              @for (p of s.body; track $index) { <p>{{ p }}</p> }
              @if (s.points?.length) {
                <ul>@for (pt of s.points; track $index) { <li>{{ pt }}</li> }</ul>
              }
            </section>
          }

          <section>
            <h3>Cuestionario</h3>
            <p><small>Responde las {{ l.quiz.length }} preguntas. Se aprueba con 80 % de aciertos.</small></p>
            @for (q of l.quiz; track q.id; let qi = $index) {
              <fieldset>
                <legend>{{ qi + 1 }}. {{ q.text }}</legend>
                @for (o of q.options; track $index; let oi = $index) {
                  <label style="display:block">
                    <input type="radio" [name]="q.id" [checked]="answers()[qi] === oi" (change)="choose(qi, oi)" /> {{ o }}
                  </label>
                }
              </fieldset>
            }
            <button type="button" [disabled]="!complete() || busy()" (click)="submit()">Enviar respuestas</button>
            @if (!complete()) { <p><small>Faltan {{ missing() }} por responder.</small></p> }
          </section>
        } @else {
          @let r = result()!;
          <section>
            <h3>
              {{ r.passed ? '¡Aprobada!' : 'Todavía no' }}
              <span class="badge" [class.warn]="!r.passed">{{ r.score }} %</span>
            </h3>
            <p>Acertaste {{ r.correctCount }} de {{ r.total }}. Tu mejor nota es {{ r.bestScore }} % ({{ r.attempts }} {{ r.attempts === 1 ? 'intento' : 'intentos' }}). Estado: {{ statusText[r.status] }}.</p>
            @if (!r.passed) { <p><small>Lee las explicaciones y vuelve a intentarlo: no hay límite de intentos.</small></p> }
          </section>
          <section>
            <h3>Qué pasó en cada pregunta</h3>
            @for (q of l.quiz; track q.id; let qi = $index) {
              <p>
                <strong>{{ r.results[qi].correct ? '✔' : '✘' }} {{ qi + 1 }}. {{ q.text }}</strong><br />
                <small>Tu respuesta: {{ q.options[answers()[qi]] }}</small><br />
                <small>{{ r.results[qi].explanation }}</small>
              </p>
            }
            <button type="button" (click)="retry()">Intentar de nuevo</button>
          </section>
        }
      }
      <p><a routerLink="/training">← Todas las lecciones</a></p>
    </div>
  `,
})
export class LessonPage implements OnInit {
  /** Viene de la ruta (/training/:id) gracias a withComponentInputBinding. */
  readonly id = input.required<string>();

  private readonly training = inject(TrainingService);
  private readonly router = inject(Router);
  protected readonly statusText = STATUS_TEXT;
  protected readonly lesson = signal<LessonDetail | null>(null);
  protected readonly answers = signal<number[]>([]);
  protected readonly result = signal<QuizResult | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  ngOnInit() {
    void this.load();
  }

  protected complete() {
    const l = this.lesson();
    return !!l && l.quiz.every((_, i) => this.answers()[i] !== undefined);
  }
  protected missing() {
    const l = this.lesson();
    return l ? l.quiz.filter((_, i) => this.answers()[i] === undefined).length : 0;
  }
  protected choose(question: number, option: number) {
    const next = [...this.answers()];
    next[question] = option;
    this.answers.set(next);
  }
  protected retry() {
    this.answers.set([]);
    this.result.set(null);
  }

  async submit() {
    const l = this.lesson();
    if (!l || !this.complete()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      this.result.set(await this.training.submit(l.id, l.quiz.map((_, i) => this.answers()[i])));
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }

  private async load() {
    try {
      this.lesson.set(await this.training.lesson(this.id()));
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 401) await this.router.navigateByUrl('/login');
      else this.error.set(status === 404 ? 'Esa lección no existe.' : errorMessage(e));
    }
  }
}
