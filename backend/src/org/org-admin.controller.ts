import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { IsIn, IsOptional } from 'class-validator';
import { AdminArea, CurrentActor, RequirePermission } from '../authz/authz.decorators.js';
import { isSudoActive } from '../authz/authz.service.js';
import type { Actor } from '../authz/policy.js';
import { CurrentSession, Portal } from '../auth/session.guard.js';
import type { ActiveSession } from '../sessions/sessions.service.js';
import { UpdateSubscriptionDto } from '../billing/billing.dto.js';
import { SubscriptionsService } from '../billing/subscriptions.service.js';
import { ReasonDto } from './org.dto.js';
import { OrgPlatformService } from './org-platform.service.js';

class ListOrgsQuery {
  @IsOptional()
  @IsIn(['PENDING', 'ACTIVE', 'SUSPENDED'])
  status?: 'PENDING' | 'ACTIVE' | 'SUSPENDED';
}

/**
 * Organizaciones vistas por la PLATAFORMA. Cada ruta declara su permiso (si no, el guard la cierra).
 * Aquí no hay ninguna ruta que devuelva empleados ni resultados: la plataforma decide quién puede
 * usar el servicio, no ve lo que cada empresa hace dentro.
 */
@Controller('admin/orgs')
@AdminArea()
@Portal('STAFF')
export class OrgAdminController {
  constructor(
    private readonly orgs: OrgPlatformService,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  @Get()
  @RequirePermission('org:list')
  list(@Query() q: ListOrgsQuery) {
    return this.orgs.list(q.status);
  }

  @Post(':id/approve')
  @HttpCode(204)
  @RequirePermission('org:approve')
  async approve(@CurrentActor() actor: Actor, @CurrentSession() s: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.orgs.approve(actor, isSudoActive(s), id);
  }

  @Post(':id/reject')
  @HttpCode(204)
  @RequirePermission('org:approve')
  async reject(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: ReasonDto) {
    await this.orgs.reject(actor, id, dto.reason);
  }

  @Post(':id/suspend')
  @HttpCode(204)
  @RequirePermission('org:suspend')
  async suspend(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: ReasonDto) {
    await this.orgs.suspend(actor, id, dto.reason);
  }

  @Post(':id/reactivate')
  @HttpCode(204)
  @RequirePermission('org:suspend')
  async reactivate(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.orgs.reactivate(actor, id);
  }

  // ───────────── Plan y suscripción ─────────────
  // Cambiar exige `billing:manage` (Propietario y Administrador de seguridad) y confirmar la identidad.
  // Ver el historial basta con `org:list`, que también tiene Soporte: atiende sin poder cambiar nada.

  @Post(':id/subscription')
  @RequirePermission('billing:manage')
  changeSubscription(
    @CurrentActor() actor: Actor,
    @CurrentSession() s: ActiveSession,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateSubscriptionDto,
  ) {
    return this.subscriptions.change(actor, isSudoActive(s), id, dto);
  }

  @Get(':id/subscription/history')
  @RequirePermission('org:list')
  history(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.subscriptions.history(id);
  }
}
