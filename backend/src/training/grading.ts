import { BadRequestException } from '@nestjs/common';
import { PASS_SCORE, type Lesson } from './content/index.js';

export type QuestionResult = { questionId: string; correct: boolean; explanation: string };
export type GradeResult = { total: number; correctCount: number; score: number; passed: boolean; results: QuestionResult[] };

/**
 * Comprueba la forma de las respuestas: una por pregunta, cada una un número entero que sea una opción real.
 * Todo lo demás se rechaza: nada de listas más cortas, más largas, textos ni números fuera de rango.
 */
export function assertValidAnswers(lesson: Lesson, answers: unknown): asserts answers is number[] {
  if (!Array.isArray(answers) || answers.length !== lesson.quiz.length) {
    throw new BadRequestException(`Responde las ${lesson.quiz.length} preguntas`);
  }
  answers.forEach((a, i) => {
    if (!Number.isInteger(a) || (a as number) < 0 || (a as number) >= lesson.quiz[i].options.length) {
      throw new BadRequestException('Una de las respuestas no es válida');
    }
  });
}

/** Corrige un cuestionario. Función pura: el mismo envío da siempre el mismo resultado. */
export function grade(lesson: Lesson, answers: number[]): GradeResult {
  const results = lesson.quiz.map((q, i) => ({ questionId: q.id, correct: answers[i] === q.correct, explanation: q.explanation }));
  const correctCount = results.filter((r) => r.correct).length;
  const total = lesson.quiz.length;
  const score = Math.round((correctCount / total) * 100);
  return { total, correctCount, score, passed: score >= PASS_SCORE, results };
}
