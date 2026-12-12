import { ROLES } from '../authz/policy.js';
import { ORG_ROLES } from '../org/org-policy.js';
import { orgPermissionsOf, profileKind } from './profile.js';

describe('profileKind (el perfil se deduce, nadie lo elige)', () => {
  it('cualquier rol de la plataforma es STAFF, tenga o no organización', () => {
    for (const role of ROLES.filter((r) => r !== 'USER')) {
      expect(profileKind(role, null)).toBe('STAFF');
      for (const orgRole of ORG_ROLES) expect(profileKind(role, orgRole)).toBe('STAFF');
    }
  });
  it('USER sin organización es PERSONAL', () => expect(profileKind('USER', null)).toBe('PERSONAL'));
  it('USER empleado es EMPLOYEE', () => expect(profileKind('USER', 'EMPLOYEE')).toBe('EMPLOYEE'));
  it.each(['ORG_ADMIN', 'CAMPAIGN_MANAGER', 'REPORT_VIEWER'] as const)('USER con rol %s gestiona una organización: ORG_MANAGER', (orgRole) => {
    expect(profileKind('USER', orgRole)).toBe('ORG_MANAGER');
  });
});

describe('orgPermissionsOf', () => {
  it('el empleado solo ve su organización y puede salir', () => {
    expect([...orgPermissionsOf('EMPLOYEE')].sort()).toEqual(['myorg:leave', 'myorg:read']);
  });
  it('el administrador tiene más permisos que nadie', () => {
    for (const r of ORG_ROLES) expect(orgPermissionsOf('ORG_ADMIN').length).toBeGreaterThanOrEqual(orgPermissionsOf(r).length);
  });
});
