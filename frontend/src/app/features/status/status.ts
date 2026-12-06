import { Component, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';

type Health = { status: string; database: string };

// Pantalla temporal de la fase 1: comprueba que frontend → backend → base de datos funciona.
@Component({
  selector: 'app-status',
  template: `
    @switch (state()) {
      @case ('loading') { <p>Comprobando el backend…</p> }
      @case ('ok') { <p class="ok">✔ Backend y base de datos funcionando</p> }
      @case ('error') { <p class="error">✘ No se pudo conectar con el backend</p> }
    }
  `,
})
export class Status {
  private readonly http = inject(HttpClient);
  protected readonly state = signal<'loading' | 'ok' | 'error'>('loading');

  constructor() {
    this.http.get<Health>('/api/health').subscribe({
      next: (h) => this.state.set(h.database === 'ok' ? 'ok' : 'error'),
      error: () => this.state.set('error'),
    });
  }
}
