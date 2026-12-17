import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import type { AuditType } from '../generated/prisma/enums.js';
import { Prisma } from '../generated/prisma/client.js';
import { MailService } from '../mail/mail.service.js';
import { templates } from '../mail/templates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DomainVerifier } from './domain-verifier.js';
import { MAX_DOMAINS_PER_ORG, emailDomain, isPublicProvider, normalizeDomain, verifyRecord } from './domains.js';
import { OrgAuthzService, notInOrg, type Db, type OrgContext, mfaNeeded } from './org-authz.service.js';
import { ORG_ROLE_PERMISSIONS, type OrgRole } from './org-policy.js';
import { orgNotice } from './notice.js';
import type { UpdateOrgDto } from './org.dto.js';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60_000;
const MAX_PENDING_INVITATIONS = 200;
const MAX_INVITATIONS_PER_HOUR = 30;
const AUDIT_PAGE = 50;

export const ROLE_LABEL: Record<OrgRole, string> = {
  ORG_ADMIN: 'administrador',
  CAMPAIGN_MANAGER: 'gestor de campañas',
  REPORT_VIEWER: 'lector de reportes',
  EMPLOYEE: 'empleado',
};

/** Eventos que ve el administrador de una organización en su registro (solo los de su organización). */
export const ORG_AUDIT_TYPES: AuditType[] = [
  'ORG_REQUESTED', 'ORG_APPROVED', 'ORG_REJECTED', 'ORG_SUSPENDED', 'ORG_REACTIVATED', 'ORG_UPDATED',
  'ORG_DOMAIN_ADDED', 'ORG_DOMAIN_VERIFIED', 'ORG_DOMAIN_REMOVED', 'ORG_MEMBER_INVITED', 'ORG_INVITE_REVOKED',
  'ORG_MEMBER_JOINED', 'ORG_MEMBER_REMOVED', 'ORG_MEMBER_ROLE_CHANGED', 'ORG_MEMBER_LEFT', 'ORG_NOTICE_ACCEPTED',
  'ORG_MEMBER_ARCHIVED', 'ORG_MEMBER_REACTIVATED', 'ORG_ADMIN_TRANSFERRED',
  'ORG_REPORT_READ', 'ORG_SUBSCRIPTION_CHANGED', 'TRAINING_ASSIGNED', 'TRAINING_UNASSIGNED',
  'CAMPAIGN_CREATED', 'CAMPAIGN_APPROVED', 'CAMPAIGN_CANCELLED', 'CAMPAIGN_PAUSED', 'CAMPAIGN_RESUMED', 'CAMPAIGN_EMERGENCY_STOP',
];

/** Decisiones de la plataforma: la empresa ve "Plataforma", no el nombre de quien las tomó. */
const PLATFORM_EVENTS = new Set<AuditType>(['ORG_APPROVED', 'ORG_REJECTED', 'ORG_SUSPENDED', 'ORG_REACTIVATED', 'ORG_SUBSCRIPTION_CHANGED']);

const byPlatform = (e: { type: AuditType; metadata: unknown }) => PLATFORM_EVENTS.has(e.type) && (e.metadata as { by?: string } | null)?.by !== 'requester';

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/**
 * Organizaciones: la parte que usa su gente (solicitar, ver, dominios, miembros, invitaciones, aviso, registro).
 * Regla de oro: ninguna operación recibe el identificador de la organización; se deduce de quien actúa.
 */
const staffCannotJoin = () =>
  new ForbiddenException({ message: 'Las cuentas del equipo de la plataforma no pueden pertenecer a una organización', code: 'STAFF_NO_ORG' });

