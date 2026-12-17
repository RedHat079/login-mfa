import {
  ORG_PERMISSIONS,
  ORG_ROLES,
  decideOrg,
  orgRequiresSudo,
  type OrgMember,
  type OrgPermission,
  type OrgRole,
  type OrgStatus,
} from './org-policy.js';

// Tabla ESCRITA A MANO, independiente de la política: si alguien cambia quién puede qué en una organización,
// estos tests fallan y obligan a hacerlo a propósito (y a actualizar esta tabla, el diseño y el README).
const GRANTS: Record<OrgRole, OrgPermission[]> = {
  EMPLOYEE: ['myorg:read', 'myorg:leave'],
  REPORT_VIEWER: ['myorg:read', 'myorg:leave', 'training:report', 'campaign:read'],
  CAMPAIGN_MANAGER: ['myorg:read', 'myorg:leave', 'member:read', 'training:assign', 'training:report', 'template:read', 'campaign:read', 'campaign:manage', 'campaign:stop'],
  ORG_ADMIN: ['myorg:read', 'myorg:leave', 'myorg:cancel', 'myorg:update', 'myorg:audit-read', 'myorg:billing-read', 'domain:read', 'domain:manage', 'member:read', 'member:invite', 'member:remove', 'member:archive', 'member:transfer', 'member:role', 'training:assign', 'training:report', 'template:read', 'campaign:read', 'campaign:manage', 'campaign:approve', 'campaign:stop'],
};
const NEEDS_SUDO: OrgPermission[] = ['myorg:update', 'domain:manage', 'member:invite', 'member:remove', 'member:archive', 'member:transfer', 'member:role', 'training:assign', 'campaign:manage', 'campaign:approve'];

/** Los permisos que actúan sobre OTRO miembro: todos exigen un objetivo válido. */
const ON_TARGET: OrgPermission[] = ['member:remove', 'member:role', 'member:archive', 'member:transfer'];

const ORG = (status: OrgStatus = 'ACTIVE') => ({ id: 'org-1', status });
const me = (role: OrgRole, over: Partial<OrgMember> = {}): OrgMember => ({ id: 'm-me', userId: 'u-me', orgId: 'org-1', role, ...over });
const other = (role: OrgRole, over: Partial<OrgMember> = {}): OrgMember => ({ id: 'm-other', userId: 'u-other', orgId: 'org-1', role, ...over });

/** Entrada completa y válida para cada permiso: así se prueba el permiso y no los datos que le faltan. */
const full = (permission: OrgPermission) => ({
  target: ON_TARGET.includes(permission) ? other('EMPLOYEE') : undefined,
  newRole: permission === 'member:role' || permission === 'member:invite' || permission === 'member:transfer' ? 'REPORT_VIEWER' : undefined,
  emailDomainVerified: true,
  adminCount: 2,
});

