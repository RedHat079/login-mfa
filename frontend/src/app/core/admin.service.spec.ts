import { provideHttpClient, HttpErrorResponse } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, Router, RouterStateSnapshot, UrlTree, provideRouter } from '@angular/router';
import { AdminService, AdminUser, Role, adminGuard, canActOn, capabilitiesFor, isReauthRequired } from './admin.service';
import { AuthService } from './auth.service';

const user = (role: Role, id = 'u1'): AdminUser => ({
  id, email: `${id}@x.com`, name: 'N', role, emailVerified: true, mfaEnabled: true, disabled: false, createdAt: '',
});

describe('capabilitiesFor (pista visual)', () => {
  it.each([
    [null, false, false, false, false, false, false],
    ['USER', false, false, false, false, false, false],
    ['SUPPORT', true, false, false, false, true, false],
    ['SECURITY_ADMIN', true, true, false, true, true, true],
    ['OWNER', true, true, true, true, true, true],
  ] as [Role | null, boolean, boolean, boolean, boolean, boolean, boolean][])(
    '%s → admin %s, auditoría %s, asignar rol %s, reset MFA %s, ver empresas %s, decidir y cobrar %s',
    (role, admin, audit, assign, mfaReset, orgs, decide) => {
      expect(capabilitiesFor(role)).toEqual({ admin, audit, assignRole: assign, mfaReset, orgs, orgDecide: decide, billing: decide });
    },
  );
});

describe('canActOn', () => {
  it('nunca sobre uno mismo', () => expect(canActOn('OWNER', 'u1', user('USER', 'u1'))).toBe(false));
  it('solo sobre rangos estrictamente inferiores', () => {
    expect(canActOn('SUPPORT', 'me', user('USER'))).toBe(true);
    expect(canActOn('SUPPORT', 'me', user('SUPPORT'))).toBe(false);
    expect(canActOn('SUPPORT', 'me', user('OWNER'))).toBe(false);
    expect(canActOn('OWNER', 'me', user('OWNER'))).toBe(false);
    expect(canActOn(null, 'me', user('USER'))).toBe(false);
  });
});

describe('isReauthRequired', () => {
  const err = (status: number, code?: string) => new HttpErrorResponse({ status, error: { code } });
  it('solo con 403 REAUTH_REQUIRED', () => {
    expect(isReauthRequired(err(403, 'REAUTH_REQUIRED'))).toBe(true);
    expect(isReauthRequired(err(403, 'FORBIDDEN'))).toBe(false);
    expect(isReauthRequired(err(401, 'REAUTH_REQUIRED'))).toBe(false);
    expect(isReauthRequired(new Error('x'))).toBe(false);
  });
});

describe('AdminService', () => {
  let http: HttpTestingController;
  let service: AdminService;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(AdminService);
  });
  afterEach(() => http.verify());

  it('la búsqueda y el cursor van como parámetros codificados', async () => {
    const p = service.users('a b&c', 'cur');
    const req = http.expectOne((r) => r.url === '/api/admin/users');
    expect(req.request.params.get('query')).toBe('a b&c');
    expect(req.request.params.get('cursor')).toBe('cur');
    req.flush({ users: [], nextCursor: null });
    await p;
  });

  it('desactivar envía el motivo solo si lo hay', async () => {
    const a = service.disable('id1', 'abuso');
    const r1 = http.expectOne('/api/admin/users/id1/disable');
    expect(r1.request.body).toEqual({ reason: 'abuso' });
    r1.flush({ closedSessions: 1 });
    await a;
    const b = service.disable('id1', '');
    const r2 = http.expectOne('/api/admin/users/id1/disable');
    expect(r2.request.body).toEqual({});
    r2.flush({ closedSessions: 0 });
    await b;
  });

  it('asignar rol es POST con el rol en el cuerpo', async () => {
    const p = service.assignRole('id1', 'SUPPORT');
    const req = http.expectOne('/api/admin/users/id1/role');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ role: 'SUPPORT' });
    req.flush({ role: 'SUPPORT' });
    await p;
  });

  it('pedir el reset de MFA manda la nota en el cuerpo; aprobar y rechazar son POST sin datos', async () => {
    const a = service.requestMfaReset('u1', 'verificado por videollamada');
    const r1 = http.expectOne('/api/admin/users/u1/mfa-reset');
    expect(r1.request.method).toBe('POST');
    expect(r1.request.body).toEqual({ note: 'verificado por videollamada' });
    r1.flush({ id: 'x' });
    await a;
    const b = service.approveMfaReset('req1');
    const r2 = http.expectOne('/api/admin/mfa-resets/req1/approve');
    expect(r2.request.method).toBe('POST');
    r2.flush({ approved: true });
    await b;
    const c = service.rejectMfaReset('req1');
    http.expectOne('/api/admin/mfa-resets/req1/reject').flush({ rejected: true });
    await c;
  });

  it('el filtro de auditoría omite lo vacío', async () => {
    const p = service.audit({ type: 'LOGIN_FAILURE' });
    const req = http.expectOne((r) => r.url === '/api/admin/audit');
    expect(req.request.params.keys().sort()).toEqual(['type']);
    req.flush({ events: [], nextCursor: null });
    await p;
  });
});

describe('adminGuard', () => {
  const route = {} as ActivatedRouteSnapshot;
  const state = {} as RouterStateSnapshot;
  const run = (stage: string | null, role: Role | 'fail', portal = 'STAFF') => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { refresh: async () => stage } },
        { provide: AdminService, useValue: { me: async () => { if (role === 'fail') throw new Error('x'); return { role, profile: { portal } }; } } },
      ],
    });
    const result = TestBed.runInInjectionContext(() => adminGuard(route, state)) as Promise<boolean | UrlTree>;
    return result.then((r) => (r === true ? 'ok' : TestBed.inject(Router).serializeUrl(r as UrlTree)));
  };

  it('sin sesión completa → /login', async () => expect(await run('MFA_PENDING', 'OWNER')).toBe('/login'));
  it('USER → /welcome', async () => expect(await run('AUTHENTICATED', 'USER')).toBe('/welcome'));
  it('error al consultar → /welcome', async () => expect(await run('AUTHENTICATED', 'fail')).toBe('/welcome'));
  it('SUPPORT por la entrada del equipo pasa', async () => expect(await run('AUTHENTICATED', 'SUPPORT')).toBe('ok'));
  it('SUPPORT con una sesión de miembro → /welcome', async () => expect(await run('AUTHENTICATED', 'SUPPORT', 'MEMBER')).toBe('/welcome'));
});
