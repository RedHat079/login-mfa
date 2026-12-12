import { DatePipe } from '@angular/common';
import { Component, inject, signal, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { isReauthRequired } from '../../core/admin.service';
import { errorMessage } from '../../core/auth.service';
import { OrgOverview, OrgService, can } from '../../core/org.service';
import { AssignableLesson, TrainingReport, TrainingService, endOfDayIso } from '../../core/training.service';
import { SudoBar } from '../shared/sudo-bar';

/** Capacitación de la organización: qué lecciones asigna y cómo va su gente (respetando la visibilidad elegida). */
@Component({
  selector: 'app-org-training',
  imports: [RouterLink, DatePipe, SudoBar],
  template: `
    <div class="admin">
      <h2>Capacitación de la organización</h2>
      @if (message()) { <p class="ok">{{ message() }}</p> }
      @if (error()) { <p class="error">{{ error() }}</p> }

      @if (canAssign()) { <app-sudo-bar /> }

      @if (lessons().length > 0) {
        <section>
          <h3>Lecciones</h3>
          @for (l of lessons(); track l.id) {
            <div class="reset" style="display:block">
              <strong>{{ l.title }}</strong> <small>{{ l.minutes }} min · {{ l.questions }} preguntas</small>
              @if (l.assigned) {
                <span class="badge">Asignada{{ l.dueAt ? ' · límite ' + (l.dueAt | date: 'dd/MM/yyyy') : '' }}</span>
              }
              @if (canAssign()) {
                <div class="actions">
                  <input #due type="date" [attr.aria-label]="'Fecha límite de ' + l.title" />
                  <button type="button" class="small" [disabled]="busy()" (click)="assign(l.id, due.value)">{{ l.assigned ? 'Cambiar fecha' : 'Asignar' }}</button>
                  @if (l.assigned) {
                    <button type="button" class="small secondary" [disabled]="busy()" (click)="unassign(l.id)">Quitar</button>
                  }
                </div>
              }
            </div>
          }
        </section>
      }

      @if (canReport()) {
        <section>
          <h3>Resultados</h3>
          <p><small>Cada vez que abres los resultados queda anotado en el registro de actividad de la organización.</small></p>
          <button type="button" [disabled]="busy()" (click)="loadReport()">{{ report() ? 'Actualizar resultados' : 'Ver resultados' }}</button>
          @if (report(); as r) {
            <p>
              <small>
                {{ r.members.included }} de {{ r.members.total }} personas cuentan.
                @if (r.members.withoutNotice > 0) { {{ r.members.withoutNotice }} no han aceptado el aviso vigente y no se incluyen. }
              </small>
            </p>
            @if (r.lessons.length === 0) { <p>No hay lecciones asignadas.</p> }
            @if (r.hidden) {
              <p class="error">Con menos de {{ r.minGroup }} personas no se muestran cifras, para que unos totales no delaten a nadie.</p>
            }
            @for (l of r.lessons; track l.id) {
              <p>
                <strong>{{ l.title }}</strong>
                @if (l.passed !== undefined) {
                  <br /><small>{{ l.passed }} aprobaron · {{ l.pending }} pendientes · {{ l.overdue }} atrasadas · {{ l.percent }} %</small>
                }
                @if (l.dueAt) { <br /><small>Fecha límite {{ l.dueAt | date: 'dd/MM/yyyy' }}</small> }
              </p>
            }
            @if (r.people) {
              <h4>Por persona</h4>
              @for (p of r.people; track p.email) {
                <p>
                  <strong>{{ p.name }}</strong> <small>{{ p.email }}</small>
                  @for (pl of p.lessons; track pl.id) {
                    <br /><small>{{ titleOf(r, pl.id) }}: {{ pl.passed ? 'aprobada' : 'pendiente' }}@if (pl.bestScore !== null) { · mejor nota {{ pl.bestScore }} % }· {{ pl.attempts }} intentos</small>
                  }
                </p>
              }
            }
          }
        </section>
      }
      <p><a routerLink="/org">← Mi organización</a></p>
    </div>
  `,
})
export class OrgTraining {
  private readonly training = inject(TrainingService);
  private readonly orgApi = inject(OrgService);
  private readonly router = inject(Router);
  private readonly sudoBar = viewChild(SudoBar);

  protected readonly overview = signal<OrgOverview | null>(null);
  protected readonly lessons = signal<AssignableLesson[]>([]);
  protected readonly report = signal<TrainingReport | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly error = signal('');

  constructor() {
    void this.load();
  }

  protected canAssign() {
    return can(this.overview(), 'training:assign');
  }
  protected canReport() {
    return can(this.overview(), 'training:report');
  }
  protected titleOf(r: TrainingReport, id: string) {
    return r.lessons.find((l) => l.id === id)?.title ?? id;
  }

  async assign(id: string, date: string) {
    const dueAt = endOfDayIso(date);
    if (date && !dueAt) return void this.error.set('La fecha no es válida.');
    await this.run(async () => {
      await this.training.assign(id, dueAt);
      this.message.set('Lección asignada.');
    });
  }

  async unassign(id: string) {
    await this.run(async () => {
      await this.training.unassign(id);
      this.message.set('Asignación quitada.');
    });
  }

  async loadReport() {
    await this.run(async () => {
      this.report.set(await this.training.report());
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
    if (reload) await this.reloadLessons();
  }

  private async reloadLessons() {
    try {
      this.lessons.set(await this.training.assignments());
    } catch {
      // Sin permiso de lectura: la lista queda vacía.
    }
  }

  private async load() {
    try {
      this.overview.set(await this.orgApi.overview());
    } catch {
      return void (await this.router.navigateByUrl('/login'));
    }
    if (!this.overview()?.membership) return void (await this.router.navigateByUrl('/org'));
    if (this.canReport()) await this.reloadLessons();
  }
}
