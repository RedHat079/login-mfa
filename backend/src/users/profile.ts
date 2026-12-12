import type { Role } from '../authz/policy.js';
import { ORG_ROLE_PERMISSIONS, type OrgRole } from '../org/org-policy.js';

/**
 * Los cuatro perfiles de la aplicación. Se DEDUCEN de datos reales; nadie los elige:
 *  - STAFF:        tiene un rol de la plataforma (SUPPORT, SECURITY_ADMIN u OWNER), concedido por el servidor u otro OWNER.
 *  - ORG_MANAGER:  gestiona una organización (administrador, gestor de campañas o lector de reportes).
 *  - EMPLOYEE:     pertenece a una organización como empleado (llegó por invitación).
 *  - PERSONAL:     cuenta normal sin organización.
 * Lo que la persona dijo al registrarse (signupIntent) solo cambia la bienvenida, nunca el perfil.
 */
export const PROFILE_KINDS = ['STAFF', 'ORG_MANAGER', 'EMPLOYEE', 'PERSONAL'] as const;
export type ProfileKind = (typeof PROFILE_KINDS)[number];

export function profileKind(role: Role, orgRole: OrgRole | null): ProfileKind {
  if (role !== 'USER') return 'STAFF';
  if (!orgRole) return 'PERSONAL';
  return orgRole === 'EMPLOYEE' ? 'EMPLOYEE' : 'ORG_MANAGER';
}

/** Permisos de la organización de este rol: la pantalla los usa para enseñar u ocultar opciones (el servidor decide). */
export const orgPermissionsOf = (orgRole: OrgRole): readonly string[] => ORG_ROLE_PERMISSIONS[orgRole];
