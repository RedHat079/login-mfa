import { LESSONS, PASS_SCORE, findLesson } from './content/index.js';
import { lessonView } from './training.service.js';

describe('contenido de la capacitación', () => {
  it('hay lecciones, con identificadores únicos y con forma válida para la URL', () => {
    expect(LESSONS.length).toBeGreaterThanOrEqual(6);
    const ids = LESSONS.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]{1,64}$/);
  });

  it.each(LESSONS.map((l) => [l.id, l] as const))('%s: versión, texto y tiempo están completos', (_id, l) => {
    expect(Number.isInteger(l.version) && l.version >= 1).toBe(true);
    expect(l.title.length).toBeGreaterThan(3);
    expect(l.summary.length).toBeGreaterThan(10);
    expect(l.minutes).toBeGreaterThan(0);
    expect(l.sections.length).toBeGreaterThanOrEqual(2);
    for (const s of l.sections) {
      expect(s.title).toBeTruthy();
      expect(s.body.length + (s.points?.length ?? 0)).toBeGreaterThan(0);
    }
  });

  it.each(LESSONS.map((l) => [l.id, l] as const))('%s: cada pregunta tiene opciones, una correcta válida y explicación', (_id, l) => {
    expect(l.quiz.length).toBeGreaterThanOrEqual(3);
    const qids = l.quiz.map((q) => q.id);
    expect(new Set(qids).size).toBe(qids.length);
    for (const q of l.quiz) {
      expect(q.options.length).toBeGreaterThanOrEqual(3);
      expect(new Set(q.options).size).toBe(q.options.length);
      expect(Number.isInteger(q.correct) && q.correct >= 0 && q.correct < q.options.length).toBe(true);
      expect(q.explanation.length).toBeGreaterThan(15);
    }
  });

  it('las respuestas correctas no están siempre en la misma posición', () => {
    const counts = new Map<number, number>();
    for (const l of LESSONS) for (const q of l.quiz) counts.set(q.correct, (counts.get(q.correct) ?? 0) + 1);
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    expect(counts.size).toBeGreaterThanOrEqual(3);
    for (const n of counts.values()) expect(n / total).toBeLessThan(0.5);
  });

  it('aprobar exige un porcentaje alto pero no perfecto', () => {
    expect(PASS_SCORE).toBeGreaterThanOrEqual(70);
    expect(PASS_SCORE).toBeLessThan(100);
  });

  it('findLesson encuentra por id y devuelve undefined si no existe', () => {
    expect(findLesson(LESSONS[0].id)).toBe(LESSONS[0]);
    expect(findLesson('no-existe')).toBeUndefined();
  });

  it('lo que ve la persona NO incluye la respuesta correcta ni las explicaciones', () => {
    for (const l of LESSONS) {
      const json = JSON.stringify(lessonView(l));
      expect(json).not.toContain('"correct"');
      expect(json).not.toContain('"explanation"');
      for (const q of l.quiz) expect(json).not.toContain(q.explanation);
    }
  });
});
