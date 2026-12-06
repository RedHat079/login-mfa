import type { CookieOptions, Request, Response } from 'express';

// Prefijo __Host-: el navegador solo acepta la cookie si es Secure, con Path=/ y sin Domain.
// Así ningún subdominio puede sobrescribirla.
export const SESSION_COOKIE = '__Host-sid';

const OPTIONS: CookieOptions = {
  httpOnly: true, // JavaScript no puede leerla (protege contra robo por XSS)
  secure: true, // solo viaja por HTTPS (los navegadores tratan http://localhost como seguro)
  sameSite: 'strict', // no se envía en peticiones que vienen de otros sitios (CSRF)
  path: '/',
  // Sin maxAge: se borra al cerrar el navegador. La expiración real la controla el servidor.
};

export function readSessionToken(req: Request): string | undefined {
  const value: unknown = req.cookies?.[SESSION_COOKIE];
  return typeof value === 'string' ? value : undefined;
}

export function setSessionCookie(res: Response, token: string): void {
  res.cookie(SESSION_COOKIE, token, OPTIONS);
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, OPTIONS);
}
