import { ExecutionContext, SetMetadata, createParamDecorator } from '@nestjs/common';
import type { Request } from 'express';
import type { Actor, Permission } from './policy.js';

export const PERMISSION_KEY = 'requiredPermission';
export const ADMIN_AREA_KEY = 'adminArea';

/** La ruta exige este permiso (además de una sesión completa). */
export const RequirePermission = (permission: Permission) => SetMetadata(PERMISSION_KEY, permission);

/**
 * Marca un controlador entero como "área de administración": toda ruta suya DEBE declarar su permiso
 * con @RequirePermission. Si alguien añade una ruta y olvida declararlo, queda cerrada, no abierta.
 */
export const AdminArea = () => SetMetadata(ADMIN_AREA_KEY, true);

export type RequestWithActor = Request & { actor?: Actor };

/** Inyecta quién actúa (rol leído de la BD en esta petición, no de la sesión). */
export const CurrentActor = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Actor => {
    const actor = context.switchToHttp().getRequest<RequestWithActor>().actor;
    if (!actor) throw new Error('CurrentActor usado en una ruta sin @RequirePermission');
    return actor;
  },
);
