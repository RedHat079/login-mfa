import { Body, Controller, ConflictException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { AdminArea, CurrentActor, RequirePermission } from '../authz/authz.decorators.js';
import { AuthzService, isSudoActive } from '../authz/authz.service.js';
import type { Actor, Target } from '../authz/policy.js';
import { CurrentSession, Portal } from '../auth/session.guard.js';
import { SecurityNotifier } from '../mail/security-notifier.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SessionsService, type ActiveSession } from '../sessions/sessions.service.js';
import { AssignRoleDto, AuditQuery, DisableUserDto, ListUsersQuery, MfaResetRequestDto } from './admin.dto.js';
import { MfaResetService } from './mfa-reset.service.js';

const DEFAULT_PAGE = 50;

// SOLO estos campos salen hacia un administrador. Nunca hashes, secretos, tokens ni códigos.
const USER_VIEW = {
  id: true,
  email: true,
  name: true,
  role: true,
  emailVerifiedAt: true,
  mfaEnabled: true,
  disabledAt: true,
  createdAt: true,
} as const;

type UserRow = {
  id: string;
  email: string;
  name: string;
  role: string;
  emailVerifiedAt: Date | null;
  mfaEnabled: boolean;
  disabledAt: Date | null;
  createdAt: Date;
};

const toView = (u: UserRow) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  emailVerified: !!u.emailVerifiedAt,
  mfaEnabled: u.mfaEnabled,
  disabled: !!u.disabledAt,
  createdAt: u.createdAt,
});

/**
 * Administración de cuentas. Cada ruta declara su permiso (si no, el guard la cierra: @AdminArea).
 * Las que actúan sobre un usuario vuelven a consultar la política CON ese usuario (autoprotección,
 * jerarquía) y las que modifican algo exigen haber confirmado la identidad hace menos de 5 minutos.
 */
