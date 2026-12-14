// Límites de peticiones por IP (rate limiting). Un contador por ruta y por IP.
// Los valores están pensados para que un humano nunca los alcance y un script sí.

const MINUTE = 60_000;

export const RATE_LIMITS = {
  /** Cualquier ruta de la API: 120 peticiones por minuto por IP. */
  global: { limit: 120, ttl: MINUTE },
  /** Registro: 5 cuentas por hora por IP (frena la creación masiva y la enumeración con el 409). */
  register: { limit: 5, ttl: 60 * MINUTE },
  /** Login: 10 intentos cada 15 minutos por IP (frena la fuerza bruta de contraseñas). */
  login: { limit: 10, ttl: 15 * MINUTE },
  /** Códigos (MFA, recuperación, confirmar identidad): 10 cada 15 minutos por IP. */
  code: { limit: 10, ttl: 15 * MINUTE },
  /** Solicitar organizaciones: 10 por hora por IP. */
  org: { limit: 10, ttl: 60 * MINUTE },
  /** Enviar respuestas de un cuestionario: 30 por hora por IP. */
  quiz: { limit: 30, ttl: 60 * MINUTE },
  // Descargar todos mis datos: es pesado y no hace falta más de unas pocas veces.
  export: { limit: 5, ttl: 60 * MINUTE },
  /** Enlaces de los correos de simulación (sin sesión): 60 cada 15 minutos por IP (una oficina entera sale por una IP). */
  sim: { limit: 60, ttl: 15 * MINUTE },
  /** Verificar dominios (cada intento hace una consulta DNS): 20 cada 15 minutos por IP. */
  dns: { limit: 20, ttl: 15 * MINUTE },
} as const;
