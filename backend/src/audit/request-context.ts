import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';

// IP y navegador de la petición en curso. Así cualquier servicio puede registrar un evento
// de auditoría sin que haya que pasarle el "req" por todas las funciones.
export type RequestContext = { ip?: string; userAgent?: string };

const storage = new AsyncLocalStorage<RequestContext>();

export const currentRequestContext = (): RequestContext => storage.getStore() ?? {};

export function requestContextMiddleware(req: Request, _res: Response, next: NextFunction) {
  storage.run({ ip: req.ip, userAgent: req.get('user-agent') }, next);
}
