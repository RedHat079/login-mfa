import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export type LessonStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'PASSED' | 'OUTDATED';

export const STATUS_TEXT: Record<LessonStatus, string> = {
  NOT_STARTED: 'Sin empezar',
  IN_PROGRESS: 'En curso',
  PASSED: 'Aprobada',
  OUTDATED: 'Actualizada: repítela',
};

export type LessonSummary = {
  id: string;
  title: string;
  summary: string;
  minutes: number;
  questions: number;
  status: LessonStatus;
  bestScore: number | null;
  attempts: number;
  assigned: boolean;
  dueAt: string | null;
  overdue: boolean;
};

export type LessonDetail = {
  id: string;
  version: number;
  title: string;
  summary: string;
  minutes: number;
  sections: { title: string; body: string[]; points?: string[] }[];
  quiz: { id: string; text: string; options: string[] }[];
};

export type QuizResult = {
  total: number;
  correctCount: number;
  score: number;
  passed: boolean;
  status: LessonStatus;
  bestScore: number;
  attempts: number;
  results: { questionId: string; correct: boolean; explanation: string }[];
};

export type AssignableLesson = { id: string; title: string; minutes: number; questions: number; assigned: boolean; dueAt: string | null };

export type ReportLesson = { id: string; title: string; dueAt: string | null; passed?: number; pending?: number; overdue?: number; percent?: number };
export type TrainingReport = {
  visibility: 'AGGREGATE' | 'NAMED';
  minGroup: number;
  members: { total: number; included: number; withoutNotice: number };
  hidden: boolean;
  lessons: ReportLesson[];
  people?: { name: string; email: string; lessons: { id: string; passed: boolean; bestScore: number | null; attempts: number }[] }[];
};

/** Llamadas a la API de capacitación. Las respuestas correctas nunca llegan al navegador antes de enviar el cuestionario. */
@Injectable({ providedIn: 'root' })
export class TrainingService {
  private readonly http = inject(HttpClient);

  lessons() {
    return firstValueFrom(this.http.get<LessonSummary[]>('/api/training/lessons'));
  }
  lesson(id: string) {
    return firstValueFrom(this.http.get<LessonDetail>(`/api/training/lessons/${encodeURIComponent(id)}`));
  }
  submit(id: string, answers: number[]) {
    return firstValueFrom(this.http.post<QuizResult>(`/api/training/lessons/${encodeURIComponent(id)}/quiz`, { answers }));
  }

  assignments() {
    return firstValueFrom(this.http.get<AssignableLesson[]>('/api/org/training/assignments'));
  }
  assign(lessonId: string, dueAt?: string) {
    return firstValueFrom(this.http.post('/api/org/training/assign', { lessonId, ...(dueAt && { dueAt }) }));
  }
  unassign(lessonId: string) {
    return firstValueFrom(this.http.delete(`/api/org/training/assign/${encodeURIComponent(lessonId)}`));
  }
  report() {
    return firstValueFrom(this.http.get<TrainingReport>('/api/org/training/report'));
  }
}

/** Una fecha de un `<input type="date">` (AAAA-MM-DD) como instante ISO al final de ese día, o undefined si está vacía. */
export function endOfDayIso(date: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  const d = new Date(`${date}T23:59:59`);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}
