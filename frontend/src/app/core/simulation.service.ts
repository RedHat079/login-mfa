import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export type TemplateSummary = {
  id: string;
  title: string;
  category: string;
  categoryLabel: string;
  difficulty: 1 | 2 | 3;
  sender: string;
  subject: string;
};

export type FlagPlace = 'sender' | 'subject' | 'body' | 'link';
export type TemplatePreview = {
  id: string;
  version: number;
  title: string;
  category: string;
  categoryLabel: string;
  difficulty: 1 | 2 | 3;
  sender: string;
  subject: string;
  paragraphs: string[];
  linkLabel: string;
  footer: string;
  flags: { where: FlagPlace; text: string }[];
};

export const DIFFICULTY_LABEL: Record<1 | 2 | 3, string> = { 1: 'Fácil de detectar', 2: 'Media', 3: 'Difícil de detectar' };
export const PLACE_LABEL: Record<FlagPlace, string> = { sender: 'Remitente', subject: 'Asunto', body: 'Texto', link: 'Enlace' };

/** Plantillas de simulación (solo lectura y vista previa; el envío llega en una fase posterior). */
@Injectable({ providedIn: 'root' })
export class SimulationService {
  private readonly http = inject(HttpClient);

  templates() {
    return firstValueFrom(this.http.get<TemplateSummary[]>('/api/org/simulations/templates'));
  }
  preview(id: string) {
    return firstValueFrom(this.http.get<TemplatePreview>(`/api/org/simulations/templates/${encodeURIComponent(id)}`));
  }
}