describe('política de permisos de la organización', () => {
  describe('qué concede cada rol (organización activa, identidad confirmada)', () => {
    const cases = ORG_ROLES.flatMap((role) => ORG_PERMISSIONS.map((permission) => [role, permission] as const));
    it.each(cases)('%s + %s', (role, permission) => {
      // 'myorg:cancel' solo vale con la organización pendiente: se prueba aparte.
      if (permission === 'myorg:cancel') return;
      const d = decideOrg({ actor: me(role), org: ORG(), permission, sudoActive: true, ...full(permission) });
      expect(d.allowed).toBe(GRANTS[role].includes(permission));
      expect(d.reason).toBe(GRANTS[role].includes(permission) ? 'allowed' : 'no-permission');
    });
  });

  it('el catálogo y la tabla escrita a mano no se han desincronizado', () => {
    expect([...ORG_PERMISSIONS].sort()).toEqual([...GRANTS.ORG_ADMIN].sort());
    expect([...ORG_ROLES]).toEqual(['ORG_ADMIN', 'CAMPAIGN_MANAGER', 'REPORT_VIEWER', 'EMPLOYEE']);
    for (const p of ORG_PERMISSIONS) expect(orgRequiresSudo(p)).toBe(NEEDS_SUDO.includes(p));
  });

  it('denegado por defecto: un permiso que no existe no lo concede nadie', () => {
    for (const role of ORG_ROLES) {
      expect(decideOrg({ actor: me(role), org: ORG(), permission: 'cosa:inventada' as OrgPermission, sudoActive: true }).allowed).toBe(false);
    }
  });

  it('quien no pertenece a ninguna organización no puede nada', () => {
    for (const permission of ORG_PERMISSIONS) {
      expect(decideOrg({ actor: null, org: ORG(), permission, sudoActive: true, ...full(permission) }).reason).toBe('not-member');
    }
  });

  it('aislamiento: un miembro de OTRA organización no puede nada aquí, ni con rol de administrador', () => {
    for (const permission of ORG_PERMISSIONS) {
      const d = decideOrg({ actor: me('ORG_ADMIN', { orgId: 'org-2' }), org: ORG(), permission, sudoActive: true, ...full(permission) });
      expect(d).toEqual({ allowed: false, reason: 'cross-org' });
    }
  });

  it('un objetivo de otra organización se rechaza aunque quien actúa sea administrador de esta', () => {
    for (const permission of ON_TARGET) {
      const d = decideOrg({ actor: me('ORG_ADMIN'), org: ORG(), permission, sudoActive: true, ...full(permission), target: other('EMPLOYEE', { orgId: 'org-2' }) });
      expect(d.reason).toBe('cross-org');
    }
  });

  describe('confirmar la identidad (sudo)', () => {
    it.each(NEEDS_SUDO)('%s sin sudo se rechaza', (permission) => {
      expect(decideOrg({ actor: me('ORG_ADMIN'), org: ORG(), permission, sudoActive: false, ...full(permission) }).reason).toBe('sudo-required');
    });
    it.each(['myorg:read', 'myorg:leave', 'myorg:audit-read', 'myorg:billing-read', 'domain:read', 'member:read', 'training:report', 'template:read', 'campaign:read', 'campaign:stop'] as OrgPermission[])('%s no lo necesita', (permission) => {
      expect(decideOrg({ actor: me('ORG_ADMIN'), org: ORG(), permission, sudoActive: false, ...full(permission), adminCount: 2 }).allowed).toBe(true);
    });
    it('un rol sin permiso responde "no-permission" antes que "sudo-required" (no revela qué haría falta)', () => {
      expect(decideOrg({ actor: me('EMPLOYEE'), org: ORG(), permission: 'member:invite', sudoActive: false, ...full('member:invite') }).reason).toBe('no-permission');
    });
  });

  describe('estado de la organización', () => {
    const allowedIn: Record<OrgPermission, OrgStatus[]> = {
      'myorg:read': ['PENDING', 'ACTIVE', 'SUSPENDED'],
      'myorg:leave': ['PENDING', 'ACTIVE', 'SUSPENDED'],
      'myorg:cancel': ['PENDING'],
      'myorg:audit-read': ['PENDING', 'ACTIVE', 'SUSPENDED'],
      'myorg:billing-read': ['PENDING', 'ACTIVE', 'SUSPENDED'],
      'domain:read': ['PENDING', 'ACTIVE', 'SUSPENDED'],
      'member:read': ['PENDING', 'ACTIVE', 'SUSPENDED'],
      'myorg:update': ['PENDING', 'ACTIVE'],
      'domain:manage': ['PENDING', 'ACTIVE'],
      'member:invite': ['ACTIVE'],
      'member:remove': ['ACTIVE'],
      'member:archive': ['ACTIVE'],
      'member:transfer': ['ACTIVE'],
      'member:role': ['ACTIVE'],
      'training:assign': ['ACTIVE'],
      'training:report': ['PENDING', 'ACTIVE', 'SUSPENDED'],
      'template:read': ['ACTIVE'],
      'campaign:read': ['PENDING', 'ACTIVE', 'SUSPENDED'],
      'campaign:manage': ['ACTIVE'],
      'campaign:approve': ['ACTIVE'],
      'campaign:stop': ['PENDING', 'ACTIVE', 'SUSPENDED'], // frenar siempre se puede
    };
    const cases = ORG_PERMISSIONS.flatMap((p) => (['PENDING', 'ACTIVE', 'SUSPENDED'] as OrgStatus[]).map((s) => [p, s] as const));
    it.each(cases)('%s con la organización %s', (permission, status) => {
      const d = decideOrg({ actor: me('ORG_ADMIN'), org: ORG(status), permission, sudoActive: true, ...full(permission) });
      expect(d.allowed).toBe(allowedIn[permission].includes(status));
      if (!d.allowed) expect(d.reason).toBe('org-not-active');
    });
  });

  describe('invitar', () => {
    it('solo a correos de un dominio verificado de la organización', () => {
      const base = { actor: me('ORG_ADMIN'), org: ORG(), permission: 'member:invite' as const, sudoActive: true, newRole: 'EMPLOYEE' };
      expect(decideOrg({ ...base, emailDomainVerified: true }).allowed).toBe(true);
      expect(decideOrg({ ...base, emailDomainVerified: false }).reason).toBe('domain-not-verified');
      expect(decideOrg({ ...base }).reason).toBe('domain-not-verified');
    });
    it('el rol de la invitación debe existir', () => {
      const base = { actor: me('ORG_ADMIN'), org: ORG(), permission: 'member:invite' as const, sudoActive: true, emailDomainVerified: true };
      for (const bad of [undefined, '', 'OWNER', 'SUPERADMIN', 'employee']) expect(decideOrg({ ...base, newRole: bad }).reason).toBe('role-not-assignable');
      for (const good of ORG_ROLES) expect(decideOrg({ ...base, newRole: good }).allowed).toBe(true);
    });
  });

  describe('cambiar el rol o quitar a un miembro', () => {
    const base = { org: ORG(), sudoActive: true, adminCount: 2 };
    it('no se puede sobre uno mismo', () => {
      expect(decideOrg({ ...base, actor: me('ORG_ADMIN'), permission: 'member:remove', target: me('ORG_ADMIN') }).reason).toBe('self-target');
      expect(decideOrg({ ...base, actor: me('ORG_ADMIN'), permission: 'member:role', target: me('ORG_ADMIN'), newRole: 'EMPLOYEE' }).reason).toBe('self-target');
    });
    it('el rol nuevo debe existir', () => {
      for (const bad of [undefined, 'OWNER', 'ROOT']) {
        expect(decideOrg({ ...base, actor: me('ORG_ADMIN'), permission: 'member:role', target: other('EMPLOYEE'), newRole: bad }).reason).toBe('role-not-assignable');
      }
    });
    it('nunca se queda la organización sin administrador', () => {
      const one = { ...base, adminCount: 1, actor: me('ORG_ADMIN') };
      expect(decideOrg({ ...one, permission: 'member:remove', target: other('ORG_ADMIN') }).reason).toBe('last-admin');
      expect(decideOrg({ ...one, permission: 'member:role', target: other('ORG_ADMIN'), newRole: 'EMPLOYEE' }).reason).toBe('last-admin');
      // con dos administradores sí se puede
      expect(decideOrg({ ...base, actor: me('ORG_ADMIN'), permission: 'member:remove', target: other('ORG_ADMIN') }).allowed).toBe(true);
      // ascender a administrador no quita a nadie
      expect(decideOrg({ ...one, permission: 'member:role', target: other('EMPLOYEE'), newRole: 'ORG_ADMIN' }).allowed).toBe(true);
      // "cambiar" un administrador a administrador no quita a nadie
      expect(decideOrg({ ...one, permission: 'member:role', target: other('ORG_ADMIN'), newRole: 'ORG_ADMIN' }).allowed).toBe(true);
    });
  });

  describe('dar de baja y reactivar (fase 6)', () => {
    const base = { org: ORG(), sudoActive: true, adminCount: 2, actor: me('ORG_ADMIN') };

    it('quien está de baja solo puede mirar su situación y salirse', () => {
      for (const permission of ORG_PERMISSIONS) {
        const d = decideOrg({ actor: me('ORG_ADMIN', { archived: true }), org: ORG(), permission, sudoActive: true, ...full(permission) });
        const allowed = permission === 'myorg:read' || permission === 'myorg:leave';
        expect(d.allowed).toBe(allowed);
        if (!allowed) expect(d.reason).toBe('membership-archived');
      }
    });

    it('la baja pesa más que el rol: ni un administrador de baja administra', () => {
      for (const role of ORG_ROLES) {
        expect(decideOrg({ actor: me(role, { archived: true }), org: ORG(), permission: 'member:read', sudoActive: true }).reason).toBe('membership-archived');
      }
    });

    it('no se da de baja a uno mismo ni al último administrador', () => {
      expect(decideOrg({ ...base, permission: 'member:archive', target: me('ORG_ADMIN') }).reason).toBe('self-target');
      expect(decideOrg({ ...base, adminCount: 1, permission: 'member:archive', target: other('ORG_ADMIN') }).reason).toBe('last-admin');
      expect(decideOrg({ ...base, permission: 'member:archive', target: other('ORG_ADMIN') }).allowed).toBe(true);
      expect(decideOrg({ ...base, adminCount: 1, permission: 'member:archive', target: other('EMPLOYEE') }).allowed).toBe(true);
    });

    it('reactivar a un administrador de baja suma, no resta: se permite aunque solo quede uno', () => {
      expect(decideOrg({ ...base, adminCount: 1, permission: 'member:archive', target: other('ORG_ADMIN', { archived: true }) }).allowed).toBe(true);
    });

    it('quitar definitivamente a quien ya está de baja no deja la organización sin administrador', () => {
      expect(decideOrg({ ...base, adminCount: 1, permission: 'member:remove', target: other('ORG_ADMIN', { archived: true }) }).allowed).toBe(true);
      expect(decideOrg({ ...base, adminCount: 1, permission: 'member:remove', target: other('ORG_ADMIN') }).reason).toBe('last-admin');
    });
  });

  describe('traspasar la administración (fase 6)', () => {
    const base = { org: ORG(), sudoActive: true, adminCount: 1, actor: me('ORG_ADMIN') };

    it('solo un administrador la traspasa, y nunca a sí mismo', () => {
      expect(decideOrg({ ...base, permission: 'member:transfer', target: other('EMPLOYEE'), newRole: 'EMPLOYEE' }).allowed).toBe(true);
      expect(decideOrg({ ...base, permission: 'member:transfer', target: me('ORG_ADMIN'), newRole: 'EMPLOYEE' }).reason).toBe('self-target');
      expect(decideOrg({ ...base, actor: me('CAMPAIGN_MANAGER'), permission: 'member:transfer', target: other('EMPLOYEE'), newRole: 'EMPLOYEE' }).reason).toBe('no-permission');
    });

    it('el único administrador SÍ puede traspasarla: el traspaso deja administrador en el mismo movimiento', () => {
      const d = decideOrg({ ...base, permission: 'member:transfer', target: other('REPORT_VIEWER'), newRole: 'EMPLOYEE' });
      expect(d).toEqual({ allowed: true, reason: 'allowed' });
    });

    it('no se le traspasa a quien está de baja', () => {
      expect(decideOrg({ ...base, permission: 'member:transfer', target: other('EMPLOYEE', { archived: true }), newRole: 'EMPLOYEE' }).reason).toBe('target-archived');
    });
  });

  describe('salir y cancelar', () => {
    it('cualquier miembro puede salir, salvo el último administrador', () => {
      for (const role of ORG_ROLES) {
        const d = decideOrg({ actor: me(role), org: ORG(), permission: 'myorg:leave', sudoActive: false, adminCount: 1 });
        expect(d.allowed).toBe(role !== 'ORG_ADMIN');
      }
      expect(decideOrg({ actor: me('ORG_ADMIN'), org: ORG(), permission: 'myorg:leave', sudoActive: false, adminCount: 2 }).allowed).toBe(true);
    });
    it('salir se permite también con la organización suspendida', () => {
      expect(decideOrg({ actor: me('EMPLOYEE'), org: ORG('SUSPENDED'), permission: 'myorg:leave', sudoActive: false }).allowed).toBe(true);
    });
    it('cancelar la solicitud: solo un administrador y solo mientras está pendiente', () => {
      expect(decideOrg({ actor: me('ORG_ADMIN'), org: ORG('PENDING'), permission: 'myorg:cancel', sudoActive: false }).allowed).toBe(true);
      expect(decideOrg({ actor: me('ORG_ADMIN'), org: ORG('ACTIVE'), permission: 'myorg:cancel', sudoActive: false }).reason).toBe('org-not-active');
      expect(decideOrg({ actor: me('EMPLOYEE'), org: ORG('PENDING'), permission: 'myorg:cancel', sudoActive: false }).reason).toBe('no-permission');
    });
  });
});
