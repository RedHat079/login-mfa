import { Controller, Get, Param } from '@nestjs/common';
import { CurrentSession } from '../auth/session.guard.js';
import type { ActiveSession } from '../sessions/sessions.service.js';
import { SimulationTemplatesService } from './simulation-templates.service.js';

/** Simulaciones de "mi organización". Ninguna ruta lleva el identificador de la organización: se deduce de quién eres. */
@Controller('org/simulations')
export class SimulationController {
  constructor(private readonly templates: SimulationTemplatesService) {}

  @Get('templates')
  list(@CurrentSession() s: ActiveSession) {
    return this.templates.list(s.userId);
  }

  @Get('templates/:id')
  preview(@CurrentSession() s: ActiveSession, @Param('id') id: string) {
    return this.templates.preview(s.userId, id);
  }
}
