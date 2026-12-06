import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { SessionStage } from '../generated/prisma/enums.js';
import { readSessionToken } from '../sessions/session-cookie.js';
import { ActiveSession, SessionsService } from '../sessions/sessions.service.js';

const IS_PUBLIC = 'isPublic';
const REQUIRED_STAGES = 'requiredStages';

/** La ruta no necesita sesión (registro, login, health...). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** La ruta exige una sesión en alguna de estas etapas (por defecto: AUTHENTICATED). */
export const RequireStage = (...stages: SessionStage[]) => SetMetadata(REQUIRED_STAGES, stages);

type RequestWithSession = Request & { authSession?: ActiveSession };

/** Inyecta en el controlador la sesión ya validada por el guard. */
export const CurrentSession = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ActiveSession | undefined =>
    context.switchToHttp().getRequest<RequestWithSession>().authSession,
);

/**
 * Guard global, "seguro por defecto": TODA ruta exige sesión completa (AUTHENTICATED),
 * salvo las marcadas con @Public() o con otra etapa vía @RequireStage().
 * Si alguien olvida proteger una ruta nueva, queda cerrada, no abierta.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const stages = this.reflector.getAllAndOverride<SessionStage[]>(REQUIRED_STAGES, targets) ?? [
      SessionStage.AUTHENTICATED,
    ];

    const req = context.switchToHttp().getRequest<RequestWithSession>();
    const session = await this.sessions.validate(readSessionToken(req));
    if (!session || !stages.includes(session.stage)) {
      throw new UnauthorizedException('No autenticado');
    }

    req.authSession = session;
    return true;
  }
}
