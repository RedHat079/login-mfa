import { ASSIGNABLE_ROLES, PERMISSIONS, ROLES, decide, type Actor, type Permission, type Role, type Target } from './policy.js';

// Tabla ESCRITA A MANO, independiente de la política: si alguien cambia quién puede qué, estos tests
// fallan y obligan a hacerlo a propósito (y a actualizar esta tabla y el README).
const GRANTS: Record<Role, Permission[]> = {
  USER: [],
  SUPPORT: ['user:read', 'user:disable', 'user:enable', 'session:revoke'],
  SECURITY_ADMIN: ['user:read', 'user:disable', 'user:enable', 'session:revoke', 'audit:read'],
  OWNER: ['user:read', 'user:disable', 'user:enable', 'session:revoke', 'audit:read', 'role:assign'],
};
const RANK: Record<Role, number> = { USER: 0, SUPPORT: 1, SECURITY_ADMIN: 2, OWNER: 3 };
const ON_USER: Permission[] = ['user:disable', 'user:enable', 'session:revoke', 'role:assign'];
const NEEDS_SUDO: Permission[] = ['user:disable', 'user:enable', 'session:revoke', 'role:assign'];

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
    it.each(['user:read', 'audit:read'] as const)('%s (solo lectura) no lo exige', (permission) => {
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
});
