import { TEMPLATES, findTemplate } from './catalog.js';
import { assertSafeLink, cleanName, renderTemplate } from './render.js';

const LINK = 'https://simulacro.example/abc';
const t = TEMPLATES.find((x) => x.paragraphs.some((p) => p.includes('{{org}}')) || x.subject.includes('{{org}}'))!;

describe('renderTemplate', () => {
  it('sustituye nombre y organización y no deja ningún marcador sin resolver', () => {
    for (const tpl of TEMPLATES) {
      const r = renderTemplate(tpl, { firstName: 'Alex', orgName: 'Acme', link: LINK });
      expect(r.text + r.html + r.subject).not.toContain('{{');
    }
  });

  it('SIEMPRE lleva la marca visible de simulacro con el nombre de la organización, en texto y en HTML', () => {
    for (const tpl of TEMPLATES) {
      const r = renderTemplate(tpl, { firstName: 'Alex', orgName: 'Acme', link: LINK });
      expect(r.footer).toContain('Simulacro de entrenamiento');
      expect(r.footer).toContain('Acme');
      expect(r.text).toContain(r.footer);
      expect(r.html).toContain('Simulacro de entrenamiento');
      expect(r.headers).toEqual({ 'X-Training-Simulation': 'yes' });
    }
  });

  it('el HTML escapa lo que escribió una persona (nombre y organización)', () => {
    const r = renderTemplate(t, { firstName: '<img src=x onerror=alert(1)>', orgName: '"><script>alert(1)</script>', link: LINK });
    expect(r.html).not.toContain('<script');
    expect(r.html).not.toContain('<img');
    expect(r.html).not.toContain('onerror=alert(1)>');
  });

  it('un nombre u organización con marcadores o texto invertido no se cuela en el correo', () => {
    const r = renderTemplate(t, { firstName: '{{org}}\u202e', orgName: '{{name}}\u202e\u0000', link: LINK });
    for (const out of [r.text, r.html, r.subject, r.footer, ...r.paragraphs]) {
      expect(out).not.toContain('{{');
      expect(out).not.toContain('\u202e');
      expect(out).not.toContain('\u0000');
    }
  });

  it('el enlace va en el href escapado y en el texto', () => {
    const r = renderTemplate(t, { firstName: 'Alex', orgName: 'Acme', link: 'https://simulacro.example/a?x=1&y="2"' });
    expect(r.html).toContain('href="https://simulacro.example/a?x=1&amp;y=%222%22"');
    expect(r.text).toContain('https://simulacro.example/a?x=1&y=%222%22');
  });

  it('un nombre vacío o solo de caracteres raros usa un tratamiento neutro', () => {
    const r = renderTemplate(TEMPLATES[0], { firstName: '‮\u0000  ', orgName: 'Acme', link: LINK });
    expect(r.paragraphs[0]).toContain('colega');
  });

  it('cada plantilla tiene un enlace que se muestra una sola vez en el texto', () => {
    const r = renderTemplate(TEMPLATES[0], { firstName: 'Alex', orgName: 'Acme', link: LINK });
    expect(r.text.split(LINK).length - 1).toBe(1);
  });
});

describe('assertSafeLink', () => {
  it('acepta https normal', () => expect(assertSafeLink(LINK)).toBe(LINK));
  it.each(['http://x.example/a', 'javascript:alert(1)', 'data:text/html,hola', '//x.example', 'https://usuario:clave@x.example/a', 'no es un enlace', '', `https://x.example/${'a'.repeat(300)}`])('rechaza %s', (l) => {
    expect(() => assertSafeLink(l)).toThrow();
  });
  it('renderTemplate rechaza un enlace peligroso', () => {
    expect(() => renderTemplate(TEMPLATES[0], { firstName: 'A', orgName: 'B', link: 'javascript:alert(1)' })).toThrow();
  });
});

describe('cleanName', () => {
  it('quita control, dirección de texto, llaves y ángulos; colapsa espacios y recorta a 40', () => {
    expect(cleanName('  Ana‮  {{x}}<b>  ')).toBe('Ana xb');
    expect(cleanName('a'.repeat(100))).toHaveLength(40);
  });
});

describe('findTemplate', () => {
  it('encuentra por id y devuelve undefined si no existe', () => {
    expect(findTemplate(TEMPLATES[0].id)).toBe(TEMPLATES[0]);
    expect(findTemplate('no-existe')).toBeUndefined();
  });
});
