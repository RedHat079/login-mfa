import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService, Stage, routeForStage } from './auth.service';

/**
 * Deja entrar a una ruta solo si la sesión está en una de las etapas indicadas;
 * si no, redirige a la pantalla que le corresponde.
 * Es comodidad para el usuario, NO seguridad: la API también lo comprueba.
 */
export function stageGuard(...allowed: Stage[]): CanActivateFn {
  return async () => {
    const auth = inject(AuthService);
    const router = inject(Router);
    const stage = await auth.refresh();
    return allowed.includes(stage) ? true : router.parseUrl(routeForStage(stage));
  };
}

/** Ruta raíz: manda a cada quien a su pantalla. */
export const homeRedirect: CanActivateFn = async () => {
  // inject() solo funciona ANTES del primer await (contexto de inyección sincrónico).
  const auth = inject(AuthService);
  const router = inject(Router);
  const stage = await auth.refresh();
  return router.parseUrl(routeForStage(stage));
};
