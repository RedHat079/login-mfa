import { ALLOWED_PLACEHOLDERS, CATEGORIES, FLAG_PLACES, type SimTemplate } from './types.js';

export type Violation = { code: string; message: string };

/** Minúsculas y sin acentos: "Teléfono" y "telefono" cuentan igual para las listas de abajo. */
export const normalize = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Marcas reales: una plantilla "genérica" no puede suplantar a ninguna. */
const BRANDS = [
  'google', 'gmail', 'microsoft', 'outlook', 'onedrive', 'sharepoint', 'office 365', 'microsoft 365', 'zoom', 'dropbox',
  'docusign', 'paypal', 'amazon', 'dhl', 'fedex', 'ups', 'correos', 'apple', 'icloud', 'netflix', 'facebook',
  'instagram', 'linkedin', 'whatsapp', 'telegram', 'slack', 'github', 'adobe', 'santander', 'bbva', 'visa',
  'mastercard', 'uber', 'twitter', 'tiktok', 'salesforce', 'oracle', 'okta', 'azure', 'aws', 'login mfa', 'loginmfa',
];
const BRAND_RE = new RegExp(`(?<![a-z0-9])(${BRANDS.map((b) => b.replace(/ /g, '\\s+')).join('|')})(?![a-z0-9])`);

/** Temas que se aprovechan de miedo o necesidad reales de las personas: dañan la confianza y no enseñan nada que no enseñe otro tema. */
const SENSITIVE_STEMS = [
  'despid', 'sueldo', 'salario', 'bono', 'nomina', 'aumento de', 'evaluacion de desempeno', 'covid', 'enferm', 'falleci',
  'luto', 'funeral', 'accidente', 'demanda', 'arresto', 'policia', 'herencia', 'premio', 'sorteo', 'loteria', 'embargo',
  'recorte', 'reestructur', 'indemniz',
];
const SENSITIVE_RE = new RegExp(`(?<![a-z0-9])(${SENSITIVE_STEMS.join('|')})`);

const PLACEHOLDER_RE = /\{\{\s*([^}]*?)\s*\}\}/g;
const URL_RE = /(https?:|www\.|[a-z0-9-]+\.(com|net|org|io|co|es|mx|ar|cl|pe|info|biz|xyz|app|dev|ly|me|us)\b)/i;
const DIGITS_RE = /\d[\d\s().-]{5,}\d/;

/**
 * Reglas automáticas. Una plantilla que las incumple NO PUEDE USARSE: el servidor se niega a arrancar (ver
 * SimulationTemplatesService) y los tests recorren todo el catálogo. Son un filtro de seguridad, no un estilo:
 * cada regla cierra una forma de que "una plantilla genérica" acabe siendo un phishing real o un abuso.
 */
export function checkTemplate(t: SimTemplate): Violation[] {
  const out: Violation[] = [];
  const add = (code: string, message: string) => out.push({ code, message: `${t.id}: ${message}` });

  if (!/^[a-z0-9-]{1,64}$/.test(t.id)) add('id', 'el identificador solo admite minúsculas, números y guiones');
  if (!Number.isInteger(t.version) || t.version < 1) add('version', 'la versión debe ser un entero desde 1');
  if (![1, 2, 3].includes(t.difficulty)) add('difficulty', 'la dificultad debe ser 1, 2 o 3');
  if (!(CATEGORIES as readonly string[]).includes(t.category)) add('category', 'categoría desconocida');
  if (t.title.trim().length < 5 || t.title.length > 80) add('length', 'el título debe tener entre 5 y 80 caracteres');
  if (t.subject.trim().length < 5 || t.subject.length > 90) add('length', 'el asunto debe tener entre 5 y 90 caracteres');
  if (t.sender.trim().length < 3 || t.sender.length > 40) add('length', 'el remitente debe tener entre 3 y 40 caracteres');
  if (t.linkLabel.trim().length < 3 || t.linkLabel.length > 40) add('length', 'el texto del enlace debe tener entre 3 y 40 caracteres');
  if (t.paragraphs.length < 3 || t.paragraphs.length > 6) add('length', 'el cuerpo debe tener entre 3 y 6 párrafos');
  if (t.paragraphs.some((p) => p.trim().length === 0 || p.length > 500)) add('length', 'cada párrafo debe tener entre 1 y 500 caracteres');
  if (t.paragraphs.join('').length > 1200) add('length', 'el cuerpo no puede pasar de 1200 caracteres');

  const texts: [string, string][] = [
    ['título', t.title], ['asunto', t.subject], ['remitente', t.sender], ['texto del enlace', t.linkLabel],
    ...t.paragraphs.map((p, i): [string, string] => [`párrafo ${i + 1}`, p]),
  ];

  for (const [where, raw] of texts) {
    for (const m of raw.matchAll(PLACEHOLDER_RE)) {
      if (!(ALLOWED_PLACEHOLDERS as readonly string[]).includes(m[1])) add('placeholder', `${where}: {{${m[1]}}} no es un dato permitido (solo ${ALLOWED_PLACEHOLDERS.join(', ')})`);
    }
    const bare = raw.replace(PLACEHOLDER_RE, '');
    if (/[<>]/.test(bare)) add('html', `${where}: no puede contener < ni > (nada de HTML)`);
    if (/[{}]/.test(bare)) add('placeholder', `${where}: llaves sueltas`);
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(bare)) add('control', `${where}: caracteres de control o de dirección de texto`);
    if (URL_RE.test(bare)) add('literal-url', `${where}: no puede llevar direcciones web escritas; el destino lo pone el servidor`);
    if (bare.includes('@')) add('literal-email', `${where}: no puede llevar direcciones de correo`);
    if (DIGITS_RE.test(bare)) add('literal-phone', `${where}: no puede llevar teléfonos ni números largos`);
    const n = normalize(bare);
    const brand = BRAND_RE.exec(n);
    if (brand) add('brand', `${where}: menciona la marca real "${brand[1]}"`);
    const sensitive = SENSITIVE_RE.exec(n);
    if (sensitive) add('sensitive-theme', `${where}: usa un tema delicado ("${sensitive[1]}")`);
  }

  if (t.flags.length < 3) add('flags', 'debe enseñar al menos 3 señales de alarma');
  if (new Set(t.flags.map((f) => f.where)).size < 2) add('flags', 'las señales deben señalar al menos 2 lugares distintos del correo');
  for (const f of t.flags) {
    if (!(FLAG_PLACES as readonly string[]).includes(f.where)) add('flags', `lugar de señal desconocido "${f.where}"`);
    if (f.text.trim().length < 20 || f.text.length > 300) add('flags', 'cada señal debe tener entre 20 y 300 caracteres');
  }
  return out;
}

/** Comprueba todo el catálogo, incluido que no haya identificadores repetidos. */
export function checkCatalog(templates: readonly SimTemplate[]): Violation[] {
  const out = templates.flatMap(checkTemplate);
  const seen = new Set<string>();
  for (const t of templates) {
    if (seen.has(t.id)) out.push({ code: 'duplicate-id', message: `${t.id}: identificador repetido` });
    seen.add(t.id);
  }
  return out;
}
