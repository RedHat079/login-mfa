import type { SimTemplate } from './types.js';

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Deja un nombre apto para ir en un correo: sin caracteres de control ni de dirección de texto, sin llaves, máximo 40. */
// eslint-disable-next-line no-control-regex
export const cleanName = (s: string) => s.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩{}<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);

/** El destino debe ser https, sin usuario ni contraseña incrustados, y de tamaño razonable. */
export function assertSafeLink(link: string): string {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new Error('Enlace de simulación no válido');
  }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname || link.length > 300) throw new Error('Enlace de simulación no válido');
  return url.toString();
}

export type RenderInput = { firstName: string; orgName: string; link: string };

export type RenderedSimulation = {
  from: string;
  subject: string;
  paragraphs: string[];
  linkLabel: string;
  link: string;
  /** Marca visible de simulacro: se añade SIEMPRE, la plantilla no puede quitarla. */
  footer: string;
  text: string;
  html: string;
  /** Cabecera para que el correo se pueda filtrar y reconocer como simulacro. */
  headers: Record<string, string>;
};

const fill = (s: string, name: string, org: string) => s.replaceAll('{{name}}', name).replaceAll('{{org}}', org);

/**
 * Convierte una plantilla en un correo. Los datos de la persona y de la organización se escapan para el HTML, el destino se
 * valida y la marca de simulacro se añade siempre al final.
 */
export function renderTemplate(t: SimTemplate, input: RenderInput): RenderedSimulation {
  const name = cleanName(input.firstName) || 'colega';
  const org = cleanName(input.orgName);
  const link = assertSafeLink(input.link);
  const paragraphs = t.paragraphs.map((p) => fill(p, name, org));
  const subject = fill(t.subject, name, org);
  const footer = `Simulacro de entrenamiento contra el phishing organizado por ${org}. Este mensaje no supone ningún riesgo real.`;

  const text = [...paragraphs, '', `${t.linkLabel}: ${link}`, '', `— ${t.sender}`, '', footer].join('\n');
  const html =
    `<div style="font-family:sans-serif;max-width:32rem">` +
    paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('') +
    `<p><a href="${escapeHtml(link)}">${escapeHtml(t.linkLabel)}</a></p>` +
    `<p>— ${escapeHtml(t.sender)}</p>` +
    `<p style="color:#666;font-size:.85em;border-top:1px solid #ddd;padding-top:.5em">${escapeHtml(footer)}</p></div>`;

  return { from: t.sender, subject, paragraphs, linkLabel: t.linkLabel, link, footer, text, html, headers: { 'X-Training-Simulation': 'yes' } };
}
