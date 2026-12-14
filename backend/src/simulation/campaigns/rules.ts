// Reglas puras de las campañas (sin base de datos ni HTTP): límites, reparto de envíos, filtro de robots y estadísticas.
// Se prueban enteras en rules.spec.ts. Diseño: docs/formacion-phishing.md (sección 7d).

/** Con menos destinatarios que esto unos totales señalarían a personas concretas: no se crea la campaña. */
export const MIN_AUDIENCE = 3;
export const MAX_AUDIENCE = 500;
export const MIN_WINDOW_HOURS = 1;
export const MAX_WINDOW_HOURS = 168; // una semana
export const MAX_START_DELAY_DAYS = 30;
/** Campañas abiertas a la vez por organización (pendientes, en marcha o en pausa). */
export const MAX_OPEN_CAMPAIGNS = 3;
/** Correos de simulación por organización en 24 horas: tope duro, sumando todas sus campañas. */
export const MAX_SENDS_PER_ORG_PER_DAY = 500;
/** Una persona no recibe dos simulaciones con menos de este tiempo entre ellas (evita el hartazgo y el "mensaje de pruebas"). */
export const MIN_DAYS_BETWEEN_SIMULATIONS = 3;
/** Lo que el planificador envía como máximo en cada vuelta. */
export const MAX_SENDS_PER_TICK = 20;
/** Un envío que lleva tanto tiempo "enviándose" se dio por fallido: no se reintenta para no duplicar el correo. */
export const SENDING_TIMEOUT_MS = 10 * 60_000;
/** Un clic humano tarda más que esto en llegar desde el envío: antes es un filtro de correo o un previsualizador. */
export const MIN_HUMAN_CLICK_MS = 4_000;

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** Programas conocidos que abren los enlaces por su cuenta (antivirus de correo, previsualizadores, scripts). */
const BOT_AGENT =
  /bot|crawl|spider|slurp|scan|preview|fetch|monitor|check|curl|wget|python|java\/|go-http|okhttp|axios|node-fetch|libwww|headless|phantom|lighthouse|proofpoint|mimecast|barracuda|safelinks|office365|microsoft office|ms-?office|outlook-?(?:link|safe)|trendmicro|symantec|messagelabs|forcepoint|sophos|fireeye|mcafee|paloalto|urlscan|virustotal|google-?(?:image|safety|read)|facebookexternal|slackbot|whatsapp|telegram|discord|skype|linkedin/i;

export type BotVerdict = { bot: false } | { bot: true; reason: 'no-user-agent' | 'known-scanner' | 'too-fast' };

/**
 * ¿Esta visita al enlace es de un robot? Se usan tres pistas, de más a menos segura:
 *  1. Sin navegador (cabecera User-Agent vacía) o con un navegador que se anuncia como robot o programa.
 *  2. Llega antes de MIN_HUMAN_CLICK_MS desde el envío: ninguna persona abre el correo y hace clic tan rápido.
 * Además la página solo cuenta el clic cuando el navegador ejecuta el código de la página (un POST), y la mayoría de los
 * filtros solo descargan el HTML sin ejecutarlo. Ninguna pista es perfecta: por eso se cuentan aparte (`botClicks`) y se
 * muestran, para que se vea cuánto se descartó.
 */
export function judgeVisit(userAgent: string | undefined, sentAt: Date | null, now: Date): BotVerdict {
  const ua = (userAgent ?? '').trim();
  if (ua.length < 8) return { bot: true, reason: 'no-user-agent' };
  if (BOT_AGENT.test(ua)) return { bot: true, reason: 'known-scanner' };
  if (sentAt && now.getTime() - sentAt.getTime() < MIN_HUMAN_CLICK_MS) return { bot: true, reason: 'too-fast' };
  return { bot: false };
}

/**
 * Reparte `count` envíos al azar dentro de [start, start + windowHours]. Devuelve las fechas ordenadas.
 * `random` se inyecta para poder probarlo; en producción es Math.random (no es un secreto: solo reparte horas).
 */
export function spreadSchedule(count: number, start: Date, windowHours: number, random: () => number = Math.random): Date[] {
  const span = windowHours * HOUR_MS;
  return Array.from({ length: count }, () => new Date(start.getTime() + Math.floor(random() * span))).sort((a, b) => a.getTime() - b.getTime());
}

/** Primer nombre apto para el saludo: la primera palabra del nombre. La limpieza final la hace renderTemplate. */
export const firstNameOf = (name: string): string => name.trim().split(/\s+/)[0] ?? '';

export const median = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
};

export const percent = (part: number, total: number): number => (total === 0 ? 0 : Math.round((part / total) * 100));

export type TargetFacts = { status: 'SCHEDULED' | 'SENDING' | 'SENT' | 'FAILED' | 'SKIPPED'; sentAt: Date | null; clickedAt: Date | null; reportedAt: Date | null; botClicks: number };

export type CampaignTotals = {
  /** Personas a las que se programó un correo. */
  audience: number;
  sent: number;
  /** Fallaron o se omitieron: no cuentan para los porcentajes. */
  notSent: number;
  clicked: number;
  reported: number;
  /** Personas cuyas visitas se descartaron por parecer robots. */
  botFiltered: number;
  clickRate: number;
  reportRate: number;
  /** Mediana de minutos desde el envío hasta el reporte, o null si nadie reportó. */
  medianMinutesToReport: number | null;
};

/** Totales de una campaña. Los porcentajes son sobre los correos ENVIADOS, no sobre los programados. */
export function totalsOf(targets: TargetFacts[]): CampaignTotals {
  const sent = targets.filter((t) => t.status === 'SENT');
  const clicked = sent.filter((t) => t.clickedAt).length;
  const reported = sent.filter((t) => t.reportedAt).length;
  const minutes = sent.filter((t) => t.reportedAt && t.sentAt).map((t) => Math.max(0, Math.round((t.reportedAt!.getTime() - t.sentAt!.getTime()) / 60_000)));
  return {
    audience: targets.length,
    sent: sent.length,
    notSent: targets.filter((t) => t.status === 'FAILED' || t.status === 'SKIPPED').length,
    clicked,
    reported,
    botFiltered: sent.filter((t) => t.botClicks > 0).length,
    clickRate: percent(clicked, sent.length),
    reportRate: percent(reported, sent.length),
    medianMinutesToReport: median(minutes),
  };
}
