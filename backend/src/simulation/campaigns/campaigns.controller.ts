import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsInt, IsISO8601, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import { isSudoActive } from '../../authz/authz.service.js';
import { CurrentSession } from '../../auth/session.guard.js';
import type { ActiveSession } from '../../sessions/sessions.service.js';
import { CampaignsService } from './campaigns.service.js';
import { MAX_WINDOW_HOURS, MIN_WINDOW_HOURS } from './rules.js';

export class CreateCampaignDto {
  @IsString()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @Length(3, 80)
  // Sin caracteres de control ni de dirección de texto (el nombre se enseña en pantallas y registros).
  // eslint-disable-next-line no-control-regex
  @Matches(/^[^\u0000-\u001f\u007f‪-‮⁦-⁩<>]+$/)
  name: string;

  @IsString()
  @Matches(/^[a-z0-9-]{1,64}$/)
  templateId: string;

  @IsOptional()
  @IsISO8601()
  startAt?: string;

  @IsInt()
  @Min(MIN_WINDOW_HOURS)
  @Max(MAX_WINDOW_HOURS)
  windowHours: number;
}

/** Campañas de "mi organización". Ninguna ruta lleva el identificador de la organización: se deduce de quién eres. */
@Controller('org/simulations/campaigns')
export class CampaignsController {
  constructor(private readonly svc: CampaignsService) {}

  @Get()
  list(@CurrentSession() s: ActiveSession) {
    return this.svc.list(s.userId);
  }

  @Post()
  create(@CurrentSession() s: ActiveSession, @Body() dto: CreateCampaignDto) {
    return this.svc.create(s.userId, isSudoActive(s), dto);
  }

  // Ruta fija ANTES de las que llevan :id.
  @Post('emergency-stop')
  @HttpCode(200)
  emergencyStop(@CurrentSession() s: ActiveSession) {
    return this.svc.emergencyStop(s.userId);
  }

  @Get(':id/results')
  results(@CurrentSession() s: ActiveSession, @Param('id') id: string) {
    return this.svc.results(s.userId, id);
  }

  @Post(':id/approve')
  @HttpCode(204)
  async approve(@CurrentSession() s: ActiveSession, @Param('id') id: string) {
    await this.svc.approve(s.userId, isSudoActive(s), id);
  }

  @Post(':id/cancel')
  @HttpCode(204)
  async cancel(@CurrentSession() s: ActiveSession, @Param('id') id: string) {
    await this.svc.cancel(s.userId, id);
  }

  @Post(':id/pause')
  @HttpCode(204)
  async pause(@CurrentSession() s: ActiveSession, @Param('id') id: string) {
    await this.svc.pause(s.userId, id);
  }

  @Post(':id/resume')
  @HttpCode(204)
  async resume(@CurrentSession() s: ActiveSession, @Param('id') id: string) {
    await this.svc.resume(s.userId, isSudoActive(s), id);
  }
}
