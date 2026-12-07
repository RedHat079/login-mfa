import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';

/**
 * Cifra el secreto TOTP antes de guardarlo (AES-256-GCM, módulo crypto nativo de Node).
 *
 * - GCM cifra Y autentica: si alguien altera el texto cifrado en la BD, descifrar falla.
 * - IV aleatorio de 12 bytes por cada cifrado (nunca se repite con la misma clave).
 * - AAD = id del usuario: el cifrado queda "atado" a su dueño. Copiar el secreto
 *   cifrado de un usuario a otra fila de la BD no sirve: descifrar falla.
 * - Prefijo de versión (v1): permite rotar la clave en el futuro sin ambigüedad.
 *
 * La clave vive en MFA_ENCRYPTION_KEY (variable de entorno), nunca en la BD:
 * robar solo la base de datos no basta para generar los códigos de nadie.
 */
@Injectable()
export class MfaCryptoService {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    this.key = Buffer.from(config.getOrThrow<string>('MFA_ENCRYPTION_KEY'), 'base64');
  }

  encrypt(plaintext: string, userId: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(userId));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv, tag, ciphertext].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
  }

  decrypt(payload: string, userId: string): string {
    const [version, iv, tag, ciphertext] = payload.split('.');
    if (version !== VERSION || !iv || !tag || !ciphertext) {
      throw new Error('Formato de secreto cifrado desconocido');
    }
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(userId));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
  }
}
