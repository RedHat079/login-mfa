// Política de permisos DENTRO de una organización. Igual que authz/policy.ts es PURA (sin base de datos
// ni HTTP): un único punto de decisión que se prueba entero, rol por rol y permiso por permiso.
// Diseño y matriz de permisos: docs/formacion-phishing.md

export const ORG_ROLES = ['ORG_ADMIN', 'CAMPAIGN_MANAGER', 'REPORT_VIEWER', 'EMPLOYEE'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const ORG_STATUSES = ['PENDING', 'ACTIVE', 'SUSPENDED'] as const;
export type OrgStatus = (typeof ORG_STATUSES)[number];

export const ORG_PERMISSIONS = [
  'myorg:read',
  'myorg:leave',
  'myorg:cancel',
  'myorg:update',
  'myorg:audit-read',
  'myorg:billing-read',
  'domain:read',
  'domain:manage',
  'member:read',
  'member:invite',
  'member:remove',
  'member:role',
  'training:assign',
  'training:report',
  'template:read',
  'campaign:read',
  'campaign:manage',
  'campaign:approve',
  'campaign:stop',
] as const;
export type OrgPermission = (typeof ORG_PERMISSIONS)[number];

/** En qué estados de la organización se permite la acción. */
type Availability = 'always' | 'not-suspended' | 'active' | 'pending';

const RULES: Record<OrgPermission, { sudo: boolean; when: Availability }> = {
  'myorg:read': { sudo: false, when: 'always' },
  'myorg:leave': { sudo: false, when: 'always' },
  'myorg:cancel': { sudo: false, when: 'pending' },
  'myorg:audit-read': { sudo: false, when: 'always' },
  // Ver el plan contratado (solo lectura): también con la organización pendiente o suspendida, para que
  // su administrador entienda qué tiene y qué le falta.
  'myorg:billing-read': { sudo: false, when: 'always' },
  'domain:read': { sudo: false, when: 'always' },
  'member:read': { sudo: false, when: 'always' },
  // Pendiente: la empresa puede preparar su nombre y sus dominios mientras espera la aprobación.
  'myorg:update': { sudo: true, when: 'not-suspended' },
  'domain:manage': { sudo: true, when: 'not-suspended' },
  // Invitar y gestionar miembros solo con la organización aprobada y activa.
  'member:invite': { sudo: true, when: 'active' },
  'member:remove': { sudo: true, when: 'active' },
  'member:role': { sudo: true, when: 'active' },
  // Asignar lecciones solo con la organización activa; ver el progreso se puede siempre (también suspendida).
  'training:assign': { sudo: true, when: 'active' },
  'training:report': { sudo: false, when: 'always' },
  // Ver las plantillas de simulación (solo lectura): con la organización aprobada y activa.
  'template:read': { sudo: false, when: 'active' },
  // Campañas de simulación. Preparar y reanudar exigen identidad reciente y organización activa; aprobar solo un administrador.
  // Parar (pausar, cancelar, freno de emergencia) NUNCA exige confirmar identidad ni organización activa: frenar tiene que ser fácil.
  'campaign:read': { sudo: false, when: 'always' },
  'campaign:manage': { sudo: true, when: 'active' },
  'campaign:approve': { sudo: true, when: 'active' },
  'campaign:stop': { sudo: false, when: 'always' },
};

export const ORG_ROLE_PERMISSIONS: Record<OrgRole, readonly OrgPermission[]> = {
  EMPLOYEE: ['myorg:read', 'myorg:leave'],
  REPORT_VIEWER: ['myorg:read', 'myorg:leave', 'training:report', 'campaign:read'],
  CAMPAIGN_MANAGER: ['myorg:read', 'myorg:leave', 'member:read', 'training:assign', 'training:report', 'template:read', 'campaign:read', 'campaign:manage', 'campaign:stop'],
  ORG_ADMIN: [...ORG_PERMISSIONS],
};

export type OrgMember = { id: string; userId: string; orgId: string; role: OrgRole };

export type OrgDecisionReason =
  | 'allowed'
  | 'not-member'
  | 'no-permission'
  | 'org-not-active' // la acción no se permite en el estado actual de la organización
  | 'sudo-required'
  | 'cross-org' // el objetivo es de otra organización (defensa en profundidad: las rutas ya lo evitan)
  | 'self-target' // no se actúa sobre uno mismo (para salir existe "salir de la organización")
  | 'last-admin' // la organización no puede quedarse sin administrador
  | 'role-not-assignable'
  | 'domain-not-verified'; // solo se invita a correos de un dominio verificado de la organización

export type OrgDecision = { allowed: boolean; reason: OrgDecisionReason };

export type OrgDecisionInput = {
  /** Quien actúa en esta organización, o null si no pertenece a ninguna. */
  actor: OrgMember | null;
  org: { id: string; status: OrgStatus };
  permission: OrgPermission;
  sudoActive: boolean;
  /** Para member:remove y member:role. */
  target?: OrgMember;
  /** Para member:role y member:invite: el rol que se quiere dar. */
  newRole?: string;
  /** Cuántos ORG_ADMIN tiene la organización AHORA. */
  adminCount?: number;
  /** Para member:invite: ¿el correo de la invitación es de un dominio verificado de la organización? */
  emailDomainVerified?: boolean;
};

const deny = (reason: OrgDecisionReason): OrgDecision => ({ allowed: false, reason });

const availableIn = (when: Availability, status: OrgStatus): boolean =>
  when === 'always' || (when === 'not-suspended' && status !== 'SUSPENDED') || (when === 'active' && status === 'ACTIVE') || (when === 'pending' && status === 'PENDING');

export function decideOrg({ actor, org, permission, sudoActive, target, newRole, adminCount = 0, emailDomainVerified }: OrgDecisionInput): OrgDecision {
  if (!actor) return deny('not-member');
  // Aislamiento: quien actúa debe pertenecer a ESTA organización.
  if (actor.orgId !== org.id) return deny('cross-org');

  if (!ORG_ROLE_PERMISSIONS[actor.role].includes(permission)) return deny('no-permission');

  const rule = RULES[permission];
  if (!availableIn(rule.when, org.status)) return deny('org-not-active');
  if (rule.sudo && !sudoActive) return deny('sudo-required');

  if (permission === 'myorg:leave' && actor.role === 'ORG_ADMIN' && adminCount <= 1) return deny('last-admin');
  // Cancelar una solicitud solo lo hace quien está solo en ella: si hay más gente, no es "cancelar" sino desmontar.
  // (la comprobación de "solo" la hace el servicio; aquí queda la regla de rol y de estado)

  if (permission === 'member:invite') {
    if (!newRole || !(ORG_ROLES as readonly string[]).includes(newRole)) return deny('role-not-assignable');
    if (!emailDomainVerified) return deny('domain-not-verified');
  }

  if (permission === 'member:remove' || permission === 'member:role') {
    if (!target) return deny('no-permission');
    if (target.orgId !== org.id) return deny('cross-org');
    if (target.userId === actor.userId) return deny('self-target');

    if (permission === 'member:role') {
      if (!newRole || !(ORG_ROLES as readonly string[]).includes(newRole)) return deny('role-not-assignable');
    }
    const losesAdmin = permission === 'member:remove' ? target.role === 'ORG_ADMIN' : target.role === 'ORG_ADMIN' && newRole !== 'ORG_ADMIN';
    if (losesAdmin && adminCount <= 1) return deny('last-admin');
  }

  return { allowed: true, reason: 'allowed' };
}

export const orgRoleGrants = (role: OrgRole, permission: OrgPermission): boolean => ORG_ROLE_PERMISSIONS[role].includes(permission);
export const orgRequiresSudo = (permission: OrgPermission): boolean => RULES[permission].sudo;
