import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, Router, RouterStateSnapshot, UrlTree, provideRouter } from '@angular/router';
import { AuthService } from './auth.service';
import { Profile, ProfileService, menuFor, memberAreaGuard } from './profile';

const base: Profile = { kind: 'PERSONAL', portal: 'MEMBER', signupIntent: 'PERSONAL', pendingInvitations: 0, org: null };
const links = (p: Partial<Profile>) => menuFor({ ...base, ...p }).map((i) => i.link);
const org = (role: 'ORG_ADMIN' | 'CAMPAIGN_MANAGER' | 'REPORT_VIEWER' | 'EMPLOYEE', permissions: string[], status: 'ACTIVE' | 'PENDING' | 'SUSPENDED' = 'ACTIVE') => ({
  name: 'Acme',
  status,
  role,
  permissions,
  noticeCurrent: true,
});

describe('menuFor (cada perfil ve lo suyo)', () => {
  it('equipo: solo administración y seguridad (nada de organizaciones ni lecciones)', () => {
    expect(links({ kind: 'STAFF', portal: 'STAFF' })).toEqual(['/admin', '/settings/security']);
  });
  it('cuenta personal sin intención de empresa: lecciones y seguridad', () => {
    expect(links({})).toEqual(['/training', '/settings/security']);
  });
  it('dijo "para mi empresa": se le ofrece registrarla', () => {
    expect(menuFor({ ...base, signupIntent: 'ORGANIZATION' }).find((i) => i.link === '/org')?.label).toContain('Registrar mi empresa');
  });
  it('tiene invitaciones: se le ofrece verlas', () => {
    expect(menuFor({ ...base, pendingInvitations: 2 }).find((i) => i.link === '/org')?.label).toContain('invitaciones');
  });
  it('empleado: lecciones, su organización (aviso y salir) y seguridad; nada de gestión', () => {
    expect(links({ kind: 'EMPLOYEE', org: org('EMPLOYEE', ['myorg:read', 'myorg:leave']) })).toEqual(['/training', '/org', '/settings/security']);
  });
  it('administrador de empresa activa: todo lo de gestión', () => {
    const all = ['myorg:read', 'myorg:update', 'member:read', 'domain:read', 'training:report', 'template:read', 'campaign:read'];
    expect(links({ kind: 'ORG_MANAGER', org: org('ORG_ADMIN', all) })).toEqual(['/training', '/org', '/org/manage', '/org/training', '/org/simulations', '/org/simulations/campaigns', '/settings/security']);
  });
  it('empresa pendiente: ni resultados ni plantillas todavía', () => {
    const all = ['myorg:read', 'myorg:update', 'member:read', 'domain:read', 'training:report', 'template:read', 'campaign:read'];
    expect(links({ kind: 'ORG_MANAGER', org: org('ORG_ADMIN', all, 'PENDING') })).toEqual(['/training', '/org', '/org/manage', '/settings/security']);
  });
  it('lector de reportes: ve resultados y campañas, no administra ni ve plantillas', () => {
    expect(links({ kind: 'ORG_MANAGER', org: org('REPORT_VIEWER', ['myorg:read', 'training:report', 'campaign:read']) })).toEqual(['/training', '/org', '/org/training', '/org/simulations/campaigns', '/settings/security']);
  });
});

describe('memberAreaGuard', () => {
  const run = (stage: string | null, kind: string | 'fail') => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { refresh: async () => stage } },
        { provide: ProfileService, useValue: { me: async () => { if (kind === 'fail') throw new Error('x'); return { profile: { kind } }; } } },
      ],
    });
    const r = TestBed.runInInjectionContext(() => memberAreaGuard({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot)) as Promise<boolean | UrlTree>;
    return r.then((x) => (x === true ? 'ok' : TestBed.inject(Router).serializeUrl(x as UrlTree)));
  };
  it('sin sesión completa → /login', async () => expect(await run('MFA_PENDING', 'PERSONAL')).toBe('/login'));
  it('miembro pasa', async () => expect(await run('AUTHENTICATED', 'EMPLOYEE')).toBe('ok'));
  it('equipo → su inicio', async () => expect(await run('AUTHENTICATED', 'STAFF')).toBe('/welcome'));
  it('error → /login', async () => expect(await run('AUTHENTICATED', 'fail')).toBe('/login'));
});
