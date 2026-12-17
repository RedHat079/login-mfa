import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { OrgAuthzService } from '../org/org-authz.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LESSONS, findLesson } from './content/index.js';

/**
 * Con menos personas que esto, unos totales identificarían a alguien (con 1 persona, "el 100 % aprobó" ES esa
 * persona). Por debajo de este número, en modo "totales" no se enseña ninguna cifra.
 */
export const MIN_GROUP = 3;

const MAX_DUE_MS = 366 * 24 * 60 * 60_000;

/**
 * Capacitación vista por la ORGANIZACIÓN: qué lecciones asigna y cómo va su gente.
 * Reglas de privacidad (docs/formacion-phishing.md):
 *  - Solo se ve el progreso de las lecciones que la propia organización asignó.
 *  - Solo cuentan las personas que tienen el aviso al día; las demás se cuentan aparte, sin datos.
 *  - Con visibilidad "totales" nunca salen nombres, y con muy poca gente tampoco cifras.
 *  - Cada consulta de resultados queda en el registro de la organización.
 */
@Injectable()
export class OrgTrainingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: OrgAuthzService,
    private readonly audit: AuditService,
  ) {}

  /** Qué lecciones hay y cuáles tiene asignadas la organización. */
  async assignments(userId: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'training:report', false);
    const rows = await this.prisma.trainingAssignment.findMany({ where: { orgId: ctx.org.id } });
    const byLesson = new Map(rows.map((a) => [a.lessonId, a]));
    return LESSONS.map((l) => ({
      id: l.id,
      title: l.title,
      minutes: l.minutes,
      questions: l.quiz.length,
      assigned: byLesson.has(l.id),
      dueAt: byLesson.get(l.id)?.dueAt ?? null,
    }));
  }

  async assign(userId: string, sudoActive: boolean, lessonId: string, dueAt?: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'training:assign', sudoActive);
    if (!findLesson(lessonId)) throw new NotFoundException('Lección no encontrada');
    let due: Date | null = null;
    if (dueAt) {
      due = new Date(dueAt);
      const ms = due.getTime() - Date.now();
      if (Number.isNaN(ms) || ms <= 0 || ms > MAX_DUE_MS) throw new BadRequestException('La fecha límite debe ser futura y de menos de un año');
    }
    await this.prisma.trainingAssignment.upsert({
      where: { orgId_lessonId: { orgId: ctx.org.id, lessonId } },
      create: { orgId: ctx.org.id, lessonId, assignedById: userId, dueAt: due },
      update: { dueAt: due, assignedById: userId },
    });
    await this.audit.record({ type: 'TRAINING_ASSIGNED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { lessonId, dueAt: due?.toISOString() ?? null } });
  }

  async unassign(userId: string, sudoActive: boolean, lessonId: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'training:assign', sudoActive);
    const { count } = await this.prisma.trainingAssignment.deleteMany({ where: { orgId: ctx.org.id, lessonId } });
    if (count !== 1) throw new NotFoundException('Esa lección no está asignada');
    await this.audit.record({ type: 'TRAINING_UNASSIGNED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { lessonId } });
  }

  /** Cómo va la gente en las lecciones asignadas. Lo que sale depende de la visibilidad que eligió la organización. */
  async report(userId: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'training:report', false);

    const members = await this.prisma.membership.findMany({
      // Quien está de baja (fase 6) no sale en el informe: ya no se le puede exigir una lección.
      where: { orgId: ctx.org.id, archivedAt: null },
      include: { user: { select: { name: true, email: true } } },
    });
    // Solo cuentan las personas que aceptaron el aviso vigente.
    const included = members.filter((m) => m.noticeRevision === ctx.org.noticeRevision);
    const assigned = await this.prisma.trainingAssignment.findMany({ where: { orgId: ctx.org.id } });
    const assignedLessons = assigned.flatMap((a) => {
      const lesson = findLesson(a.lessonId);
      return lesson ? [{ a, lesson }] : [];
    });

    const progress = await this.prisma.lessonProgress.findMany({
      where: { userId: { in: included.map((m) => m.userId) }, lessonId: { in: assignedLessons.map((x) => x.lesson.id) } },
    });
    const passedBy = (lessonId: string, version: number) =>
      new Set(progress.filter((p) => p.lessonId === lessonId && p.lessonVersion === version && p.passedAt).map((p) => p.userId));

    const named = ctx.org.resultsVisibility === 'NAMED';
    const hidden = !named && included.length < MIN_GROUP;
    const now = Date.now();

    const lessons = assignedLessons.map(({ a, lesson }) => {
      const base = { id: lesson.id, title: lesson.title, dueAt: a.dueAt };
      if (hidden) return base;
      const passed = passedBy(lesson.id, lesson.version);
      const passedCount = included.filter((m) => passed.has(m.userId)).length;
      const overdue = a.dueAt && a.dueAt.getTime() < now ? included.length - passedCount : 0;
      return {
        ...base,
        passed: passedCount,
        pending: included.length - passedCount,
        overdue,
        percent: included.length === 0 ? 0 : Math.round((passedCount / included.length) * 100),
      };
    });

    const people = named
      ? included.map((m) => ({
          name: m.user.name,
          email: m.user.email,
          lessons: assignedLessons.map(({ lesson }) => {
            const p = progress.find((x) => x.userId === m.userId && x.lessonId === lesson.id && x.lessonVersion === lesson.version);
            return { id: lesson.id, passed: !!p?.passedAt, bestScore: p?.bestScore ?? null, attempts: p?.attempts ?? 0 };
          }),
        }))
      : undefined;

    await this.audit.record({
      type: 'ORG_REPORT_READ',
      outcome: 'SUCCESS',
      userId,
      orgId: ctx.org.id,
      metadata: { visibility: ctx.org.resultsVisibility, included: included.length, named },
    });

    return {
      visibility: ctx.org.resultsVisibility,
      minGroup: MIN_GROUP,
      members: { total: members.length, included: included.length, withoutNotice: members.length - included.length },
      hidden,
      lessons,
      ...(people && { people }),
    };
  }
}
