import { describe, expect, it } from 'vitest';
import { HOUR_MS, MIN_HUMAN_CLICK_MS, firstNameOf, judgeVisit, median, percent, spreadSchedule, totalsOf, type TargetFacts } from './rules.js';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const sentAt = new Date('2027-01-10T10:00:00Z');
const later = (ms: number) => new Date(sentAt.getTime() + ms);

describe('judgeVisit (filtro de robots)', () => {
  it('un navegador normal, pasado el tiempo mínimo, es una persona', () => {
    expect(judgeVisit(CHROME, sentAt, later(MIN_HUMAN_CLICK_MS))).toEqual({ bot: false });
    expect(judgeVisit(CHROME, sentAt, later(3 * HOUR_MS))).toEqual({ bot: false });
  });
  it('sin User-Agent o con uno diminuto es un robot', () => {
    for (const ua of [undefined, '', '   ', 'abc']) expect(judgeVisit(ua, sentAt, later(HOUR_MS))).toEqual({ bot: true, reason: 'no-user-agent' });
  });
  it.each([
    'curl/8.5.0',
    'python-requests/2.32',
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Microsoft Office Protocol Discovery',
    'Mozilla/5.0 Slackbot-LinkExpanding 1.0',
    'Go-http-client/2.0',
    'Mozilla/5.0 (compatible; Proofpoint URL Defense)',
    'Mozilla/5.0 HeadlessChrome/120.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0) Microsoft-SafeLinks-Scanner',
    'WhatsApp/2.23 A',
  ])('el agente "%s" es un robot', (ua) => {
    expect(judgeVisit(ua, sentAt, later(HOUR_MS))).toEqual({ bot: true, reason: 'known-scanner' });
  });
  it('un clic casi instantáneo tras el envío es un robot aunque parezca un navegador', () => {
    expect(judgeVisit(CHROME, sentAt, later(MIN_HUMAN_CLICK_MS - 1))).toEqual({ bot: true, reason: 'too-fast' });
    expect(judgeVisit(CHROME, sentAt, later(0))).toEqual({ bot: true, reason: 'too-fast' });
  });
  it('sin fecha de envío no se aplica la regla del tiempo', () => {
    expect(judgeVisit(CHROME, null, new Date())).toEqual({ bot: false });
  });
});

describe('spreadSchedule', () => {
  const start = new Date('2027-01-10T09:00:00Z');
  it('reparte todo dentro de la ventana y ordenado', () => {
    const dates = spreadSchedule(200, start, 24);
    expect(dates).toHaveLength(200);
    for (const d of dates) {
      expect(d.getTime()).toBeGreaterThanOrEqual(start.getTime());
      expect(d.getTime()).toBeLessThan(start.getTime() + 24 * HOUR_MS);
    }
    const times = dates.map(Number);
    expect(times).toEqual(times.toSorted((a, b) => a - b));
  });
  it('no los junta todos en el mismo instante', () => {
    expect(new Set(spreadSchedule(50, start, 48).map(Number)).size).toBeGreaterThan(40);
  });
  it('usa el aleatorio que se le da (extremos de la ventana)', () => {
    expect(spreadSchedule(1, start, 2, () => 0)[0]).toEqual(start);
    expect(spreadSchedule(1, start, 2, () => 0.999999)[0]!.getTime()).toBeLessThan(start.getTime() + 2 * HOUR_MS);
  });
  it('cero destinatarios, cero fechas', () => expect(spreadSchedule(0, start, 1)).toEqual([]));
});

describe('utilidades', () => {
  it('firstNameOf', () => {
    expect(firstNameOf('  Ana María  López ')).toBe('Ana');
    expect(firstNameOf('')).toBe('');
  });
  it('median', () => {
    expect(median([])).toBeNull();
    expect(median([5])).toBe(5);
    expect(median([9, 1, 5])).toBe(5);
    expect(median([1, 2, 3, 4])).toBe(3); // (2+3)/2 = 2,5 → 3
  });
  it('percent', () => {
    expect(percent(0, 0)).toBe(0);
    expect(percent(1, 3)).toBe(33);
    expect(percent(2, 3)).toBe(67);
  });
});

describe('totalsOf', () => {
  const t = (over: Partial<TargetFacts> = {}): TargetFacts => ({ status: 'SENT', sentAt, clickedAt: null, reportedAt: null, botClicks: 0, ...over });
  it('los porcentajes son sobre lo enviado, no sobre lo programado', () => {
    const r = totalsOf([t({ clickedAt: later(HOUR_MS) }), t(), t({ status: 'FAILED', sentAt: null }), t({ status: 'SKIPPED', sentAt: null }), t({ status: 'SCHEDULED', sentAt: null })]);
    expect(r).toMatchObject({ audience: 5, sent: 2, notSent: 2, clicked: 1, clickRate: 50 });
  });
  it('un clic o reporte de alguien a quien no se envió no cuenta', () => {
    expect(totalsOf([t({ status: 'FAILED', sentAt: null, clickedAt: later(1), reportedAt: later(1) })])).toMatchObject({ clicked: 0, reported: 0 });
  });
  it('cuenta los robots filtrados y calcula la mediana de minutos hasta el reporte', () => {
    const r = totalsOf([t({ botClicks: 2 }), t({ reportedAt: later(10 * 60_000) }), t({ reportedAt: later(30 * 60_000) }), t({ reportedAt: later(20 * 60_000) })]);
    expect(r.botFiltered).toBe(1);
    expect(r.reported).toBe(3);
    expect(r.medianMinutesToReport).toBe(20);
    expect(r.reportRate).toBe(75);
  });
  it('sin envíos todo es cero y sin mediana', () => {
    expect(totalsOf([])).toMatchObject({ audience: 0, sent: 0, clickRate: 0, reportRate: 0, medianMinutesToReport: null });
  });
});
