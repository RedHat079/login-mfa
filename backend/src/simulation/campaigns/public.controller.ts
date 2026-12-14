import { Controller, Headers, HttpCode, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../auth/session.guard.js';
import { RATE_LIMITS } from '../../security/rate-limits.js';
import { PublicSimulationService } from './public.service.js';

/** Enlaces de los correos de simulación. Sin sesión: la llave es el enlace secreto de cada correo. */
@Controller('sim')
@Public()
@Throttle({ default: RATE_LIMITS.sim })
export class PublicSimulationController {
  constructor(private readonly svc: PublicSimulationService) {}

  // POST y no GET: los filtros de correo y los previsualizadores solo hacen GET; el POST lo envía la página al cargarse
  // en un navegador que ejecuta su código, así que un clic "de verdad" se distingue de un escaneo automático.
  @Post('click/:token')
  @HttpCode(200)
  click(@Param('token') token: string, @Headers('user-agent') userAgent?: string) {
    return this.svc.visit('click', token, userAgent);
  }

  @Post('report/:token')
  @HttpCode(200)
  report(@Param('token') token: string, @Headers('user-agent') userAgent?: string) {
    return this.svc.visit('report', token, userAgent);
  }
}