@Controller('admin')
@AdminArea()
@Portal('STAFF')
export class AdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
    private readonly notifier: SecurityNotifier,
    private readonly mfaReset: MfaResetService,
  ) {}

  @Get('users')
  @RequirePermission('user:read')
  async listUsers(@CurrentActor() actor: Actor, @Query() q: ListUsersQuery) {
    const limit = q.limit ?? DEFAULT_PAGE;
    const rows = await this.prisma.user.findMany({
      where: q.query
        ? { OR: [{ email: { contains: q.query.toLowerCase() } }, { name: { contains: q.query, mode: 'insensitive' } }] }
        : undefined,
      select: USER_VIEW,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(q.cursor && { cursor: { id: q.cursor }, skip: 1 }),
    });
    const page = rows.slice(0, limit);
    // El término de búsqueda no se guarda (puede ser un correo ajeno): solo que hubo una búsqueda.
    await this.audit.record({ type: 'ADMIN_READ', outcome: 'SUCCESS', userId: actor.id, metadata: { permission: 'user:read', searched: !!q.query } });
    return { users: page.map(toView), nextCursor: rows.length > limit ? page[page.length - 1].id : null };
  }

  @Get('users/:id')
  @RequirePermission('user:read')
  async getUser(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string) {
    const user = await this.prisma.user.findUnique({ where: { id }, select: { ...USER_VIEW, mfaFailedCount: true, mfaLastFailureAt: true } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    const activeSessions = await this.prisma.session.count({ where: { userId: id, expiresAt: { gt: new Date() } } });
    await this.audit.record({ type: 'ADMIN_READ', outcome: 'SUCCESS', userId: actor.id, metadata: { permission: 'user:read', targetUserId: id } });
    return { ...toView(user), activeSessions };
  }

  @Post('users/:id/disable')
  @HttpCode(200)
  @RequirePermission('user:disable')
  async disable(
    @CurrentActor() actor: Actor,
    @CurrentSession() session: ActiveSession,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: DisableUserDto,
  ) {
    const target = await this.target(id);
    await this.authz.enforceOnUser(actor, 'user:disable', isSudoActive(session), target);

    await this.prisma.user.updateMany({ where: { id, disabledAt: null }, data: { disabledAt: new Date() } });
    // Una cuenta desactivada no puede conservar sesiones: se cierran todas ahora mismo.
    const closedSessions = await this.sessions.revokeAll(id);
    await this.audit.record({
      type: 'USER_DISABLED',
      outcome: 'SUCCESS',
      userId: actor.id,
      metadata: { targetUserId: id, closedSessions, ...(dto.reason && { reason: dto.reason }) },
    });
    return { disabled: true, closedSessions };
  }

  @Post('users/:id/enable')
  @HttpCode(200)
  @RequirePermission('user:enable')
  async enable(@CurrentActor() actor: Actor, @CurrentSession() session: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string) {
    const target = await this.target(id);
    await this.authz.enforceOnUser(actor, 'user:enable', isSudoActive(session), target);

    await this.prisma.user.updateMany({ where: { id, disabledAt: { not: null } }, data: { disabledAt: null } });
    await this.audit.record({ type: 'USER_ENABLED', outcome: 'SUCCESS', userId: actor.id, metadata: { targetUserId: id } });
    return { disabled: false };
  }

  @Post('users/:id/revoke-sessions')
  @HttpCode(200)
  @RequirePermission('session:revoke')
  async revokeSessions(@CurrentActor() actor: Actor, @CurrentSession() session: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string) {
    const target = await this.target(id);
    await this.authz.enforceOnUser(actor, 'session:revoke', isSudoActive(session), target);

    const closedSessions = await this.sessions.revokeAll(id);
    await this.audit.record({ type: 'SESSIONS_REVOKED_BY_ADMIN', outcome: 'SUCCESS', userId: actor.id, metadata: { targetUserId: id, closedSessions } });
    return { closedSessions };
  }

  @Post('users/:id/role')
  @HttpCode(200)
  @RequirePermission('role:assign')
  async assignRole(
    @CurrentActor() actor: Actor,
    @CurrentSession() session: ActiveSession,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AssignRoleDto,
  ) {
    const target = await this.target(id);
    await this.authz.enforceOnUser(actor, 'role:assign', isSudoActive(session), target, dto.role);
    // Separación de funciones: un miembro de una organización no puede ser a la vez del equipo de la plataforma.
    if (dto.role !== 'USER' && (await this.prisma.membership.count({ where: { userId: id } })) > 0) {
      throw new ConflictException('Esta persona pertenece a una organización: debe salir de ella antes de recibir un rol de la plataforma');
    }

    // Condición en el UPDATE: si el rol cambió mientras tanto, no se pisa a ciegas.
    const { count } = await this.prisma.user.updateMany({ where: { id, role: target.role }, data: { role: dto.role } });
    if (count !== 1) throw new NotFoundException('El usuario cambió mientras tanto, vuelve a intentarlo');
    // Sus sesiones eran de la otra entrada: ya no valen; se borran para que no queden colgadas.
    if (dto.role !== target.role) await this.sessions.revokeAll(id);
    await this.audit.record({ type: 'ROLE_CHANGED', outcome: 'SUCCESS', userId: actor.id, metadata: { targetUserId: id, from: target.role, to: dto.role } });
    await this.notifier.notify(id, `Un administrador cambió el rol de tu cuenta a ${dto.role}`);
    return { role: dto.role };
  }

  // --- Restablecer MFA con doble aprobación: lo pide un administrador y lo aprueba OTRO ---

  @Post('users/:id/mfa-reset')
  @HttpCode(200)
  @RequirePermission('mfa:reset-request')
  requestMfaReset(
    @CurrentActor() actor: Actor,
    @CurrentSession() session: ActiveSession,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: MfaResetRequestDto,
  ) {
    return this.mfaReset.request(actor, isSudoActive(session), id, dto.note.trim());
  }

  @Get('mfa-resets')
  @RequirePermission('mfa:reset-read')
  listMfaResets(@CurrentActor() actor: Actor) {
    return this.mfaReset.listPending(actor.id);
  }

  @Post('mfa-resets/:id/approve')
  @HttpCode(200)
  @RequirePermission('mfa:reset-approve')
  approveMfaReset(@CurrentActor() actor: Actor, @CurrentSession() session: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.mfaReset.approve(actor, isSudoActive(session), id);
  }

  @Post('mfa-resets/:id/reject')
  @HttpCode(200)
  @RequirePermission('mfa:reset-approve')
  rejectMfaReset(@CurrentActor() actor: Actor, @CurrentSession() session: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.mfaReset.reject(actor, isSudoActive(session), id);
  }

  @Get('audit')
  @RequirePermission('audit:read')
  async readAudit(@CurrentActor() actor: Actor, @Query() q: AuditQuery) {
    const limit = q.limit ?? DEFAULT_PAGE;
    const rows = await this.prisma.auditEvent.findMany({
      where: { ...(q.userId && { userId: q.userId }), ...(q.type && { type: q.type }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(q.cursor && { cursor: { id: q.cursor }, skip: 1 }),
    });
    const page = rows.slice(0, limit);
    await this.audit.record({
      type: 'ADMIN_READ',
      outcome: 'SUCCESS',
      userId: actor.id,
      metadata: { permission: 'audit:read', ...(q.userId && { targetUserId: q.userId }), ...(q.type && { filterType: q.type }) },
    });
    return { events: page, nextCursor: rows.length > limit ? page[page.length - 1].id : null };
  }

  private async target(id: string): Promise<Target> {
    const target = await this.authz.loadTarget(id);
    if (!target) throw new NotFoundException('Usuario no encontrado');
    return target;
  }
}
