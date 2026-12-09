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
  // Las credenciales van juntas o no van.
  if (Boolean(env['SMTP_USER']) !== Boolean(env['SMTP_PASS'])) {
    errors.push('SMTP_USER y SMTP_PASS deben definirse juntos');
  }

  if (errors.length > 0) {
    throw new Error(`Configuración inválida:\n - ${errors.join('\n - ')}`);
  }
  return env;
}
