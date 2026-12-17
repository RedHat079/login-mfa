// Política de permisos, al estilo IAM pero a escala de este proyecto.
//
//   Permiso  = "recurso:acción" (user:disable, audit:read...)
//   Rol      = un CONJUNTO de permisos (no hay permisos sueltos por usuario: se audita más fácil)
//   Denegación explícita = una regla que gana a cualquier permiso concedido
//   Denegado por defecto = lo que ningún rol concede, está prohibido
//
// Este archivo es PURO (sin base de datos ni HTTP): es el único punto de decisión, y por eso se puede
// probar entero, rol por rol y permiso por permiso (policy.spec.ts).

export const ROLES = ['USER', 'SUPPORT', 'SECURITY_ADMIN', 'OWNER'] as const;
export type Role = (typeof ROLES)[number];

/** Jerarquía: nadie puede actuar sobre un usuario de su mismo rango o superior. */
export const RANK: Record<Role, number> = { USER: 0, SUPPORT: 1, SECURITY_ADMIN: 2, OWNER: 3 };

export const PERMISSIONS = ['user:read', 'user:disable', 'user:enable', 'session:revoke', 'audit:read', 'role:assign', 'mfa:reset-read', 'mfa:reset-request', 'mfa:reset-approve', 'org:list', 'org:approve', 'org:suspend', 'billing:manage'] as const;
export type Permission = (typeof PERMISSIONS)[number];

type PermissionRule = {
  /** Exige haber confirmado la identidad hace menos de 5 minutos (contraseña + código): es la condición "MFA presente" de IAM. */
  sudo: boolean;
  /** Actúa SOBRE otro usuario: aplican las denegaciones explícitas de autoprotección y jerarquía. */
  onUser: boolean;
};

const RULES: Record<Permission, PermissionRule> = {
  'user:read': { sudo: false, onUser: false },
  'audit:read': { sudo: false, onUser: false },
  'user:disable': { sudo: true, onUser: true },
  'user:enable': { sudo: true, onUser: true },
  'session:revoke': { sudo: true, onUser: true },
  'role:assign': { sudo: true, onUser: true },
  'mfa:reset-read': { sudo: false, onUser: false },
  'mfa:reset-request': { sudo: true, onUser: true },
  'mfa:reset-approve': { sudo: true, onUser: true },
  // Organizaciones del servicio de capacitación. Actúan sobre una organización, no sobre un usuario.
  'org:list': { sudo: false, onUser: false },
  'org:approve': { sudo: true, onUser: false },
  'org:suspend': { sudo: true, onUser: false },
  // Planes y suscripciones: cambiar lo que una empresa tiene contratado. Dinero de por medio: identidad reciente.
  'billing:manage': { sudo: true, onUser: false },
};

/** Qué concede cada rol. USER no concede nada de administración. */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  USER: [],
  // Soporte ve la lista de empresas y sus planes (para atender a quien escribe), pero no los cambia.
  SUPPORT: ['user:read', 'user:disable', 'user:enable', 'session:revoke', 'org:list'],
  SECURITY_ADMIN: ['user:read', 'user:disable', 'user:enable', 'session:revoke', 'audit:read', 'mfa:reset-read', 'mfa:reset-request', 'mfa:reset-approve', 'org:list', 'org:approve', 'org:suspend', 'billing:manage'],
  OWNER: [...PERMISSIONS],
};

/**
 * Roles que se pueden conceder por la API. OWNER solo se concede desde el servidor (línea de comandos):
 * así comprometer una cuenta de administrador nunca sirve para fabricar propietarios.
 */
export const ASSIGNABLE_ROLES: readonly Role[] = ['USER', 'SUPPORT', 'SECURITY_ADMIN'];

export type Actor = { id: string; role: Role; disabled: boolean };
export type Target = { id: string; role: Role; emailVerified: boolean; mfaEnabled: boolean };

export type DecisionReason =
  | 'allowed'
  | 'actor-disabled' // el que actúa tiene la cuenta desactivada
  | 'no-permission' // su rol no concede este permiso
  | 'sudo-required' // falta confirmar la identidad
  | 'self-target' // denegación explícita: no se aplica sobre uno mismo
  | 'target-not-lower' // denegación explícita: el objetivo tiene el mismo rango o uno superior
  | 'role-not-assignable' // el rol pedido no se puede conceder por la API
  | 'same-person' // separación de funciones: quien pidió un restablecimiento de MFA no puede aprobarlo
  | 'target-not-eligible'; // un rol de administración exige cuenta verificada y con MFA; restablecer MFA exige que lo tenga

export type Decision = { allowed: boolean; reason: DecisionReason };

export type DecisionInput = {
  actor: Actor;
  permission: Permission;
  sudoActive: boolean;
  /** Si la acción es sobre un usuario concreto. Sin él solo se evalúa la parte "de ruta". */
  target?: Target;
  /** Para role:assign: el rol que se quiere conceder. */
  newRole?: Role;
  /** Para mfa:reset-approve y org:approve: quién lo pidió (no puede aprobarlo él mismo). */
  requestedById?: string;
};

const deny = (reason: DecisionReason): Decision => ({ allowed: false, reason });

export function decide({ actor, permission, sudoActive, target, newRole, requestedById }: DecisionInput): Decision {
  if (actor.disabled) return deny('actor-disabled');

  // 1. ¿Algún rol concede esto? Si no, está denegado por defecto.
  if (!ROLE_PERMISSIONS[actor.role].includes(permission)) return deny('no-permission');

  const rule = RULES[permission];

  // 2. Condición: identidad confirmada recientemente.
  if (rule.sudo && !sudoActive) return deny('sudo-required');

  // Separación de funciones también para las organizaciones: quien la solicitó no la aprueba.
  if (permission === 'org:approve' && requestedById === actor.id) return deny('same-person');

  if (rule.onUser && target) {
    // 3. Denegaciones explícitas: ganan a cualquier permiso concedido.
    if (target.id === actor.id) return deny('self-target');
    if (RANK[target.role] >= RANK[actor.role]) return deny('target-not-lower');

    // Separación de funciones: dos personas distintas. Una sola cuenta de administrador comprometida no basta.
    if (permission === 'mfa:reset-approve' && requestedById === actor.id) return deny('same-person');
    // Restablecer el MFA solo tiene sentido si la cuenta lo tiene.
    if ((permission === 'mfa:reset-request' || permission === 'mfa:reset-approve') && !target.mfaEnabled) {
      return deny('target-not-eligible');
    }

    if (permission === 'role:assign') {
      if (!newRole || !ASSIGNABLE_ROLES.includes(newRole) || RANK[newRole] >= RANK[actor.role]) {
        return deny('role-not-assignable');
      }
      // Quien recibe un rol de administración debe tener la cuenta verificada y el MFA activo.
      if (newRole !== 'USER' && !(target.emailVerified && target.mfaEnabled)) return deny('target-not-eligible');
    }
  }

  return { allowed: true, reason: 'allowed' };
}

/** ¿Concede este rol este permiso? (la parte "estática" de la política, para mostrarla o probarla). */
export const roleGrants = (role: Role, permission: Permission): boolean => ROLE_PERMISSIONS[role].includes(permission);
export const requiresSudo = (permission: Permission): boolean => RULES[permission].sudo;
