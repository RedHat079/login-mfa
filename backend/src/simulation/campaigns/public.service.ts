import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { findTemplate } from '../templates/catalog.js';
import { CATEGORY_LABEL } from '../templates/types.js';
import { judgeVisit } from './rules.js';
import { TOKEN_SHAPE, hashToken } from './token.js';

export type VisitKind = 'click' | 'report';

/** Lección que mejor encaja con cada tipo de señal, para el "momento de aprendizaje". */
const LESSON_FOR: Record<string, string> = { credentials: 'fake-sites', document: 'email-check', delivery: 'email-check', payment: 'email-check', authority: 'phishing-basics', 'it-alert': 'phishing-basics' };

/**
 * Lo que ve la persona al llegar desde un correo de simulación (sin sesión: el enlace secreto del correo es la llave).
 *
 *  - Solo cuenta si llega de un navegador de verdad: ver `judgeVisit` (robots de filtros de correo, previsualizadores, clics
 *    instantáneos). Las visitas descartadas se cuentan aparte, no se pierden.
 *  - Nunca se guarda nada de lo que la persona escriba (la página ni siquiera tiene formularios).
 *  - Un enlace desconocido, mal formado o de un correo que no se envió responde 404, siempre igual.
 */
@Injectable()
export class PublicSimulationService {
  constructor(private readonly prisma: PrismaService) {}

  async visit(kind: VisitKind, token: string, userAgent: string | undefined, now = new Date()) {
    if (!TOKEN_SHAPE.test(token)) throw new NotFoundException('Enlace no válido');
    const target = await this.prisma.campaignTarget.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { campaign: { select: { templateId: true, org: { select: { name: true } } } } },
    });
    if (!target || target.status !== 'SENT') throw new NotFoundException('Enlace no válido');

    const verdict = judgeVisit(userAgent, target.sentAt, now);
    if (verdict.bot) {
      await this.prisma.campaignTarget.update({ where: { id: target.id }, data: { botClicks: { increment: 1 } } });
    } else if (kind === 'click') {
      // El primer clic humano es el que cuenta (updateMany con filtro: dos clics a la vez no se pisan).
      await this.prisma.campaignTarget.updateMany({ where: { id: target.id, clickedAt: null }, data: { clickedAt: now } });
    } else {
      await this.prisma.campaignTarget.updateMany({ where: { id: target.id, reportedAt: null }, data: { reportedAt: now } });
    }

    const template = findTemplate(target.campaign.templateId);
    return {
      kind,
      orgName: target.campaign.org.name,
      title: template?.title ?? null,
      category: template ? CATEGORY_LABEL[template.category] : null,
      flags: template?.flags ?? [],
      lessonId: template ? (LESSON_FOR[template.category] ?? 'phishing-basics') : 'phishing-basics',
    };
  }
}
