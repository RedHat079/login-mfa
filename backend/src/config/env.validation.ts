// Valida las variables de entorno al arrancar.
// Si falta algo o tiene un valor inseguro, la app NO arranca (falla rápido y claro).

const REQUIRED = [
  'DATABASE_URL',
  'FRONTEND_ORIGIN',
  'SESSION_SECRET',
  'MFA_ENCRYPTION_KEY',
  'SMTP_HOST',
  'SMTP_PORT',
  'MAIL_FROM',
] as const;

export function validateEnv(env: Record<string, unknown>) {
  const errors: string[] = [];

  for (const key of REQUIRED) {
    const value = env[key];
    if (typeof value !== 'string' || value.length === 0) {
      errors.push(`${key} es obligatoria`);
    } else if (value === 'cambia-esto') {
      errors.push(`${key} todavía tiene el valor de ejemplo`);
    }
  }

  const sessionSecret = env['SESSION_SECRET'];
  if (typeof sessionSecret === 'string' && Buffer.from(sessionSecret, 'base64').length < 32) {
    errors.push('SESSION_SECRET debe tener al menos 32 bytes (openssl rand -base64 32)');
  }

  const mfaKey = env['MFA_ENCRYPTION_KEY'];
  if (typeof mfaKey === 'string' && Buffer.from(mfaKey, 'base64').length !== 32) {
    errors.push('MFA_ENCRYPTION_KEY debe ser exactamente 32 bytes en base64 (openssl rand -base64 32)');
  }

  const smtpPort = Number(env['SMTP_PORT']);
  if (env['SMTP_PORT'] !== undefined && !(Number.isInteger(smtpPort) && smtpPort > 0 && smtpPort < 65536)) {
    errors.push('SMTP_PORT debe ser un número de puerto válido');
  }
  // Los enlaces de los correos (incluidos los de simulación) salen de FRONTEND_ORIGIN: https, salvo en la propia máquina.
  const origin = env['FRONTEND_ORIGIN'];
  if (typeof origin === 'string' && origin.length > 0) {
    try {
      const url = new URL(origin);
      const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
      if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) errors.push('FRONTEND_ORIGIN debe ser https (http solo para localhost)');
      if (url.username || url.password) errors.push('FRONTEND_ORIGIN no puede llevar usuario ni contraseña');
    } catch {
      errors.push('FRONTEND_ORIGIN debe ser una dirección válida (https://tu-dominio)');
    }
  }
  const sims = env['SIMULATIONS_ENABLED'];
  if (sims !== undefined && sims !== 'true' && sims !== 'false') errors.push('SIMULATIONS_ENABLED debe ser "true" o "false"');
  const reminder = env['MFA_REMINDER_DAYS'];
  if (reminder !== undefined && !(typeof reminder === 'string' && /^\d{1,3}$/.test(reminder))) errors.push('MFA_REMINDER_DAYS debe ser un número de días de 0 (nunca) a 999');
  const cap = env['SIMULATIONS_DAILY_CAP'];
  if (cap !== undefined && !(typeof cap === 'string' && /^[1-9]\d{0,2}$/.test(cap) && Number(cap) <= 500)) errors.push('SIMULATIONS_DAILY_CAP debe ser un número entero de 1 a 500');
  // Las credenciales van juntas o no van.
  if (Boolean(env['SMTP_USER']) !== Boolean(env['SMTP_PASS'])) {
    errors.push('SMTP_USER y SMTP_PASS deben definirse juntos');
  }

  if (errors.length > 0) {
    throw new Error(`Configuración inválida:\n - ${errors.join('\n - ')}`);
  }
  return env;
}
