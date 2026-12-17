import { Controller, Get } from '@nestjs/common';
import { AdminArea, RequirePermission } from '../authz/authz.decorators.js';
import { Portal } from '../auth/session.guard.js';
import { SubscriptionsService } from './subscriptions.service.js';

/**
 * El catálogo de planes, para el panel de la plataforma. Solo lectura: los precios y los límites se cambian
 * en la base de datos (con una migración o con SQL), nunca desde la aplicación.
 */
@Controller('admin/plans')
@AdminArea()
@Portal('STAFF')
export class PlansController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Get()
  @RequirePermission('org:list')
  list() {
    return this.subscriptions.plans();
  }
}
