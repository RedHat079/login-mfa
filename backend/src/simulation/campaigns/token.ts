import { createHash, randomBytes } from 'node:crypto';

/** Enlace secreto de un correo de simulación: 24 bytes al azar (192 bits). En la base solo se guarda su hash. */
export const newToken = (): string => randomBytes(24).toString('base64url');
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
/** Forma válida de un enlace (se comprueba antes de tocar la base de datos). */
export const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32}$/;
