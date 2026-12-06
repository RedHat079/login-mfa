import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { CSRF_COOKIE, CSRF_HEADER, CsrfService } from './csrf.service.js';

// Métodos que solo leen: no cambian nada, así que no necesitan token CSRF.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Guard global: toda petición que modifica algo (POST, PUT, PATCH, DELETE) exige token CSRF.
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(private readonly csrf: CsrfService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method)) return true;

    if (!this.csrf.matches(req.cookies?.[CSRF_COOKIE], req.headers[CSRF_HEADER])) {
      throw new ForbiddenException('Token CSRF inválido o ausente');
    }
    return true;
  }
}
