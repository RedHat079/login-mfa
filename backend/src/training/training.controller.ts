import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ArrayMaxSize, IsArray } from 'class-validator';
import { CurrentSession } from '../auth/session.guard.js';
import type { ActiveSession } from '../sessions/sessions.service.js';
import { RATE_LIMITS } from '../security/rate-limits.js';
import { TrainingService } from './training.service.js';

export class QuizDto {
  // La forma exacta (cuántas y de qué tipo) la comprueba el servicio contra la lección; aquí solo un tope.
  @IsArray()
  @ArrayMaxSize(50)
  answers: unknown[];
}

/** Biblioteca de capacitación: la puede estudiar cualquier persona con sesión completa, tenga o no organización. */
@Controller('training')
export class TrainingController {
  constructor(private readonly training: TrainingService) {}

  @Get('lessons')
  list(@CurrentSession() s: ActiveSession) {
    return this.training.list(s.userId);
  }

  @Get('lessons/:id')
  lesson(@Param('id') id: string) {
    return this.training.lesson(id);
  }

  @Post('lessons/:id/quiz')
  @Throttle({ default: RATE_LIMITS.quiz })
  @HttpCode(200)
  quiz(@CurrentSession() s: ActiveSession, @Param('id') id: string, @Body() dto: QuizDto) {
    return this.training.submit(s.userId, id, dto.answers);
  }
}
