import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { AuthzService } from '../authz/authz.service.js';
import type { Actor } from '../authz/policy.js';
import type { OrgStatus } from '../generated/prisma/enums.js';
import { MailService } from '../mail/mail.service.js';
import { templates } from '../mail/templates.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Lo que hace la PLATAFORMA con las organizaciones: ver, aprobar, rechazar, suspender y reactivar.
 * Ve la organización (nombre, estado, quién la pidió, sus dominios, cuántos miembros), pero NUNCA a sus
 * empleados ni sus resultados. Cada cambio de estado es un reclamo atómico (updateMany con el estado esperado).
 */
@Injectable()
export class OrgPlatformService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  async list(status?: OrgStatus) {
    const orgs = await this.prisma.organization.findMany({
      where: status ? { status } : {},
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { _count: { select: { members: true } }, domains: { select: { domain: true, verifiedAt: true }, orderBy: { createdAt: 'asc' } } },
    });
    const ids = [...new Set(orgs.map((o) => o.requestedById))];
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } });
    const byId = new Map(users.map((u) => [u.id, u]));
    return orgs.map((o) => ({
      id: o.id,
      name: o.name,
      status: o.status,
      createdAt: o.createdAt,
      decidedAt: o.decidedAt,
      requestedBy: byId.get(o.requestedById) ?? null,
      memberCount: o._count.members,
      domains: o.domains.map((d) => ({ domain: d.domain, verified: !!d.verifiedAt })),
    }));
  }

  private async load(id: string) {
    const org = await this.prisma.organization.findUnique({ where: { id } });
    if (!org) throw new NotFoundException('Organización no encontrada');
    return org;
  }

  /** Correos de los administradores de la organización, para avisarles de la decisión. */
  private async adminContacts(orgId: string) {
    const rows = await this.prisma.membership.findMany({ where: { orgId, role: 'ORG_ADMIN' }, include: { user: { select: { name: true, email: true } } } });
    return rows.map((r) => r.user);
  }

  private notify(contacts: { name: string; email: string }[], orgName: string, kind: 'approved' | 'rejected' | 'suspended' | 'reactivated', reason?: string) {
    for (const c of contacts) this.mail.queue(templates.orgDecision(c.email, c.name, orgName, kind, reason));
  }

  async approve(actor: Actor, sudoActive: boolean, id: string) {
    const org = await this.load(id);
    // Dos personas distintas: quien la solicitó no puede aprobarla.
    await this.authz.enforceApproveOrg(actor, sudoActive, org.requestedById);
    const { count } = await this.prisma.organization.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'ACTIVE', decidedById: actor.id, decidedAt: new Date() },
    });
    if (count !== 1) throw new ConflictException('La organización ya no está pendiente');
    await this.audit.record({ type: 'ORG_APPROVED', outcome: 'SUCCESS', userId: actor.id, orgId: id, metadata: { name: org.name } });
    this.notify(await this.adminContacts(id), org.name, 'approved');
  }

  /** Rechazar borra la solicitud (el registro de auditoría conserva qué fue y quién la rechazó). */
  async reject(actor: Actor, id: string, reason?: string) {
    const org = await this.load(id);
    const contacts = await this.adminContacts(id);
    const { count } = await this.prisma.organization.deleteMany({ where: { id, status: 'PENDING' } });
    if (count !== 1) throw new ConflictException('La organización ya no está pendiente');
    await this.audit.record({ type: 'ORG_REJECTED', outcome: 'SUCCESS', userId: actor.id, orgId: id, metadata: { name: org.name, ...(reason && { reason }) } });
    this.notify(contacts, org.name, 'rejected', reason);
  }

  async suspend(actor: Actor, id: string, reason?: string) {
    const org = await this.load(id);
    const { count } = await this.prisma.organization.updateMany({ where: { id, status: 'ACTIVE' }, data: { status: 'SUSPENDED', decidedById: actor.id, decidedAt: new Date() } });
    if (count !== 1) throw new ConflictException('La organización no está activa');
    await this.audit.record({ type: 'ORG_SUSPENDED', outcome: 'SUCCESS', userId: actor.id, orgId: id, metadata: { name: org.name, ...(reason && { reason }) } });
    this.notify(await this.adminContacts(id), org.name, 'suspended', reason);
  }

  async reactivate(actor: Actor, id: string) {
    const org = await this.load(id);
    const { count } = await this.prisma.organization.updateMany({ where: { id, status: 'SUSPENDED' }, data: { status: 'ACTIVE', decidedById: actor.id, decidedAt: new Date() } });
    if (count !== 1) throw new ConflictException('La organización no está suspendida');
    await this.audit.record({ type: 'ORG_REACTIVATED', outcome: 'SUCCESS', userId: actor.id, orgId: id, metadata: { name: org.name } });
    this.notify(await this.adminContacts(id), org.name, 'reactivated');
  }
}
