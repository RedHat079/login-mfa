import type { Prisma } from '../../generated/prisma/client.js';
import { emailDomain } from '../../org/domains.js';
import { DAY_MS, MIN_DAYS_BETWEEN_SIMULATIONS } from './rules.js';

type Db = Prisma.TransactionClient;

export type Recipient = { userId: string; name: string; email: string };

/** Por qué una persona NO puede recibir un correo de simulación. Siempre se vuelve a comprobar justo antes de enviar. */
export type SkipReason = 'left-org' | 'archived' | 'notice-outdated' | 'org-inactive' | 'account-disabled' | 'email-unverified' | 'domain-unverified' | 'template-gone';

/**
 * Quién puede recibir simulaciones de una organización: miembros con el aviso de la revisión vigente, cuenta activa y correo
 * verificado, con correo de un dominio VERIFICADO de la organización, y sin otra simulación reciente.
 * Es la barrera que impide usar el servicio para escribir a gente ajena a la empresa.
 */
export async function eligibleRecipients(db: Db, org: { id: string; noticeRevision: number }, now: Date): Promise<Recipient[]> {
  const domains = await db.orgDomain.findMany({ where: { orgId: org.id, verifiedAt: { not: null } }, select: { domain: true } });
  const verified = new Set(domains.map((d) => d.domain));
  if (verified.size === 0) return [];
  const members = await db.membership.findMany({
    where: {
      orgId: org.id,
      archivedAt: null, // quien está de baja no recibe simulaciones (fase 6)
      noticeRevision: org.noticeRevision,
      user: {
        disabledAt: null,
        emailVerifiedAt: { not: null },
        campaignTargets: { none: { scheduledAt: { gt: new Date(now.getTime() - MIN_DAYS_BETWEEN_SIMULATIONS * DAY_MS) }, status: { in: ['SCHEDULED', 'SENDING', 'SENT'] } } },
      },
    },
    select: { userId: true, user: { select: { name: true, email: true } } },
    orderBy: { createdAt: 'asc' },
  });
  return members.filter((m) => {
    const domain = emailDomain(m.user.email);
    return domain !== null && verified.has(domain);
  }).map((m) => ({ userId: m.userId, name: m.user.name, email: m.user.email }));
}

/** Comprobación individual, justo antes de enviar: devuelve el motivo para omitir, o null si se puede enviar. */
export async function skipReasonFor(db: Db, userId: string, orgId: string): Promise<SkipReason | null> {
  const membership = await db.membership.findUnique({
    where: { userId },
    select: {
      orgId: true,
      noticeRevision: true,
      archivedAt: true,
      org: { select: { status: true, noticeRevision: true } },
      user: { select: { email: true, disabledAt: true, emailVerifiedAt: true } },
    },
  });
  if (!membership || membership.orgId !== orgId) return 'left-org';
  if (membership.archivedAt) return 'archived';
  if (membership.org.status !== 'ACTIVE') return 'org-inactive';
  if (membership.noticeRevision !== membership.org.noticeRevision) return 'notice-outdated';
  if (membership.user.disabledAt) return 'account-disabled';
  if (!membership.user.emailVerifiedAt) return 'email-unverified';
  const mailDomain = emailDomain(membership.user.email);
  if (!mailDomain) return 'domain-unverified';
  const domain = await db.orgDomain.findFirst({ where: { orgId, domain: mailDomain, verifiedAt: { not: null } }, select: { id: true } });
  return domain ? null : 'domain-unverified';
}
