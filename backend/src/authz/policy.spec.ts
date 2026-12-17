import { ASSIGNABLE_ROLES, PERMISSIONS, ROLES, decide, type Actor, type Permission, type Role, type Target } from './policy.js';

// Tabla ESCRITA A MANO, independiente de la política: si alguien cambia quién puede qué, estos tests
// fallan y obligan a hacerlo a propósito (y a actualizar esta tabla y el README).
const GRANTS: Record<Role, Permission[]> = {
  USER: [],
  SUPPORT: ['user:read', 'user:disable', 'user:enable', 'session:revoke', 'org:list'],
  SECURITY_ADMIN: ['user:read', 'user:disable', 'user:enable', 'session:revoke', 'audit:read', 'mfa:reset-read', 'mfa:reset-request', 'mfa:reset-approve', 'org:list', 'org:approve', 'org:suspend', 'billing:manage'],
  OWNER: ['user:read', 'user:disable', 'user:enable', 'session:revoke', 'audit:read', 'role:assign', 'mfa:reset-read', 'mfa:reset-request', 'mfa:reset-approve', 'org:list', 'org:approve', 'org:suspend', 'billing:manage'],
};
const RANK: Record<Role, number> = { USER: 0, SUPPORT: 1, SECURITY_ADMIN: 2, OWNER: 3 };
const ON_USER: Permission[] = ['user:disable', 'user:enable', 'session:revoke', 'role:assign', 'mfa:reset-request', 'mfa:reset-approve'];
const NEEDS_SUDO: Permission[] = ['user:disable', 'user:enable', 'session:revoke', 'role:assign', 'mfa:reset-request', 'mfa:reset-approve', 'org:approve', 'org:suspend'];

const actor = (role: Role, over: Partial<Actor> = {}): Actor => ({ id: 'actor', role, disabled: false, ...over });
const target = (role: Role, over: Partial<Target> = {}): Target => ({ id: 'target', role, emailVerified: true, mfaEnabled: true, ...over });

