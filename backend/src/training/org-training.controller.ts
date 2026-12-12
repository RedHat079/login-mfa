import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { IsISO8601, IsOptional, IsString, Matches } from 'class-validator';
import { isSudoActive } from '../authz/authz.service.js';
import { CurrentSession } from '../auth/session.guard.js';
import type { ActiveSession } from '../sessions/sessions.service.js';
import { OrgTrainingService } from './org-training.service.js';

export class AssignDto {
  @IsString()
  @Matches(/^[a-z0-9-]{1,64}$/)
  lessonId: string;

  @IsOptional()
  @IsISO8601()
  dueAt?: string;
}

/** Capacitación de "mi organización". Ninguna ruta lleva el identificador de la organización: se deduce de quién eres. */
@Controller('org/training')
export class OrgTrainingController {
  constructor(private readonly svc: OrgTrainingService) {}

  @Get('assignments')
  assignments(@CurrentSession() s: ActiveSession) {
    return this.svc.assignments(s.userId);
  }

  @Post('assign')
  @HttpCode(204)
  async assign(@CurrentSession() s: ActiveSession, @Body() dto: AssignDto) {
    await this.svc.assign(s.userId, isSudoActive(s), dto.lessonId, dto.dueAt);
  }

  @Delete('assign/:lessonId')
  @HttpCode(204)
  async unassign(@CurrentSession() s: ActiveSession, @Param('lessonId') lessonId: string) {
    await this.svc.unassign(s.userId, isSudoActive(s), lessonId);
  }

  @Get('report')
  report(@CurrentSession() s: ActiveSession) {
    return this.svc.report(s.userId);
  }
}
