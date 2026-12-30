import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { loginAttemptKey } from '../auth/login-attempts.service.js';
import { MailService } from '../mail/mail.service.js';
import { templates } from '../mail/templates.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Quita de los metadatos de auditoría lo que identifica a OTRAS personas (ids o correos ajenos): la copia es
 * de tus datos, no de los de quien aparece en tus acciones.
 */
export function ownMetadata(metadata: Prisma.JsonValue | null): Record<string, unknown> | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const out = Object.fromEntries(Object.entries(metadata).filter(([key]) => !/user_?id|email/i.test(key)));
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Derechos sobre los propios datos: llevarse una copia (portabilidad) y eliminar la cuenta (supresión).
 * Las dos exigen haber confirmado la identidad hace menos de 5 minutos (lo comprueba el controlador).
 */
@Injectable()
export class AccountDataService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  /** Todo lo que la aplicación guarda de esta persona, legible. Nunca hashes, secretos ni datos de otras personas. */
  async export(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        signupIntent: true,
        emailVerifiedAt: true,
        mfaEnabled: true,
        createdAt: true,
        updatedAt: true,
        disabledAt: true,
        sessions: { select: { createdAt: true, lastSeenAt: true, expiresAt: true, stage: true, portal: true, ip: true, userAgent: true }, orderBy: { createdAt: 'desc' } },
        knownDevices: { select: { createdAt: true, lastSeenAt: true, ip: true, userAgent: true }, orderBy: { createdAt: 'desc' } },
        membership: { select: { role: true, createdAt: true, noticeRevision: true, noticeAcceptedAt: true, org: { select: { name: true, status: true, resultsVisibility: true } } } },
        lessonProgress: { select: { lessonId: true, lessonVersion: true, attempts: true, bestScore: true, passedAt: true, startedAt: true, lastAttemptAt: true }, orderBy: { lessonId: 'asc' } },
        // Las simulaciones de phishing que recibiste: qué se anotó de ti (nunca el enlace secreto).
        campaignTargets: {
          select: { status: true, sentAt: true, clickedAt: true, reportedAt: true, campaign: { select: { name: true, templateId: true, org: { select: { name: true } } } } },
          orderBy: { scheduledAt: 'desc' },
        },
      },
    });
    const [recoveryCodesLeft, invitations, events] = await Promise.all([
      this.prisma.recoveryCode.count({ where: { userId, usedAt: null } }),
      this.prisma.orgInvitation.findMany({
        where: { email: user.email.toLowerCase() },
        select: { role: true, createdAt: true, expiresAt: true, usedAt: true, revokedAt: true, org: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.auditEvent.findMany({
        where: { userId },
        select: { createdAt: true, type: true, outcome: true, ip: true, userAgent: true, metadata: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    await this.audit.record({ type: 'ACCOUNT_EXPORTED', outcome: 'SUCCESS', userId });

    const { sessions, knownDevices, membership, lessonProgress, campaignTargets, ...account } = user;
    return {
      about:
        'Copia de los datos personales que Simulacro 507 guarda de tu cuenta. No incluye tu contraseña ni tu secreto de verificación: solo se guardan cifrados o como resumen (hash), y no se pueden recuperar.',
      generatedAt: new Date().toISOString(),
      account: { ...account, recoveryCodesLeft },
      sessions,
      knownDevices,
      organization: membership,
      invitations: invitations.map(({ org, ...i }) => ({ ...i, orgName: org.name })),
      training: lessonProgress,
      simulations: campaignTargets.map(({ campaign, ...t }) => ({ ...t, campaignName: campaign.name, templateId: campaign.templateId, orgName: campaign.org.name })),
      activity: events.map((e) => ({ ...e, metadata: ownMetadata(e.metadata) })),
    };
  }

  /**
   * Elimina la cuenta y todos sus datos personales, de forma inmediata e irreversible.
   *  - El equipo de la plataforma no puede borrarse a sí mismo: primero otro OWNER le quita el rol (así nunca
   *    desaparece el último propietario, y quien administra deja rastro de su salida).
   *  - El último administrador de una organización con más personas debe pasar el puesto antes. Si es la única
   *    persona de su organización, la organización se elimina con la cuenta.
   *  - El registro de auditoría conserva los eventos con el identificador de la cuenta (ya sin nombre ni correo
   *    detrás): es la traza de seguridad, y la aplicación no puede borrarla (es de solo insertar).
   */
  async delete(userId: string): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, email: true, role: true } });
    if (user.role !== 'USER') {
      throw new ConflictException({
        message: 'Las cuentas del equipo de la plataforma no se pueden eliminar a sí mismas: pide a un propietario que te quite el rol primero.',
        code: 'STAFF_CANNOT_SELF_DELETE',
      });
    }
    const email = user.email.toLowerCase();

    const orgDeleted = await this.prisma.$transaction(async (tx) => {
      const m = await tx.membership.findUnique({ where: { userId } });
      let deletedOrg: string | null = null;
      if (m) {
        // Bloquea la organización: nadie cambia sus administradores mientras se decide.
        await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${m.orgId}::uuid FOR UPDATE`;
        // Para borrar la organización cuentan TODAS las personas (también las de baja: su historial está ahí
        // dentro). Para el "último administrador" solo cuentan quienes pueden ejercer: las bajas no administran.
        const [members, admins] = await Promise.all([
          tx.membership.count({ where: { orgId: m.orgId } }),
          tx.membership.count({ where: { orgId: m.orgId, role: 'ORG_ADMIN', archivedAt: null } }),
        ]);
        if (members === 1) {
          await tx.organization.delete({ where: { id: m.orgId } }); // con sus dominios, invitaciones y asignaciones
          deletedOrg = m.orgId;
        } else if (m.role === 'ORG_ADMIN' && admins === 1) {
          throw new ConflictException({
            message: 'Eres el último administrador de tu organización: nombra a otra persona administradora (o quita a los demás miembros) antes de eliminar tu cuenta.',
            code: 'LAST_ORG_ADMIN',
          });
        }
      }
      // Las invitaciones a este correo también son datos de esta persona.
      await tx.orgInvitation.deleteMany({ where: { email } });
      await tx.loginAttempt.deleteMany({ where: { emailHash: loginAttemptKey(email) } });
      // Sesiones, dispositivos, códigos, enlaces de correo, pertenencia y progreso se borran en cascada.
      await tx.user.delete({ where: { id: userId } });
      return deletedOrg;
    });

    await this.audit.record({ type: 'ACCOUNT_DELETED', outcome: 'SUCCESS', userId, ...(orgDeleted && { orgId: orgDeleted }), metadata: { orgDeleted: !!orgDeleted } });
    this.mail.queue(templates.accountDeleted(email, user.name));
  }
}
