import { TEMPLATES } from './catalog.js';
import { checkCatalog, checkTemplate, normalize } from './rules.js';
import { CATEGORIES, type SimTemplate } from './types.js';

const base = TEMPLATES[0];
const bad = (over: Partial<SimTemplate>): SimTemplate => ({ ...base, ...over });
const codes = (t: SimTemplate) => checkTemplate(t).map((v) => v.code);

describe('catálogo de plantillas', () => {
  it('cumple TODAS las reglas automáticas', () => {
    expect(checkCatalog(TEMPLATES)).toEqual([]);
  });
  it('hay al menos 8 plantillas, con identificadores únicos', () => {
    expect(TEMPLATES.length).toBeGreaterThanOrEqual(8);
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
  });
  it('cubre todas las categorías y las tres dificultades', () => {
    expect(new Set(TEMPLATES.map((t) => t.category))).toEqual(new Set(CATEGORIES));
    expect(new Set(TEMPLATES.map((t) => t.difficulty))).toEqual(new Set([1, 2, 3]));
  });
  it('cada plantilla enseña señales de más de un lugar del correo', () => {
    for (const t of TEMPLATES) expect(new Set(t.flags.map((f) => f.where)).size).toBeGreaterThanOrEqual(2);
  });
});

describe('reglas: cada una se dispara con su caso malo', () => {
  it('una plantilla válida no da avisos', () => expect(checkTemplate(base)).toEqual([]));

  it.each([
    ['dato no permitido', { paragraphs: [...base.paragraphs.slice(0, 2), 'Mira {{password}}.'] }, 'placeholder'],
    ['dato no permitido en el asunto', { subject: 'Hola {{email}}, atiende' }, 'placeholder'],
    ['llave suelta', { paragraphs: [...base.paragraphs.slice(0, 2), 'Algo {raro}.'] }, 'placeholder'],
    ['enlace con https', { paragraphs: [...base.paragraphs.slice(0, 2), 'Entra en https://x.example/a hoy.'] }, 'literal-url'],
    ['enlace con www', { paragraphs: [...base.paragraphs.slice(0, 2), 'Entra en www.sitio hoy.'] }, 'literal-url'],
    ['dominio suelto', { paragraphs: [...base.paragraphs.slice(0, 2), 'Entra en acme.com hoy.'] }, 'literal-url'],
    ['correo escrito', { paragraphs: [...base.paragraphs.slice(0, 2), 'Escribe a alguien@acme.test.'] }, 'literal-email'],
    ['teléfono', { paragraphs: [...base.paragraphs.slice(0, 2), 'Llama al 600 123 456 ahora.'] }, 'literal-phone'],
    ['HTML', { paragraphs: [...base.paragraphs.slice(0, 2), 'Pulsa <b>aquí</b>.'] }, 'html'],
    ['caracteres de control', { paragraphs: [...base.paragraphs.slice(0, 2), 'Texto‮oculto'] }, 'control'],
    ['marca real', { paragraphs: [...base.paragraphs.slice(0, 2), 'Tu cuenta de Microsoft caduca.'] }, 'brand'],
    ['marca real con otra grafía', { subject: 'Aviso de GÓOGLE y PayPal' }, 'brand'],
    ['marca real en el remitente', { sender: 'Soporte Amazon' }, 'brand'],
    ['tema delicado: despidos', { paragraphs: [...base.paragraphs.slice(0, 2), 'Habrá despidos la semana próxima.'] }, 'sensitive-theme'],
    ['tema delicado: bono', { subject: 'Tu bono de fin de año' }, 'sensitive-theme'],
    ['tema delicado con acento', { subject: 'Revisión de tu nómina' }, 'sensitive-theme'],
    ['pocas señales', { flags: base.flags.slice(0, 2) }, 'flags'],
    ['señales de un solo lugar', { flags: base.flags.map((f) => ({ ...f, where: 'body' as const })) }, 'flags'],
    ['señal demasiado corta', { flags: [...base.flags.slice(1), { where: 'body' as const, text: 'corta' }] }, 'flags'],
    ['demasiado largo', { paragraphs: [base.paragraphs[0], 'x'.repeat(500), 'y'.repeat(500), 'z'.repeat(300)] }, 'length'],
    ['pocos párrafos', { paragraphs: base.paragraphs.slice(0, 2) }, 'length'],
    ['asunto vacío', { subject: '  ' }, 'length'],
    ['identificador malo', { id: '../x' }, 'id'],
    ['versión 0', { version: 0 }, 'version'],
    ['dificultad 4', { difficulty: 4 as never }, 'difficulty'],
    ['categoría inventada', { category: 'otra' as never }, 'category'],
  ] as [string, Partial<SimTemplate>, string][])('%s → %s', (_n, over, code) => {
    expect(codes(bad(over))).toContain(code);
  });

  it('las palabras normales no disparan falsos positivos', () => {
    const ok = bad({ paragraphs: [...base.paragraphs.slice(0, 2), 'Visita la oficina y revisa el abono, el equipo y las nubes de tu área.'] });
    expect(checkTemplate(ok)).toEqual([]);
  });

  it('el catálogo detecta identificadores repetidos', () => {
    expect(checkCatalog([base, base]).map((v) => v.code)).toContain('duplicate-id');
  });

  it('normalize quita acentos y mayúsculas', () => {
    expect(normalize('NÓMINA Teléfono')).toBe('nomina telefono');
  });
});
