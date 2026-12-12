import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { errorMessage } from '../../core/auth.service';
import { LessonSummary, STATUS_TEXT, TrainingService } from '../../core/training.service';

/** Biblioteca de lecciones: qué hay, cómo vas y qué te asignó tu organización. */
@Component({
  selector: 'app-training-home',
  imports: [RouterLink, DatePipe],
  template: `
    <div class="admin">
      <h2>Capacitación contra el phishing</h2>
      <p><small>Lecciones cortas con un cuestionario al final. Se aprueba con 80 % de aciertos y puedes repetirlas las veces que quieras.</small></p>
      @if (error()) { <p class="error">{{ error() }}</p> }
      @for (l of lessons(); track l.id) {
        <section>
          <h3>
            {{ l.title }}
            <span class="badge" [class.warn]="l.status !== 'PASSED'">{{ statusText[l.status] }}</span>
            @if (l.assigned) { <span class="badge" [class.warn]="l.overdue">Asignada</span> }
          </h3>
          <p>{{ l.summary }}</p>
          <p>
            <small>
              {{ l.minutes }} min · {{ l.questions }} preguntas
              @if (l.bestScore !== null) { · mejor nota {{ l.bestScore }} % ({{ l.attempts }} {{ l.attempts === 1 ? 'intento' : 'intentos' }}) }
              @if (l.assigned && l.dueAt) { · fecha límite {{ l.dueAt | date: 'dd/MM/yyyy' }} }
            </small>
          </p>
          @if (l.overdue) { <p class="error">Esta lección está atrasada.</p> }
          <a [routerLink]="['/training', l.id]">{{ l.status === 'NOT_STARTED' ? 'Empezar' : l.status === 'PASSED' ? 'Repasar' : 'Continuar' }}</a>
        </section>
      }
      <p><a routerLink="/welcome">← Volver</a></p>
    </div>
  `,
})
export class TrainingHome {
  private readonly training = inject(TrainingService);
  private readonly router = inject(Router);
  protected readonly statusText = STATUS_TEXT;
  protected readonly lessons = signal<LessonSummary[]>([]);
  protected readonly error = signal('');

  constructor() {
    void this.load();
  }

  private async load() {
    try {
      this.lessons.set(await this.training.lessons());
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 401) await this.router.navigateByUrl('/login');
      else this.error.set(errorMessage(e));
    }
  }
}
