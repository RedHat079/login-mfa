import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { OrgOverview, OrgService, SUB_STATUS_LABEL, can, noticeFor, usd } from './org.service';

const overview = (permissions: string[]): OrgOverview => ({
  membership: { role: 'ORG_ADMIN', permissions, noticeCurrent: true },
  org: { name: 'Acme', status: 'ACTIVE', resultsVisibility: 'AGGREGATE', notice: [] },
  plan: null,
  invitations: [],
});

describe('can (pista visual: el servidor decide)', () => {
  it('solo concede lo que el servidor listó', () => {
    expect(can(overview(['member:read']), 'member:read')).toBe(true);
    expect(can(overview(['member:read']), 'member:remove')).toBe(false);
  });
  it('sin pertenencia no concede nada', () => {
    expect(can(null, 'myorg:read')).toBe(false);
    expect(can({ membership: null, org: null, plan: null, invitations: [] }, 'myorg:read')).toBe(false);
  });
});

describe('importes y estados del plan', () => {
  it('los centavos se enseñan como dólares con dos decimales', () => {
    expect(usd(0)).toBe('$0.00');
    expect(usd(100)).toBe('$1.00');
    expect(usd(175)).toBe('$1.75');
    expect(usd(2500)).toBe('$25.00');
  });
  it('cada estado tiene un nombre en español', () => {
    expect(Object.keys(SUB_STATUS_LABEL)).toEqual(['TRIALING', 'ACTIVE', 'GRACE', 'SUSPENDED', 'CANCELLED']);
    expect(SUB_STATUS_LABEL.TRIALING).toBe('En prueba');
    for (const label of Object.values(SUB_STATUS_LABEL)) expect(label).not.toBe('');
  });
});

describe('noticeFor', () => {
  it('nombra a la organización y dice qué verá según la visibilidad', () => {
    expect(noticeFor('Acme').join(' ')).toContain('Acme realiza entrenamiento contra el phishing');
    expect(noticeFor('Acme', 'AGGREGATE').join(' ')).toContain('solo totales agregados');
    expect(noticeFor('Acme', 'NAMED').join(' ')).toContain('con tu nombre');
  });
  it('siempre dice que no se guardan contraseñas ni datos escritos', () => {
    for (const v of ['AGGREGATE', 'NAMED'] as const) expect(noticeFor('X', v).join(' ')).toContain('Nunca se guardan las contraseñas');
  });
  it('sin nombre usa un texto neutro', () => {
    expect(noticeFor('')[0]).toContain('Tu organización realiza');
  });
});

describe('OrgService', () => {
  let http: HttpTestingController;
  let service: OrgService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(OrgService);
  });
  afterEach(() => http.verify());

  it('solicitar manda el nombre y la aceptación del aviso por POST', async () => {
    const done = service.create('Acme');
    const req = http.expectOne('/api/org');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ name: 'Acme', acceptNotice: true });
    req.flush(null, { status: 204, statusText: 'No Content' });
    await done;
  });

  it('nunca manda el identificador de la organización: las rutas de "mi organización" no lo llevan', async () => {
    const calls: Array<[Promise<unknown>, string, string]> = [
      [service.overview(), 'GET', '/api/org'],
      [service.domains(), 'GET', '/api/org/domains'],
      [service.members(), 'GET', '/api/org/members'],
    ];
    for (const [promise, method, url] of calls) {
      const req = http.expectOne(url);
      expect(req.request.method).toBe(method);
      req.flush(method === 'GET' && url.endsWith('members') ? { members: [], invitations: [] } : []);
      await promise;
    }
  });

  it('los ids van codificados en la URL y con el verbo correcto', async () => {
    const cases: Array<[() => Promise<unknown>, string, string]> = [
      [() => service.verifyDomain('a/b c'), 'POST', '/api/org/domains/a%2Fb%20c/verify'],
      [() => service.removeDomain('a/b'), 'DELETE', '/api/org/domains/a%2Fb'],
      [() => service.changeRole('m 1', 'EMPLOYEE'), 'POST', '/api/org/members/m%201/role'],
      [() => service.removeMember('m/1'), 'DELETE', '/api/org/members/m%2F1'],
      [() => service.revokeInvitation('i/1'), 'DELETE', '/api/org/invitations/i%2F1'],
      [() => service.acceptInvitation('i/1'), 'POST', '/api/org/my-invitations/i%2F1/accept'],
      [() => service.declineInvitation('i/1'), 'POST', '/api/org/my-invitations/i%2F1/decline'],
      [() => service.approveOrg('o/1'), 'POST', '/api/admin/orgs/o%2F1/approve'],
      [() => service.reactivateOrg('o/1'), 'POST', '/api/admin/orgs/o%2F1/reactivate'],
    ];
    for (const [call, method, url] of cases) {
      const done = call();
      const req = http.expectOne(url);
      expect(req.request.method).toBe(method);
      req.flush(null);
      await done;
    }
  });

  it('aceptar una invitación declara que se aceptó el aviso', async () => {
    const done = service.acceptInvitation('abc');
    const req = http.expectOne('/api/org/my-invitations/abc/accept');
    expect(req.request.body).toEqual({ acceptNotice: true });
    req.flush(null);
    await done;
  });

  it('rechazar o suspender manda el motivo solo si lo hay', async () => {
    for (const [reason, body] of [['Uso indebido', { reason: 'Uso indebido' }], [undefined, {}]] as const) {
      const done = service.suspendOrg('o1', reason);
      const req = http.expectOne('/api/admin/orgs/o1/suspend');
      expect(req.request.body).toEqual(body);
      req.flush(null);
      await done;
    }
  });

  it('el registro y la lista de la plataforma pasan sus filtros como parámetros', async () => {
    const a = service.audit('2026-01-01T00:00:00.000Z');
    const reqA = http.expectOne((r) => r.url === '/api/org/audit');
    expect(reqA.request.params.get('before')).toBe('2026-01-01T00:00:00.000Z');
    reqA.flush([]);
    await a;
    const b = service.platformOrgs('PENDING');
    const reqB = http.expectOne((r) => r.url === '/api/admin/orgs');
    expect(reqB.request.params.get('status')).toBe('PENDING');
    reqB.flush([]);
    await b;
  });
});
