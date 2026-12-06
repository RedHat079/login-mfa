import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { CSRF_COOKIE, CsrfService } from './csrf.service.js';

// Si el navegador todavía no tiene un token CSRF válido, se le entrega uno en esta respuesta.
@Injectable()
export class CsrfCookieMiddleware implements NestMiddleware {
  constructor(private readonly csrf: CsrfService) {}

  use(req: Request, res: Response, next: NextFunction) {
    if (!this.csrf.isWellFormed(req.cookies?.[CSRF_COOKIE])) {
      this.csrf.issue(res);
    }
    next();
  }
}
