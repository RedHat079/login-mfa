import type { CookieOptions, Request, Response } from 'express';

// Cookie de "dispositivo conocido": un token aleatorio que identifica este navegador. Dura mucho más que
// la sesión (que se borra al cerrar el navegador). No da acceso a nada: solo sirve para reconocer
// que la cuenta ya inició sesión desde aquí. Mismas protecciones que la cookie de sesión.
export const DEVICE_COOKIE = '__Host-did';
export const DEVICE_COOKIE_MAX_AGE_MS = 180 * 24 * 60 * 60_000;

const OPTIONS: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: '/',
  maxAge: DEVICE_COOKIE_MAX_AGE_MS,
};

/** 32 bytes en base64url = 43 caracteres. Todo lo demás se trata como "sin cookie". */
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

export function readDeviceToken(req: Request): string | undefined {
  const value: unknown = req.cookies?.[DEVICE_COOKIE];
  return typeof value === 'string' && TOKEN_FORMAT.test(value) ? value : undefined;
}

export function setDeviceCookie(res: Response, token: string): void {
  res.cookie(DEVICE_COOKIE, token, OPTIONS);
}
