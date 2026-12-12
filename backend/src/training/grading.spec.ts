import { BadRequestException } from '@nestjs/common';
import { PASS_SCORE, type Lesson } from './content/index.js';
import { assertValidAnswers, grade } from './grading.js';
import { statusOf } from './training.service.js';

const q = (id: string, correct: number) => ({ id, text: id, options: ['a', 'b', 'c', 'd'], correct, explanation: `por qué ${id}` });
const lesson: Lesson = { id: 'x', version: 2, title: 't', summary: 's', minutes: 1, sections: [], quiz: [q('q1', 0), q('q2', 1), q('q3', 2), q('q4', 3), q('q5', 0)] };

describe('assertValidAnswers', () => {
  it('acepta una respuesta válida por pregunta', () => {
    expect(() => assertValidAnswers(lesson, [0, 1, 2, 3, 0])).not.toThrow();
  });
  it.each([
    ['no es lista', 'hola'],
    ['faltan respuestas', [0, 1]],
    ['sobran respuestas', [0, 1, 2, 3, 0, 1]],
    ['negativa', [0, 1, 2, 3, -1]],
    ['fuera de rango', [0, 1, 2, 3, 4]],
    ['decimal', [0, 1, 2, 3, 1.5]],
    ['texto', [0, 1, 2, 3, '1']],
    ['nula', [0, 1, 2, 3, null]],
    ['NaN', [0, 1, 2, 3, NaN]],
  ])('rechaza: %s', (_n, answers) => {
    expect(() => assertValidAnswers(lesson, answers)).toThrow(BadRequestException);
  });
});

describe('grade', () => {
  it('todo correcto: 100 y aprobado', () => {
    const r = grade(lesson, [0, 1, 2, 3, 0]);
    expect(r).toMatchObject({ total: 5, correctCount: 5, score: 100, passed: true });
    expect(r.results.every((x) => x.correct)).toBe(true);
  });
  it('4 de 5 = 80: justo en el umbral aprueba', () => {
    const r = grade(lesson, [0, 1, 2, 3, 1]);
    expect(r).toMatchObject({ correctCount: 4, score: PASS_SCORE, passed: true });
    expect(r.results[4].correct).toBe(false);
  });
  it('3 de 5 = 60: no aprueba', () => {
    expect(grade(lesson, [0, 1, 2, 0, 1])).toMatchObject({ correctCount: 3, score: 60, passed: false });
  });
  it('todo mal: 0', () => {
    expect(grade(lesson, [1, 0, 0, 0, 1])).toMatchObject({ correctCount: 0, score: 0, passed: false });
  });
  it('devuelve la explicación de cada pregunta, acierte o falle', () => {
    const r = grade(lesson, [1, 1, 2, 3, 0]);
    expect(r.results.map((x) => x.explanation)).toEqual(['por qué q1', 'por qué q2', 'por qué q3', 'por qué q4', 'por qué q5']);
  });
  it('es determinista', () => {
    expect(grade(lesson, [0, 0, 0, 0, 0])).toEqual(grade(lesson, [0, 0, 0, 0, 0]));
  });
});

describe('statusOf', () => {
  const p = (over: object) => ({ lessonVersion: 2, passedAt: null, bestScore: 0, attempts: 1, ...over });
  it('sin progreso: no empezada', () => expect(statusOf(lesson, undefined)).toBe('NOT_STARTED'));
  it('intentos sin aprobar: en curso', () => expect(statusOf(lesson, p({}))).toBe('IN_PROGRESS'));
  it('aprobada en la versión actual: aprobada', () => expect(statusOf(lesson, p({ passedAt: new Date() }))).toBe('PASSED'));
  it('aprobada en una versión anterior: desactualizada', () => expect(statusOf(lesson, p({ lessonVersion: 1, passedAt: new Date() }))).toBe('OUTDATED'));
  it('sin aprobar en una versión anterior: en curso', () => expect(statusOf(lesson, p({ lessonVersion: 1 }))).toBe('IN_PROGRESS'));
});