@Injectable()
export class OrgService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: OrgAuthzService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly verifier: DomainVerifier,
    private readonly config: ConfigService,
    private readonly entitlements: EntitlementsService,
  ) {}

  private appUrl = () => this.config.getOrThrow<string>('FRONTEND_ORIGIN');

  // ───────────── Ver ─────────────

  /** Todo lo que necesita la pantalla "Mi organización": la pertenencia, la organización y las invitaciones recibidas. */
  /**
   * El equipo de la plataforma no pertenece a ninguna organización: aprueba y suspende empresas, así que no
   * puede ser a la vez parte de una (separación de funciones). Su entrada ya no llega aquí; esto es la
   * segunda barrera.
   */
  private async assertNotStaff(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true } });
    if (user.role !== 'USER') throw staffCannotJoin();
  }

  async overview(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, emailVerifiedAt: true } });
    const ctx = await this.authz.load(this.prisma, userId);

    if (ctx) {
      // De baja: la pantalla lo dice con todas las letras y no ofrece nada que el servidor vaya a negar.
      const permissions = ctx.member.archived ? ORG_ROLE_PERMISSIONS[ctx.member.role].filter((p) => p === 'myorg:read' || p === 'myorg:leave') : ORG_ROLE_PERMISSIONS[ctx.member.role];
      return {
        membership: {
          role: ctx.member.role,
          permissions,
          noticeCurrent: ctx.memberNoticeRevision === ctx.org.noticeRevision,
          archived: !!ctx.member.archived,
          archivedAt: ctx.archivedAt,
        },
        org: {
          name: ctx.org.name,
          status: ctx.org.status,
          resultsVisibility: ctx.org.resultsVisibility,
          notice: orgNotice(ctx.org.name, ctx.org.resultsVisibility),
        },
        // El plan contratado solo lo ve quien administra la empresa, y de solo lectura (null = aún sin plan).
        plan: permissions.includes('myorg:billing-read') ? await this.entitlements.summary(ctx.org.id) : null,
        invitations: [],
      };
    }

    // Sin organización: las invitaciones dirigidas a SU correo verificado. Sin enlaces secretos: quien no es
    // dueño de ese correo no puede ver ni aceptar nada.
    const invitations = user.emailVerifiedAt
      ? await this.prisma.orgInvitation.findMany({
          where: { email: user.email.toLowerCase(), usedAt: null, revokedAt: null, expiresAt: { gt: new Date() }, org: { status: 'ACTIVE' } },
          include: { org: { select: { name: true, resultsVisibility: true } } },
          orderBy: { createdAt: 'desc' },
        })
      : [];
    return {
      membership: null,
      org: null,
      plan: null,
      invitations: invitations.map((i) => ({
        id: i.id,
        orgName: i.org.name,
        role: i.role,
        expiresAt: i.expiresAt,
        notice: orgNotice(i.org.name, i.org.resultsVisibility),
      })),
    };
  }

  // ───────────── Solicitar, ajustes, cancelar ─────────────

  async create(userId: string, name: string) {
    await this.assertNotStaff(userId);
    const { mfaEnabled } = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { mfaEnabled: true } });
    if (!mfaEnabled) throw mfaNeeded();
    try {
      const org = await this.prisma.$transaction(async (tx) => {
        const created = await tx.organization.create({ data: { name, requestedById: userId } });
        await tx.membership.create({
          data: { userId, orgId: created.id, role: 'ORG_ADMIN', noticeRevision: created.noticeRevision, noticeAcceptedAt: new Date() },
        });
        return created;
      });
      await this.audit.record({ type: 'ORG_REQUESTED', outcome: 'SUCCESS', userId, orgId: org.id, metadata: { name } });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('Ya perteneces a una organización');
      throw e;
    }
  }

  async updateSettings(userId: string, sudoActive: boolean, dto: UpdateOrgDto) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'myorg:update', sudoActive);
    const changes: Prisma.OrganizationUpdateInput = {};
    const fields: string[] = [];
    if (dto.name !== undefined && dto.name !== ctx.org.name) {
      changes.name = dto.name;
      fields.push('name');
    }
    if (dto.resultsVisibility !== undefined && dto.resultsVisibility !== ctx.org.resultsVisibility) {
      changes.resultsVisibility = dto.resultsVisibility;
      // Cambia lo que se les cuenta a los empleados: todos deben volver a aceptar el aviso.
      changes.noticeRevision = { increment: 1 };
      fields.push('resultsVisibility');
    }
    if (fields.length === 0) return { noticeRevisionBumped: false };
    await this.prisma.organization.update({ where: { id: ctx.org.id }, data: changes });
    await this.audit.record({ type: 'ORG_UPDATED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { fields } });
    return { noticeRevisionBumped: fields.includes('resultsVisibility') };
  }

  /** Retirar la solicitud mientras sigue pendiente. Solo si quien la hizo está solo en ella. */
  async cancel(userId: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'myorg:cancel', false);
    const members = await this.prisma.membership.count({ where: { orgId: ctx.org.id } });
    if (members > 1) throw new ConflictException('La solicitud ya tiene más miembros: sal de ella o pide que la rechace la plataforma');
    // Solo mientras sigue pendiente: si la aprobaron justo ahora, no se borra.
    const { count } = await this.prisma.organization.deleteMany({ where: { id: ctx.org.id, status: 'PENDING' } });
    if (count !== 1) throw new ConflictException({ message: 'La organización no está activa para esta acción', code: 'ORG_NOT_ACTIVE' });
    await this.audit.record({ type: 'ORG_REJECTED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { by: 'requester', name: ctx.org.name } });
  }

  async acceptNotice(userId: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'myorg:read', false);
    await this.prisma.membership.update({ where: { id: ctx.member.id }, data: { noticeRevision: ctx.org.noticeRevision, noticeAcceptedAt: new Date() } });
    await this.audit.record({ type: 'ORG_NOTICE_ACCEPTED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { revision: ctx.org.noticeRevision } });
  }

  // ───────────── Dominios ─────────────

  async listDomains(userId: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'domain:read', false);
    const rows = await this.prisma.orgDomain.findMany({ where: { orgId: ctx.org.id }, orderBy: { createdAt: 'asc' } });
    return rows.map((d) => ({
      id: d.id,
      domain: d.domain,
      verified: !!d.verifiedAt,
      verifiedAt: d.verifiedAt,
      // El registro DNS que debe crear solo se muestra mientras falta verificar.
      record: d.verifiedAt ? null : verifyRecord(d.domain, d.verifyToken),
    }));
  }

  async addDomain(userId: string, sudoActive: boolean, rawDomain: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'domain:manage', sudoActive);
    const domain = normalizeDomain(rawDomain);
    if (!domain) throw new BadRequestException('Escribe un dominio válido, por ejemplo miempresa.com');
    if (isPublicProvider(domain)) throw new BadRequestException('Ese es un proveedor de correo público: no demuestra que pertenezcas a una empresa');
    if ((await this.prisma.orgDomain.count({ where: { orgId: ctx.org.id } })) >= MAX_DOMAINS_PER_ORG) {
      throw new ConflictException(`Máximo ${MAX_DOMAINS_PER_ORG} dominios por organización`);
    }
    try {
      const row = await this.prisma.orgDomain.create({ data: { orgId: ctx.org.id, domain, verifyToken: randomBytes(16).toString('hex') } });
      await this.audit.record({ type: 'ORG_DOMAIN_ADDED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { domain } });
      return { id: row.id, domain, verified: false, verifiedAt: null, record: verifyRecord(domain, row.verifyToken) };
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('Ese dominio ya está en tu lista');
      throw e;
    }
  }

  async verifyDomain(userId: string, sudoActive: boolean, domainId: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'domain:manage', sudoActive);
    const row = await this.prisma.orgDomain.findFirst({ where: { id: domainId, orgId: ctx.org.id } });
    if (!row) throw new NotFoundException('Dominio no encontrado');
    if (row.verifiedAt) return { verified: true };

    if (!(await this.verifier.isVerified(row.domain, row.verifyToken))) {
      throw new HttpException(
        { message: 'Todavía no encontramos el registro DNS. Puede tardar unos minutos en propagarse: vuelve a intentarlo.', code: 'DNS_NOT_FOUND' },
        422,
      );
    }
    try {
      // verifiedDomain es único en toda la plataforma: si otra organización ya lo verificó, esto falla.
      await this.prisma.orgDomain.update({ where: { id: row.id }, data: { verifiedAt: new Date(), verifiedDomain: row.domain } });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('Ese dominio ya está verificado por otra organización');
      throw e;
    }
    await this.audit.record({ type: 'ORG_DOMAIN_VERIFIED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { domain: row.domain } });
    return { verified: true };
  }

  async removeDomain(userId: string, sudoActive: boolean, domainId: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'domain:manage', sudoActive);
    const row = await this.prisma.orgDomain.findFirst({ where: { id: domainId, orgId: ctx.org.id } });
    if (!row) throw new NotFoundException('Dominio no encontrado');
    await this.prisma.orgDomain.delete({ where: { id: row.id } });
    await this.audit.record({ type: 'ORG_DOMAIN_REMOVED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { domain: row.domain, wasVerified: !!row.verifiedAt } });
  }

  // ───────────── Miembros e invitaciones ─────────────

  async listMembers(userId: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'member:read', false);
    const members = await this.prisma.membership.findMany({
      where: { orgId: ctx.org.id },
      include: { user: { select: { name: true, email: true } } },
      // Primero quien está activo (archivedAt nulo), por antigüedad; las bajas al final.
      orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
    });
    // Las invitaciones pendientes solo las ve quien puede gestionarlas.
    const invitations =
      ctx.member.role === 'ORG_ADMIN'
        ? await this.prisma.orgInvitation.findMany({
            where: { orgId: ctx.org.id, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
            orderBy: { createdAt: 'desc' },
          })
        : [];
    return {
      members: members.map((m) => ({
        id: m.id,
        name: m.user.name,
        email: m.user.email,
        role: m.role,
        noticeCurrent: m.noticeRevision === ctx.org.noticeRevision,
        joinedAt: m.createdAt,
        you: m.userId === userId,
        // Baja reversible: sigue en la lista, aparte, y no ocupa puesto.
        archived: m.archivedAt !== null,
        archivedAt: m.archivedAt,
        archiveReason: m.archiveReason,
      })),
      invitations: invitations.map((i) => ({ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt })),
    };
  }

  async invite(userId: string, sudoActive: boolean, email: string, role: OrgRole) {
    const ctx = await this.authz.require(this.prisma, userId);
    const domain = emailDomain(email);
    const verified = domain
      ? (await this.prisma.orgDomain.count({ where: { orgId: ctx.org.id, domain, verifiedAt: { not: null } } })) > 0
      : false;
    await this.authz.enforce(ctx, 'member:invite', sudoActive, { newRole: role, emailDomainVerified: verified });

    const existing = await this.prisma.membership.findFirst({ where: { orgId: ctx.org.id, user: { email } } });
    // Quien está de baja sigue siendo miembro: se reactiva, no se vuelve a invitar (así conserva su historial).
    if (existing?.archivedAt) throw new ConflictException('Esa persona está de baja en tu organización: reactívala desde la lista de personas');
    if (existing) throw new ConflictException('Esa persona ya es miembro de tu organización');

    // Primero quién eres (arriba), después qué cubre tu plan: una invitación ya ocupa su puesto.
    const seats = await this.entitlements.assertCan(ctx.org.id, 'member:invite');

    const now = new Date();
    if ((await this.prisma.orgInvitation.count({ where: { orgId: ctx.org.id, usedAt: null, revokedAt: null, expiresAt: { gt: now } } })) >= MAX_PENDING_INVITATIONS) {
      throw new HttpException('Demasiadas invitaciones pendientes: retira alguna', 429);
    }
    if ((await this.prisma.orgInvitation.count({ where: { orgId: ctx.org.id, createdAt: { gt: new Date(now.getTime() - 60 * 60_000) } } })) >= MAX_INVITATIONS_PER_HOUR) {
      throw new HttpException('Demasiadas invitaciones en la última hora: espera un poco', 429);
    }

    // Reenviar = la anterior deja de valer (nunca hay dos invitaciones vivas para el mismo correo).
    await this.prisma.orgInvitation.updateMany({ where: { orgId: ctx.org.id, email, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    const invitation = await this.prisma.orgInvitation.create({
      data: { orgId: ctx.org.id, email, role, invitedById: userId, expiresAt: new Date(now.getTime() + INVITATION_TTL_MS) },
    });
    this.mail.queue(templates.orgInvitation(email, ctx.org.name, ROLE_LABEL[role], this.appUrl()));
    await this.audit.record({ type: 'ORG_MEMBER_INVITED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { invitationId: invitation.id, email, role } });
    return {
      id: invitation.id,
      email,
      role,
      expiresAt: invitation.expiresAt,
      // Para avisar en pantalla cuando se alcanza lo contratado (la invitación sí sale: se está usando el margen).
      seats: { used: (seats.used ?? 0) + 1, limit: seats.limit ?? 0, full: !!seats.seatsFull },
    };
  }

  async revokeInvitation(userId: string, sudoActive: boolean, invitationId: string) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'member:invite', sudoActive, { newRole: 'EMPLOYEE', emailDomainVerified: true });
    const { count } = await this.prisma.orgInvitation.updateMany({
      where: { id: invitationId, orgId: ctx.org.id, usedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count !== 1) throw new NotFoundException('Invitación no encontrada');
    await this.audit.record({ type: 'ORG_INVITE_REVOKED', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { invitationId, by: 'admin' } });
  }

  /** La persona invitada acepta. Todo lo que no cuadre responde igual (404): no se revela nada sobre invitaciones ajenas. */
  async acceptInvitation(userId: string, invitationId: string) {
    const notFound = () => new NotFoundException('Invitación no encontrada');
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, emailVerifiedAt: true, role: true } });
    if (!user.emailVerifiedAt) throw notFound();
    if (user.role !== 'USER') throw staffCannotJoin();

    const invitation = await this.prisma.orgInvitation.findUnique({ where: { id: invitationId }, include: { org: true } });
    if (
      !invitation ||
      invitation.email !== user.email.toLowerCase() ||
      invitation.usedAt ||
      invitation.revokedAt ||
      invitation.expiresAt.getTime() <= Date.now() ||
      invitation.org.status !== 'ACTIVE'
    ) {
      throw notFound();
    }
    // El dominio debe seguir verificado en este momento (pudo quitarse después de invitar).
    const domain = emailDomain(invitation.email);
    const stillVerified = domain ? (await this.prisma.orgDomain.count({ where: { orgId: invitation.orgId, domain, verifiedAt: { not: null } } })) > 0 : false;
    if (!stillVerified) throw notFound();

    try {
      await this.prisma.$transaction(async (tx) => {
        // Reclamo atómico: dos clics a la vez no crean dos pertenencias.
        const claimed = await tx.orgInvitation.updateMany({
          where: { id: invitation.id, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
          data: { usedAt: new Date() },
        });
        if (claimed.count !== 1) throw notFound();
        await tx.membership.create({
          data: { userId, orgId: invitation.orgId, role: invitation.role, noticeRevision: invitation.org.noticeRevision, noticeAcceptedAt: new Date() },
        });
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('Ya perteneces a una organización');
      throw e;
    }
    await this.audit.record({
      type: 'ORG_MEMBER_JOINED',
      outcome: 'SUCCESS',
      userId,
      orgId: invitation.orgId,
      metadata: { invitationId: invitation.id, role: invitation.role, noticeRevision: invitation.org.noticeRevision },
    });
  }

  async declineInvitation(userId: string, invitationId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
    const invitation = await this.prisma.orgInvitation.findUnique({ where: { id: invitationId } });
    if (!invitation || invitation.email !== user.email.toLowerCase()) throw new NotFoundException('Invitación no encontrada');
    const { count } = await this.prisma.orgInvitation.updateMany({ where: { id: invitation.id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
    if (count !== 1) throw new NotFoundException('Invitación no encontrada');
    await this.audit.record({ type: 'ORG_INVITE_REVOKED', outcome: 'SUCCESS', userId, orgId: invitation.orgId, metadata: { invitationId, by: 'invitee' } });
  }

  /**
   * Cambios que podrían dejar a la organización sin administrador. Se hacen dentro de una transacción que
   * bloquea la fila de la organización: dos administradores quitándose el rol a la vez no pueden dejarla vacía.
   */
  private async withOrgLock<T>(userId: string, fn: (tx: Db, ctx: OrgContext) => Promise<T>): Promise<T> {
    const first = await this.prisma.membership.findUnique({ where: { userId }, select: { orgId: true } });
    if (!first) throw notInOrg();
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${first.orgId}::uuid FOR UPDATE`;
      const ctx = await this.authz.require(tx, userId);
      return fn(tx, ctx);
    });
  }

  private async memberOf(tx: Db, ctx: OrgContext, memberId: string) {
    // 404 tanto si no existe como si es de otra organización.
    const target = await tx.membership.findFirst({ where: { id: memberId, orgId: ctx.org.id }, include: { user: { select: { name: true, email: true } } } });
    if (!target) throw new NotFoundException('Miembro no encontrado');
    return target;
  }

  async changeRole(userId: string, sudoActive: boolean, memberId: string, role: OrgRole) {
    return this.withOrgLock(userId, async (tx, ctx) => {
      const target = await this.memberOf(tx, ctx, memberId);
      await this.authz.enforce(ctx, 'member:role', sudoActive, { target: this.asTarget(target), newRole: role });
      if (target.role === role) return;
      await tx.membership.update({ where: { id: target.id }, data: { role } });
      await this.audit.record({
        type: 'ORG_MEMBER_ROLE_CHANGED',
        outcome: 'SUCCESS',
        userId,
        orgId: ctx.org.id,
        metadata: { memberUserId: target.userId, from: target.role, to: role },
      });
    });
  }

  /** Lo que la política necesita saber del miembro sobre el que se actúa. */
  private asTarget(target: { id: string; userId: string; orgId: string; role: string; archivedAt: Date | null }) {
    return { id: target.id, userId: target.userId, orgId: target.orgId, role: target.role as OrgRole, archived: target.archivedAt !== null };
  }

  /**
   * Baja reversible (fase 6). La persona pierde el acceso a la empresa y deja de ocupar puesto, pero su
   * fila se queda: su historial de lecciones y simulaciones sigue siendo suyo y los informes de las
   * campañas pasadas no cambian. Su cuenta personal no se toca.
   */
  async archiveMember(userId: string, sudoActive: boolean, memberId: string, reason?: string) {
    const archived = await this.withOrgLock(userId, async (tx, ctx) => {
      const target = await this.memberOf(tx, ctx, memberId);
      await this.authz.enforce(ctx, 'member:archive', sudoActive, { target: this.asTarget(target) });
      if (target.archivedAt) throw new ConflictException('Esa persona ya está de baja');
      await tx.membership.update({ where: { id: target.id }, data: { archivedAt: new Date(), archivedById: userId, archiveReason: reason || null } });
      await this.audit.record({
        type: 'ORG_MEMBER_ARCHIVED',
        outcome: 'SUCCESS',
        userId,
        orgId: ctx.org.id,
        metadata: { memberUserId: target.userId, role: target.role, ...(reason && { reason }) },
      });
      return { name: target.user.name, email: target.user.email, orgName: ctx.org.name };
    });
    this.mail.queue(templates.orgArchived(archived.email, archived.name, archived.orgName));
  }

  /** Volver a dar de alta a quien estaba de baja: recupera su acceso y su rol, y vuelve a ocupar un puesto. */
  async reactivateMember(userId: string, sudoActive: boolean, memberId: string) {
    const back = await this.withOrgLock(userId, async (tx, ctx) => {
      const target = await this.memberOf(tx, ctx, memberId);
      await this.authz.enforce(ctx, 'member:archive', sudoActive, { target: this.asTarget(target) });
      if (!target.archivedAt) throw new ConflictException('Esa persona ya está activa');
      // Vuelve a ocupar un puesto: primero quién eres (arriba), después qué cubre el plan.
      await this.entitlements.assertCan(ctx.org.id, 'member:invite');
      await tx.membership.update({ where: { id: target.id }, data: { archivedAt: null, archivedById: null, archiveReason: null } });
      await this.audit.record({
        type: 'ORG_MEMBER_REACTIVATED',
        outcome: 'SUCCESS',
        userId,
        orgId: ctx.org.id,
        metadata: { memberUserId: target.userId, role: target.role },
      });
      return { name: target.user.name, email: target.user.email, orgName: ctx.org.name };
    });
    this.mail.queue(templates.orgReactivated(back.email, back.name, back.orgName));
  }

  /**
   * Traspasar la administración (fase 6): la otra persona pasa a administrar y quien lo hace se queda con
   * el rol que elija. En un solo movimiento y con la fila de la organización bloqueada, para que no haya
   * un instante sin administrador ni dos traspasos cruzados.
   */
  async transferAdmin(userId: string, sudoActive: boolean, memberId: string, myNewRole: OrgRole) {
    const done = await this.withOrgLock(userId, async (tx, ctx) => {
      const target = await this.memberOf(tx, ctx, memberId);
      await this.authz.enforce(ctx, 'member:transfer', sudoActive, { target: this.asTarget(target), newRole: myNewRole });
      await tx.membership.update({ where: { id: target.id }, data: { role: 'ORG_ADMIN' } });
      await tx.membership.update({ where: { id: ctx.member.id }, data: { role: myNewRole } });
      await this.audit.record({
        type: 'ORG_ADMIN_TRANSFERRED',
        outcome: 'SUCCESS',
        userId,
        orgId: ctx.org.id,
        metadata: { toUserId: target.userId, fromRole: target.role, myNewRole },
      });
      return { name: target.user.name, email: target.user.email, orgName: ctx.org.name };
    });
    this.mail.queue(templates.orgAdminTransferred(done.email, done.name, done.orgName));
  }

  async removeMember(userId: string, sudoActive: boolean, memberId: string) {
    const removed = await this.withOrgLock(userId, async (tx, ctx) => {
      const target = await this.memberOf(tx, ctx, memberId);
      await this.authz.enforce(ctx, 'member:remove', sudoActive, { target: this.asTarget(target) });
      await tx.membership.delete({ where: { id: target.id } });
      await this.audit.record({
        type: 'ORG_MEMBER_REMOVED',
        outcome: 'SUCCESS',
        userId,
        orgId: ctx.org.id,
        metadata: { memberUserId: target.userId, role: target.role },
      });
      return { name: target.user.name, email: target.user.email, orgName: ctx.org.name };
    });
    this.mail.queue(templates.orgRemoved(removed.email, removed.name, removed.orgName));
  }

  async leave(userId: string) {
    await this.withOrgLock(userId, async (tx, ctx) => {
      await this.authz.enforce(ctx, 'myorg:leave', false);
      await tx.membership.delete({ where: { id: ctx.member.id } });
      await this.audit.record({ type: 'ORG_MEMBER_LEFT', outcome: 'SUCCESS', userId, orgId: ctx.org.id, metadata: { role: ctx.member.role } });
    });
  }

  // ───────────── Registro de actividad de la organización ─────────────

  async auditLog(userId: string, before?: Date) {
    const ctx = await this.authz.require(this.prisma, userId);
    await this.authz.enforce(ctx, 'myorg:audit-read', false);
    const events = await this.prisma.auditEvent.findMany({
      where: { orgId: ctx.org.id, type: { in: ORG_AUDIT_TYPES }, ...(before && { createdAt: { lt: before } }) },
      orderBy: { createdAt: 'desc' },
      take: AUDIT_PAGE,
    });
    const ids = [...new Set(events.map((e) => e.userId).filter((id): id is string => !!id))];
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } });
    const byId = new Map(users.map((u) => [u.id, u]));
    // No salen IP ni navegador de las personas: el administrador de una empresa no los necesita.
    return events.map((e) => ({
      id: e.id,
      createdAt: e.createdAt,
      type: e.type,
      outcome: e.outcome,
      actor: byPlatform(e) || !e.userId ? 'Plataforma' : (byId.get(e.userId)?.name ?? 'Cuenta eliminada'),
      metadata: e.metadata,
    }));
  }
}
