import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { CookieOptions, Response } from 'express';

// Nombres que Angular HttpClient usa por defecto: lee la cookie y la copia en el header.
export const CSRF_COOKIE = 'XSRF-TOKEN';
export const CSRF_HEADER = 'x-xsrf-token';

const COOKIE_OPTIONS: CookieOptions = {
  httpOnly: false, // a propósito: Angular necesita leerla para copiarla en el header
  secure: true,
  sameSite: 'strict',
  path: '/',
};

/**
 * Protección CSRF con "doble envío firmado".
 * - El servidor entrega un token en una cookie legible por JS.
 * - En cada POST, el frontend lo copia en el header X-XSRF-TOKEN.
 * - Otro sitio puede hacer que el navegador ENVÍE la cookie, pero no puede LEERLA,
 *   así que no puede poner el header correcto.
 * - El token va firmado con HMAC: no se puede inventar uno válido sin SESSION_SECRET.
 */
@Injectable()
export class CsrfService {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    this.key = Buffer.from(config.getOrThrow<string>('SESSION_SECRET'), 'base64');
  }

  private sign(value: string): string {
    return createHmac('sha256', this.key).update(value).digest('base64url');
  }

  issue(res: Response): string {
    const random = randomBytes(32).toString('base64url');
    const token = `${random}.${this.sign(random)}`;
    res.cookie(CSRF_COOKIE, token, COOKIE_OPTIONS);
    return token;
  }

  isWellFormed(token: unknown): token is string {
    if (typeof token !== 'string') return false;
    const [random, signature] = token.split('.');
    if (!random || !signature) return false;
    return safeEqual(signature, this.sign(random));
  }

  /** La cookie debe ser auténtica y el header debe ser idéntico a ella. */
  matches(cookieToken: unknown, headerToken: unknown): boolean {
    return this.isWellFormed(cookieToken) && typeof headerToken === 'string' && safeEqual(cookieToken, headerToken);
  }
}

// Comparación en tiempo constante: no revela cuántos caracteres coinciden.
function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}
