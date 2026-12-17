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
  'member:archive', // dar de baja y reactivar (fase 6)
  'member:transfer', // pasarle la administración a otra persona (fase 6)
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
  'member:archive': { sudo: true, when: 'active' },
  'member:transfer': { sudo: true, when: 'active' },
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

/** `archived` = de baja en la empresa (fase 6): la fila sigue ahí, pero sin acceso y sin ocupar puesto. */
export type OrgMember = { id: string; userId: string; orgId: string; role: OrgRole; archived?: boolean };

/** Lo único que puede hacer quien está de baja: mirar su situación y salirse (para no quedar atrapado). */
const WHILE_ARCHIVED: readonly OrgPermission[] = ['myorg:read', 'myorg:leave'];

export type OrgDecisionReason =
  | 'allowed'
  | 'not-member'
  | 'no-permission'
  | 'org-not-active' // la acción no se permite en el estado actual de la organización
  | 'sudo-required'
  | 'cross-org' // el objetivo es de otra organización (defensa en profundidad: las rutas ya lo evitan)
  | 'self-target' // no se actúa sobre uno mismo (para salir existe "salir de la organización")
  | 'last-admin' // la organización no puede quedarse sin administrador
  | 'membership-archived' // le dieron de baja en la empresa: solo puede mirar o salirse
  | 'target-archived' // no se le pasa la administración a quien está de baja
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
  // De baja: se le niega todo salvo mirar y salirse, sea cual sea su rol (antes que el permiso, para que
  // una baja apague el acceso de verdad y no dependa de que cada servicio se acuerde de comprobarlo).
  if (actor.archived && !WHILE_ARCHIVED.includes(permission)) return deny('membership-archived');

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

  if (permission === 'member:remove' || permission === 'member:role' || permission === 'member:archive' || permission === 'member:transfer') {
    if (!target) return deny('no-permission');
    if (target.orgId !== org.id) return deny('cross-org');
    if (target.userId === actor.userId) return deny('self-target');

    if (permission === 'member:role') {
      if (!newRole || !(ORG_ROLES as readonly string[]).includes(newRole)) return deny('role-not-assignable');
    }
    // La administración se traspasa a alguien que pueda ejercerla: quien está de baja, no.
    if (permission === 'member:transfer' && target.archived) return deny('target-archived');

    // ¿La organización pierde un administrador con esta acción? Reactivar a quien estaba de baja no: suma.
    const losesAdmin =
      permission === 'member:role'
        ? target.role === 'ORG_ADMIN' && newRole !== 'ORG_ADMIN'
        : permission === 'member:transfer'
          ? false // el traspaso deja administrador sí o sí: el destinatario pasa a serlo en el mismo movimiento
          : target.role === 'ORG_ADMIN' && !target.archived;
    if (losesAdmin && adminCount <= 1) return deny('last-admin');
  }

  return { allowed: true, reason: 'allowed' };
}

export const orgRoleGrants = (role: OrgRole, permission: OrgPermission): boolean => ORG_ROLE_PERMISSIONS[role].includes(permission);
export const orgRequiresSudo = (permission: OrgPermission): boolean => RULES[permission].sudo;
