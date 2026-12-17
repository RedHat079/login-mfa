import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LESSONS, findLesson, type Lesson } from './content/index.js';
import { assertValidAnswers, grade } from './grading.js';

export type LessonStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'PASSED' | 'OUTDATED';

type Progress = { lessonVersion: number; passedAt: Date | null; bestScore: number; attempts: number } | undefined;

/**
 * Estado de una lección para una persona.
 *  - OUTDATED: la aprobó, pero la lección cambió de versión desde entonces: debe repetirla.
 */
export function statusOf(lesson: Lesson, progress: Progress): LessonStatus {
  if (!progress) return 'NOT_STARTED';
  if (progress.lessonVersion !== lesson.version) return progress.passedAt ? 'OUTDATED' : 'IN_PROGRESS';
  return progress.passedAt ? 'PASSED' : 'IN_PROGRESS';
}

/** Lo que ve la persona de una lección: el texto, y de las preguntas SOLO enunciado y opciones (nunca la correcta ni la explicación). */
export function lessonView(lesson: Lesson) {
  return {
    id: lesson.id,
    version: lesson.version,
    title: lesson.title,
    summary: lesson.summary,
    minutes: lesson.minutes,
    sections: lesson.sections,
    quiz: lesson.quiz.map((q) => ({ id: q.id, text: q.text, options: q.options })),
  };
}

/** Capacitación: la biblioteca de lecciones, los cuestionarios y el progreso de cada persona. */
@Injectable()
export class TrainingService {
  constructor(private readonly prisma: PrismaService) {}

  /** Todas las lecciones con el estado de esta persona y, si su organización está activa, qué le asignó. */
  async list(userId: string) {
    const [progress, membership] = await Promise.all([
      this.prisma.lessonProgress.findMany({ where: { userId } }),
      this.prisma.membership.findUnique({ where: { userId }, include: { org: { select: { status: true, assignments: true } } } }),
    ]);
    const byLesson = new Map(progress.map((p) => [p.lessonId, p]));
    // Las asignaciones de una organización suspendida o pendiente no se muestran. A quien está de baja
    // tampoco: ya no se le puede exigir una lección, aunque conserva su progreso y puede seguir estudiando.
    const active = membership?.org.status === 'ACTIVE' && !membership.archivedAt;
    const assignments = new Map((active ? membership.org.assignments : []).map((a) => [a.lessonId, a.dueAt]));
    const now = Date.now();
    return LESSONS.map((l) => {
      const p = byLesson.get(l.id);
      const status = statusOf(l, p);
      const assigned = assignments.has(l.id);
      const dueAt = assignments.get(l.id) ?? null;
      return {
        id: l.id,
        title: l.title,
        summary: l.summary,
        minutes: l.minutes,
        questions: l.quiz.length,
        status,
        bestScore: p && p.lessonVersion === l.version ? p.bestScore : null,
        attempts: p && p.lessonVersion === l.version ? p.attempts : 0,
        assigned,
        dueAt,
        overdue: assigned && !!dueAt && dueAt.getTime() < now && status !== 'PASSED',
      };
    });
  }

  lesson(id: string) {
    const lesson = findLesson(id);
    if (!lesson) throw new NotFoundException('Lección no encontrada');
    return lessonView(lesson);
  }

  /** Corrige, guarda el progreso (de forma atómica) y devuelve el resultado con las explicaciones. */
  async submit(userId: string, lessonId: string, answers: unknown) {
    const lesson = findLesson(lessonId);
    if (!lesson) throw new NotFoundException('Lección no encontrada');
    assertValidAnswers(lesson, answers);
    const result = grade(lesson, answers);
    const now = new Date();

    // Una sola sentencia: dos envíos a la vez no pierden intentos ni pisan la mejor nota. Si la lección cambió de
    // versión desde el último intento, el progreso anterior se reinicia.
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO "LessonProgress" ("id", "userId", "lessonId", "lessonVersion", "attempts", "bestScore", "passedAt", "startedAt", "lastAttemptAt")
      VALUES (gen_random_uuid(), ${userId}::uuid, ${lesson.id}, ${lesson.version}, 1, ${result.score}, ${result.passed ? now : null}::timestamp(3), ${now}, ${now})
      ON CONFLICT ("userId", "lessonId") DO UPDATE SET
        "attempts" = CASE WHEN "LessonProgress"."lessonVersion" = EXCLUDED."lessonVersion" THEN "LessonProgress"."attempts" + 1 ELSE 1 END,
        "bestScore" = CASE WHEN "LessonProgress"."lessonVersion" = EXCLUDED."lessonVersion" THEN GREATEST("LessonProgress"."bestScore", EXCLUDED."bestScore") ELSE EXCLUDED."bestScore" END,
        "passedAt" = CASE WHEN "LessonProgress"."lessonVersion" = EXCLUDED."lessonVersion" THEN COALESCE("LessonProgress"."passedAt", EXCLUDED."passedAt") ELSE EXCLUDED."passedAt" END,
        "lessonVersion" = EXCLUDED."lessonVersion",
        "lastAttemptAt" = EXCLUDED."lastAttemptAt"`);

    const progress = await this.prisma.lessonProgress.findUniqueOrThrow({ where: { userId_lessonId: { userId, lessonId: lesson.id } } });
    return { ...result, status: statusOf(lesson, progress), bestScore: progress.bestScore, attempts: progress.attempts };
  }
}
