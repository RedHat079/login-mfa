import { Injectable } from '@nestjs/common';

const MAX_FAILURES = 5;
const BLOCK_MS = 15 * 60_000;
const SWEEP_THRESHOLD = 10_000;

type Entry = { failures: number; resetAt: number };

/**
 * Límite por CUENTA de logins fallidos: 5 fallos → 15 minutos bloqueada.
 *
 * El límite por IP no basta: un atacante con muchas IPs (botnet) puede probar
 * contraseñas contra UNA cuenta desde todas ellas. Este contador va por correo.
 *
 * - Cuenta fallos para cualquier correo, exista o no: el bloqueo no revela qué cuentas existen.
 * - Mientras está bloqueada, ni la contraseña correcta entra (si no, el bloqueo no frenaría nada).
 * - Costo aceptado: alguien podría bloquear a propósito la cuenta de otro durante 15 minutos.
 *   Es temporal y menos grave que permitir fuerza bruta; queda documentado.
 * - En memoria: sirve para UNA instancia del backend. Con varias, iría en Redis.
 */
@Injectable()
export class LoginAttemptsService {
  private readonly entries = new Map<string, Entry>();

  /** Milisegundos que faltan si la cuenta está bloqueada; 0 si puede intentar. */
  blockedFor(email: string): number {
    const entry = this.current(email);
    return entry && entry.failures >= MAX_FAILURES ? entry.resetAt - Date.now() : 0;
  }

  registerFailure(email: string): void {
    const entry = this.current(email) ?? { failures: 0, resetAt: 0 };
    entry.failures += 1;
    entry.resetAt = Date.now() + BLOCK_MS; // la ventana se alarga con cada fallo
    this.entries.set(email, entry);
    if (this.entries.size > SWEEP_THRESHOLD) this.sweep();
  }

  /** Un login correcto borra los fallos previos. */
  reset(email: string): void {
    this.entries.delete(email);
  }

  private current(email: string): Entry | undefined {
    const entry = this.entries.get(email);
    if (entry && entry.resetAt <= Date.now()) {
      this.entries.delete(email);
      return undefined;
    }
    return entry;
  }

  /** Evita que el mapa crezca sin límite si alguien prueba millones de correos distintos. */
  private sweep(): void {
    const now = Date.now();
    for (const [email, entry] of this.entries) if (entry.resetAt <= now) this.entries.delete(email);
  }
}
