import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import type { ActiveSession } from '../sessions/sessions.service.js';

/**
 * "Modo sudo" (como en GitHub): para acciones sensibles no basta con tener la sesión abierta.
 * Si alguien encuentra tu computadora desbloqueada, o roba la cookie, no puede cambiar
 * tu app autenticadora ni generar códigos de recuperación sin tu contraseña Y tu código.
 *
 * Se usa con @UseGuards(SudoGuard) y corre DESPUÉS del SessionGuard global.
 */
@Injectable()
export class SudoGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const session = context.switchToHttp().getRequest<Request & { authSession?: ActiveSession }>().authSession;
    if (!session?.sudoUntil || session.sudoUntil.getTime() <= Date.now()) {
      // "code" permite al frontend distinguir este 403 y pedir la confirmación.
      throw new ForbiddenException({ message: 'Confirma tu identidad para continuar', code: 'REAUTH_REQUIRED' });
    }
    return true;
  }
}
