// Dominios de una organización: validación y reglas. Todo puro y probado en domains.spec.ts.

/**
 * Proveedores de correo públicos: cualquiera puede tener una cuenta ahí, así que un correo @gmail.com
 * no demuestra que se pertenezca a una empresa. No se aceptan como dominio de una organización.
 */
const PUBLIC_PROVIDERS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com',
  'icloud.com', 'me.com', 'mac.com', 'proton.me', 'protonmail.com', 'pm.me', 'aol.com', 'gmx.com', 'gmx.net',
  'mail.com', 'yandex.com', 'yandex.ru', 'zoho.com', 'tutanota.com', 'tuta.io', 'fastmail.com', 'hey.com',
]);

export const MAX_DOMAINS_PER_ORG = 5;
export const VERIFY_HOST_PREFIX = '_loginmfa-verify';
export const VERIFY_VALUE_PREFIX = 'loginmfa-verify=';

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const TLD = /^[a-z]{2,24}$/;

/** Minúsculas, sin espacios ni punto final. Devuelve null si no es un nombre de dominio válido (solo ASCII). */
export function normalizeDomain(input: string): string | null {
  const domain = input.trim().toLowerCase().replace(/\.$/, '');
  if (domain.length < 4 || domain.length > 253) return null;
  const labels = domain.split('.');
  if (labels.length < 2) return null;
  if (!labels.every((l) => LABEL.test(l))) return null;
  if (!TLD.test(labels[labels.length - 1])) return null;
  return domain;
}

export const isPublicProvider = (domain: string): boolean => PUBLIC_PROVIDERS.has(domain);

/** Dominio de un correo ya normalizado en minúsculas. */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf('@');
  return at > 0 && at < email.length - 1 ? email.slice(at + 1) : null;
}

export const verifyRecord = (domain: string, token: string) => ({
  host: `${VERIFY_HOST_PREFIX}.${domain}`,
  type: 'TXT' as const,
  value: `${VERIFY_VALUE_PREFIX}${token}`,
});