describe('política de permisos', () => {
  describe('qué concede cada rol (sin objetivo, con identidad confirmada)', () => {
    const cases = ROLES.flatMap((role) => PERMISSIONS.map((permission) => [role, permission] as const));
    it.each(cases)('%s + %s', (role, permission) => {
      const d = decide({ actor: actor(role), permission, sudoActive: true });
      expect(d.allowed).toBe(GRANTS[role].includes(permission));
      expect(d.reason).toBe(GRANTS[role].includes(permission) ? 'allowed' : 'no-permission');
    });
  });

  it('denegado por defecto: un permiso que no existe no lo concede ningún rol', () => {
    for (const role of ROLES) {
      expect(decide({ actor: actor(role), permission: 'cosa:inventada' as Permission, sudoActive: true }).allowed).toBe(false);
    }
  });

  it('invariantes: USER no administra nada y solo OWNER asigna roles', () => {
    expect(GRANTS.USER).toEqual([]);
    for (const role of ROLES) expect(decide({ actor: actor(role), permission: 'role:assign', sudoActive: true }).allowed).toBe(role === 'OWNER');
    // el catálogo de la política y esta tabla no se han desincronizado
    expect([...PERMISSIONS].sort()).toEqual([...GRANTS.OWNER].sort());
    expect([...ROLES]).toEqual(['USER', 'SUPPORT', 'SECURITY_ADMIN', 'OWNER']);
  });

  describe('identidad confirmada (modo sudo)', () => {
    it.each(NEEDS_SUDO)('%s exige sudo aunque el rol lo conceda', (permission) => {
      expect(decide({ actor: actor('OWNER'), permission, sudoActive: false })).toEqual({ allowed: false, reason: 'sudo-required' });
    });
    it.each(['user:read', 'audit:read', 'mfa:reset-read'] as const)('%s (solo lectura) no lo exige', (permission) => {
      expect(decide({ actor: actor('OWNER'), permission, sudoActive: false }).allowed).toBe(true);
    });
    it('sin permiso, el motivo es "no-permission" y no "sudo-required" (no se pide confirmar algo que igual no puede)', () => {
      expect(decide({ actor: actor('USER'), permission: 'user:disable', sudoActive: false }).reason).toBe('no-permission');
    });
  });

  describe('cuenta desactivada', () => {
    const cases = ROLES.flatMap((role) => PERMISSIONS.map((permission) => [role, permission] as const));
    it.each(cases)('%s + %s siempre denegado', (role, permission) => {
      expect(decide({ actor: actor(role, { disabled: true }), permission, sudoActive: true })).toEqual({ allowed: false, reason: 'actor-disabled' });
    });
  });

  describe('denegaciones explícitas (ganan a cualquier permiso)', () => {
    it.each(ON_USER)('%s: nadie actúa sobre sí mismo, ni siendo OWNER', (permission) => {
      const self = target('OWNER', { id: 'actor' });
      expect(decide({ actor: actor('OWNER'), permission, sudoActive: true, target: self, newRole: 'SUPPORT' })).toEqual({
        allowed: false,
        reason: 'self-target',
      });
    });

    // Jerarquía: para cada actor y objetivo, solo se puede actuar sobre un rango ESTRICTAMENTE inferior.
    const pairs = ROLES.flatMap((a) => ROLES.map((t) => [a, t] as const));
    it.each(pairs)('user:disable de %s sobre %s', (a, t) => {
      const expected = GRANTS[a].includes('user:disable') && RANK[a] > RANK[t];
      expect(decide({ actor: actor(a), permission: 'user:disable', sudoActive: true, target: target(t) }).allowed).toBe(expected);
    });
    it.each(pairs)('session:revoke de %s sobre %s', (a, t) => {
      const expected = GRANTS[a].includes('session:revoke') && RANK[a] > RANK[t];
      expect(decide({ actor: actor(a), permission: 'session:revoke', sudoActive: true, target: target(t) }).allowed).toBe(expected);
    });

    it('un OWNER no puede tocar a otro OWNER (solo desde el servidor)', () => {
      expect(decide({ actor: actor('OWNER'), permission: 'user:disable', sudoActive: true, target: target('OWNER') }).reason).toBe('target-not-lower');
    });
    it('la lectura no tiene regla de jerarquía: soporte puede VER a un OWNER (pero no tocarlo)', () => {
      expect(decide({ actor: actor('SUPPORT'), permission: 'user:read', sudoActive: true, target: target('OWNER') }).allowed).toBe(true);
    });
  });

  describe('asignar roles', () => {
    const assign = (newRole: Role, t: Target = target('USER'), a: Actor = actor('OWNER')) =>
      decide({ actor: a, permission: 'role:assign', sudoActive: true, target: t, newRole });

    it.each(ASSIGNABLE_ROLES)('OWNER puede conceder %s a un usuario con cuenta verificada y MFA', (role) => {
      expect(assign(role).allowed).toBe(true);
    });
    it('OWNER NO se concede por la API (solo desde el servidor)', () => {
      expect(assign('OWNER')).toEqual({ allowed: false, reason: 'role-not-assignable' });
    });
    it('un rol de administración exige cuenta verificada', () => {
      expect(assign('SUPPORT', target('USER', { emailVerified: false })).reason).toBe('target-not-eligible');
    });
    it('un rol de administración exige MFA activo', () => {
      expect(assign('SECURITY_ADMIN', target('USER', { mfaEnabled: false })).reason).toBe('target-not-eligible');
    });
    it('quitar un rol (a USER) no exige nada de la cuenta destino', () => {
      expect(assign('USER', target('SUPPORT', { mfaEnabled: false, emailVerified: false })).allowed).toBe(true);
    });
    it('no se puede cambiar el rol de otro OWNER', () => {
      expect(assign('USER', target('OWNER')).reason).toBe('target-not-lower');
    });
    it('sin indicar el rol nuevo, se deniega', () => {
      expect(decide({ actor: actor('OWNER'), permission: 'role:assign', sudoActive: true, target: target('USER') }).reason).toBe('role-not-assignable');
    });
    it.each(['USER', 'SUPPORT', 'SECURITY_ADMIN'] as const)('%s no puede asignar roles', (role) => {
      expect(assign('USER', target('USER'), actor(role)).reason).toBe('no-permission');
    });
  });

  describe('restablecer MFA con doble aprobación', () => {
    const REQ = 'mfa:reset-request' as const;
    const APP = 'mfa:reset-approve' as const;

    it('solo SECURITY_ADMIN y OWNER pueden pedir, aprobar y ver las solicitudes; SUPPORT y USER, nada', () => {
      for (const role of ROLES) {
        for (const permission of ['mfa:reset-read', REQ, APP] as const) {
          const d = decide({ actor: actor(role), permission, sudoActive: true, target: permission === 'mfa:reset-read' ? undefined : target('USER') });
          expect(d.allowed).toBe(role === 'SECURITY_ADMIN' || role === 'OWNER');
        }
      }
    });

    it('quien pidió el restablecimiento NO puede aprobarlo (separación de funciones)', () => {
      expect(decide({ actor: actor('OWNER', { id: 'ana' }), permission: APP, sudoActive: true, target: target('USER'), requestedById: 'ana' })).toEqual({
        allowed: false,
        reason: 'same-person',
      });
    });

    it('otra persona distinta sí puede aprobarlo', () => {
      expect(decide({ actor: actor('SECURITY_ADMIN', { id: 'beto' }), permission: APP, sudoActive: true, target: target('USER'), requestedById: 'ana' }).allowed).toBe(true);
    });

    it('la regla de las dos personas es solo para aprobar, no para pedir', () => {
      expect(decide({ actor: actor('OWNER', { id: 'ana' }), permission: REQ, sudoActive: true, target: target('USER'), requestedById: 'ana' }).allowed).toBe(true);
    });

    it.each([REQ, APP] as const)('%s: jerarquía estricta (SECURITY_ADMIN no toca a otro SECURITY_ADMIN ni a un OWNER; OWNER no toca a otro OWNER)', (permission) => {
      expect(decide({ actor: actor('SECURITY_ADMIN'), permission, sudoActive: true, target: target('SECURITY_ADMIN') }).reason).toBe('target-not-lower');
      expect(decide({ actor: actor('SECURITY_ADMIN'), permission, sudoActive: true, target: target('OWNER') }).reason).toBe('target-not-lower');
      expect(decide({ actor: actor('OWNER'), permission, sudoActive: true, target: target('OWNER') }).reason).toBe('target-not-lower');
      expect(decide({ actor: actor('OWNER'), permission, sudoActive: true, target: target('SECURITY_ADMIN') }).allowed).toBe(true);
    });

    it.each([REQ, APP] as const)('%s: nadie sobre sí mismo', (permission) => {
      expect(decide({ actor: actor('OWNER'), permission, sudoActive: true, target: target('USER', { id: 'actor' }) }).reason).toBe('self-target');
    });

    it.each([REQ, APP] as const)('%s: si la cuenta no tiene MFA no hay nada que restablecer', (permission) => {
      expect(decide({ actor: actor('OWNER'), permission, sudoActive: true, target: target('USER', { mfaEnabled: false }) }).reason).toBe('target-not-eligible');
    });
  });

  describe('organizaciones (servicio de capacitación)', () => {
    it('USER no tiene ningún permiso sobre organizaciones', () => {
      for (const permission of ['org:list', 'org:approve', 'org:suspend', 'billing:manage'] as Permission[]) {
        expect(decide({ actor: actor('USER'), permission, sudoActive: true }).reason).toBe('no-permission');
      }
    });

    it('SUPPORT solo mira: ve la lista, pero no aprueba, no suspende y no toca planes', () => {
      expect(decide({ actor: actor('SUPPORT'), permission: 'org:list', sudoActive: false }).allowed).toBe(true);
      for (const permission of ['org:approve', 'org:suspend', 'billing:manage'] as Permission[]) {
        expect(decide({ actor: actor('SUPPORT'), permission, sudoActive: true }).reason).toBe('no-permission');
      }
    });

    it('cambiar un plan exige identidad confirmada y solo lo pueden SECURITY_ADMIN y OWNER', () => {
      for (const role of ROLES) {
        const d = decide({ actor: actor(role), permission: 'billing:manage', sudoActive: true });
        expect(d.allowed).toBe(role === 'SECURITY_ADMIN' || role === 'OWNER');
      }
      expect(decide({ actor: actor('OWNER'), permission: 'billing:manage', sudoActive: false }).reason).toBe('sudo-required');
    });

    it('aprobar y suspender exigen identidad confirmada; listar no', () => {
      expect(decide({ actor: actor('SECURITY_ADMIN'), permission: 'org:approve', sudoActive: false }).reason).toBe('sudo-required');
      expect(decide({ actor: actor('SECURITY_ADMIN'), permission: 'org:suspend', sudoActive: false }).reason).toBe('sudo-required');
      expect(decide({ actor: actor('SECURITY_ADMIN'), permission: 'org:list', sudoActive: false }).allowed).toBe(true);
    });

    it('quien solicitó la organización no puede aprobarla, ni siquiera siendo OWNER', () => {
      for (const role of ['SECURITY_ADMIN', 'OWNER'] as Role[]) {
        expect(decide({ actor: actor(role), permission: 'org:approve', sudoActive: true, requestedById: 'actor' }).reason).toBe('same-person');
        expect(decide({ actor: actor(role), permission: 'org:approve', sudoActive: true, requestedById: 'otra-persona' }).allowed).toBe(true);
      }
    });
  });
});
