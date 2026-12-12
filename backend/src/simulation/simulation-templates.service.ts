import { Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { OrgAuthzService } from '../org/org-authz.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TEMPLATES, findTemplate } from './templates/catalog.js';
import { renderTemplate } from './templates/render.js';
import { checkCatalog } from './templates/rules.js';
import { CATEGORY_LABEL } from './templates/types.js';

/** Datos de ejemplo de la vista previa: nunca un enlace ni una persona reales. */
const SAMPLE = { firstName: 'Alex', link: 'https://simulacro.invalid/ejemplo' };

/**
 * Plantillas de simulación vistas por una ORGANIZACIÓN (fase 3: solo lectura y vista previa; el envío llega en la fase 4).
 * Al arrancar comprueba que todo el catálogo cumple las reglas automáticas: si no, el servidor NO arranca.
 */
@Injectable()
export class SimulationTemplatesService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: OrgAuthzService,
  ) {}

  onModuleInit() {
    const violations = checkCatalog(TEMPLATES);
    if (violations.length > 0) {
      throw new Error(`Las plantillas de simulación incumplen las reglas:\n${violations.map((v) => `- [${v.code}] ${v.message}`).join('\n')}`);
    }
  }

  async list(userId: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'template:read', false);
    return TEMPLATES.map((t) => ({
      id: t.id,
      title: t.title,
      category: t.category,
      categoryLabel: CATEGORY_LABEL[t.category],
      difficulty: t.difficulty,
      sender: t.sender,
      subject: renderTemplate(t, { ...SAMPLE, orgName: ctx.org.name }).subject,
    }));
  }

  /** Cómo se vería el correo, con las señales de alarma para quien lo prepara. Nada de esto se envía. */
  async preview(userId: string, id: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'template:read', false);
    const t = findTemplate(id);
    if (!t) throw new NotFoundException('Plantilla no encontrada');
    const r = renderTemplate(t, { ...SAMPLE, orgName: ctx.org.name });
    return {
      id: t.id,
      version: t.version,
      title: t.title,
      category: t.category,
      categoryLabel: CATEGORY_LABEL[t.category],
      difficulty: t.difficulty,
      sender: r.from,
      subject: r.subject,
      paragraphs: r.paragraphs,
      linkLabel: r.linkLabel,
      footer: r.footer,
      flags: t.flags,
    };
  }
}
