// Valida las variables de entorno al arrancar.
// Si falta algo o tiene un valor inseguro, la app NO arranca (falla rápido y claro).

const REQUIRED = [
  'DATABASE_URL',
  'FRONTEND_ORIGIN',
  'SESSION_SECRET',
  'MFA_ENCRYPTION_KEY',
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

  if (errors.length > 0) {
    throw new Error(`Configuración inválida:\n - ${errors.join('\n - ')}`);
  }
  return env;
}
