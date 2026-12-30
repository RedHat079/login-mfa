import { Component, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';

/**
 * Cómo se dibuja el marco de la página:
 *  - auth:  pantallas de entrada (login, registro…): panel de marca a la izquierda y formulario a la derecha.
 *  - plain: enlaces públicos de las simulaciones (/s/… y /r/…): una tarjeta sola, sin menús.
 *  - app:   todo lo demás (ya con sesión): barra superior y contenido.
 */
export type Layout = 'auth' | 'plain' | 'app';

const AUTH_PATH = /^\/(login|staff\/login|register|forgot-password|reset-password|verify-email|mfa(\/|$))/;
const PLAIN_PATH = /^\/[sr]\//;

export function layoutFor(url: string): Layout {
  const path = url.split(/[?#]/)[0];
  if (AUTH_PATH.test(path)) return 'auth';
  if (PLAIN_PATH.test(path)) return 'plain';
  return 'app';
}

// Componente raíz: el marco visual; cada pantalla se carga en <router-outlet>.
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink],
  templateUrl: './app.html',
})
export class App {
  private readonly router = inject(Router);
  protected readonly layout = signal<Layout>(layoutFor(this.router.url));
  protected readonly year = new Date().getFullYear();

  constructor() {
    this.router.events.pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd)).subscribe((e) => this.layout.set(layoutFor(e.urlAfterRedirects)));
  }
}
