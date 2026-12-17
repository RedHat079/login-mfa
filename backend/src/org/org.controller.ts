import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsISO8601, IsOptional } from 'class-validator';
import { isSudoActive } from '../authz/authz.service.js';
import { CurrentSession } from '../auth/session.guard.js';
import type { ActiveSession } from '../sessions/sessions.service.js';
import { RATE_LIMITS } from '../security/rate-limits.js';
import { AcceptNoticeDto, AddDomainDto, ArchiveMemberDto, ChangeRoleDto, CreateOrgDto, InviteDto, TransferAdminDto, UpdateOrgDto } from './org.dto.js';
import { OrgService } from './org.service.js';

class AuditQuery {
  @IsOptional()
  @IsISO8601()
  before?: string;
}

/**
 * "Mi organización". Todas las rutas exigen sesión completa (guard global) y NINGUNA lleva el identificador
 * de la organización: se deduce de quién eres. Las que modifican algo exigen además confirmar la identidad
 * (modo sudo); la política concreta está en org-policy.ts.
 */
@Controller('org')
export class OrgController {
  constructor(private readonly org: OrgService) {}

  @Get()
  overview(@CurrentSession() s: ActiveSession) {
    return this.org.overview(s.userId);
  }

  @Post()
  @Throttle({ default: RATE_LIMITS.org })
  @HttpCode(204)
  async create(@CurrentSession() s: ActiveSession, @Body() dto: CreateOrgDto) {
    await this.org.create(s.userId, dto.name);
  }

  @Post('settings')
  @HttpCode(200)
  settings(@CurrentSession() s: ActiveSession, @Body() dto: UpdateOrgDto) {
    return this.org.updateSettings(s.userId, isSudoActive(s), dto);
  }

  @Post('cancel')
  @HttpCode(204)
  async cancel(@CurrentSession() s: ActiveSession) {
    await this.org.cancel(s.userId);
  }

  @Post('notice/accept')
  @HttpCode(204)
  async acceptNotice(@CurrentSession() s: ActiveSession) {
    await this.org.acceptNotice(s.userId);
  }

  @Post('leave')
  @HttpCode(204)
  async leave(@CurrentSession() s: ActiveSession) {
    await this.org.leave(s.userId);
  }

  // Dominios

  @Get('domains')
  domains(@CurrentSession() s: ActiveSession) {
    return this.org.listDomains(s.userId);
  }

  @Post('domains')
  @Throttle({ default: RATE_LIMITS.org })
  @HttpCode(200)
  addDomain(@CurrentSession() s: ActiveSession, @Body() dto: AddDomainDto) {
    return this.org.addDomain(s.userId, isSudoActive(s), dto.domain);
  }

  @Post('domains/:id/verify')
  @Throttle({ default: RATE_LIMITS.dns })
  @HttpCode(200)
  verifyDomain(@CurrentSession() s: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.org.verifyDomain(s.userId, isSudoActive(s), id);
  }

  @Delete('domains/:id')
  @HttpCode(204)
  async removeDomain(@CurrentSession() s: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.org.removeDomain(s.userId, isSudoActive(s), id);
  }

  // Miembros e invitaciones

  @Get('members')
  members(@CurrentSession() s: ActiveSession) {
    return this.org.listMembers(s.userId);
  }

  @Post('members/invite')
  @HttpCode(200)
  invite(@CurrentSession() s: ActiveSession, @Body() dto: InviteDto) {
    return this.org.invite(s.userId, isSudoActive(s), dto.email, dto.role);
  }

  @Post('members/:id/role')
  @HttpCode(204)
  async changeRole(@CurrentSession() s: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: ChangeRoleDto) {
    await this.org.changeRole(s.userId, isSudoActive(s), id, dto.role);
  }

  /** Baja reversible: pierde el acceso y libera su puesto, pero su historial se conserva (fase 6). */
  @Post('members/:id/archive')
  @HttpCode(204)
  async archiveMember(@CurrentSession() s: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: ArchiveMemberDto) {
    await this.org.archiveMember(s.userId, isSudoActive(s), id, dto.reason);
  }

  @Post('members/:id/reactivate')
  @HttpCode(204)
  async reactivateMember(@CurrentSession() s: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.org.reactivateMember(s.userId, isSudoActive(s), id);
  }

  /** Traspasar la administración a otra persona y quedarse con otro rol. */
  @Post('members/:id/transfer-admin')
  @HttpCode(204)
  async transferAdmin(@CurrentSession() s: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: TransferAdminDto) {
    await this.org.transferAdmin(s.userId, isSudoActive(s), id, dto.myNewRole);
  }

  @Delete('members/:id')
  @HttpCode(204)
  async removeMember(@CurrentSession() s: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.org.removeMember(s.userId, isSudoActive(s), id);
  }

  @Delete('invitations/:id')
  @HttpCode(204)
  async revokeInvitation(@CurrentSession() s: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.org.revokeInvitation(s.userId, isSudoActive(s), id);
  }

  /** Lo hace la persona invitada, no un administrador. */
  @Post('my-invitations/:id/accept')
  @HttpCode(204)
  async accept(@CurrentSession() s: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string, @Body() _dto: AcceptNoticeDto) {
    await this.org.acceptInvitation(s.userId, id);
  }

  @Post('my-invitations/:id/decline')
  @HttpCode(204)
  async decline(@CurrentSession() s: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.org.declineInvitation(s.userId, id);
  }

  @Get('audit')
  audit(@CurrentSession() s: ActiveSession, @Query() q: AuditQuery) {
    return this.org.auditLog(s.userId, q.before ? new Date(q.before) : undefined);
  }
}
