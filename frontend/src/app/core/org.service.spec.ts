import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import {
  OrgOverview,
  OrgService,
  SUB_ACTION_LABEL,
  SUB_STATUS_LABEL,
  SubscriptionHistoryEntry,
  can,
  noticeFor,
  subscriptionChanges,
  usd,
} from './org.service';

const overview = (permissions: string[]): OrgOverview => ({
  membership: { role: 'ORG_ADMIN', permissions, noticeCurrent: true, archived: false, archivedAt: null },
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
  it('a quien está de baja el servidor solo le lista mirar y salirse, aunque siga siendo administrador', () => {
    const archived = overview(['myorg:read', 'myorg:leave']);
    archived.membership = { ...archived.membership!, archived: true, archivedAt: '2026-12-17T10:00:00.000Z' };
    expect(can(archived, 'myorg:read')).toBe(true);
    expect(can(archived, 'myorg:leave')).toBe(true);
    for (const p of ['member:invite', 'member:archive', 'member:transfer', 'campaign:manage', 'myorg:billing-read']) {
      expect(can(archived, p)).toBe(false);
    }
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

describe('qué cambió en el historial del plan', () => {
  const PLANS = { PRUEBA: 'Prueba', BASICO: 'Básico' };
  const entry = (before: Record<string, unknown> | null, after: Record<string, unknown>): SubscriptionHistoryEntry => ({
    id: 'e1',
    createdAt: '2026-12-17T15:00:00.000Z',
    action: 'PLAN_CHANGED',
    actor: 'Roberto',
    before,
    after,
  });

  it('el primer registro enseña lo que quedó escrito, sin lo que estaba vacío', () => {
    const lines = subscriptionChanges(
      entry(null, { planCode: 'PRUEBA', status: 'TRIALING', seatsPurchased: 10, priceCentsPerSeat: 0, trialEndsAt: '2026-12-31T12:00:00.000Z', currentPeriodEnd: null, note: null }),
      PLANS,
    );
    expect(lines).toEqual([
      { label: 'Plan', from: null, to: 'Prueba' },
      { label: 'Estado', from: null, to: 'En prueba' },
      { label: 'Puestos contratados', from: null, to: '10' },
      { label: 'Precio por persona', from: null, to: '$0.00' },
      { label: 'Fin de la prueba', from: null, to: '31/12/2026' },
    ]);
  });

  it('en un cambio solo salen los datos que cambiaron, con nombres en español', () => {
    const lines = subscriptionChanges(
      entry(
        { planCode: 'PRUEBA', status: 'TRIALING', seatsPurchased: 10, priceCentsPerSeat: 0, trialEndsAt: '2026-12-31T12:00:00.000Z', currentPeriodEnd: null, note: null },
        { planCode: 'BASICO', status: 'ACTIVE', seatsPurchased: 25, priceCentsPerSeat: 100, trialEndsAt: null, currentPeriodEnd: '2027-12-31T12:00:00.000Z', note: 'Pagó por transferencia' },
      ),
      PLANS,
    );
    expect(lines).toEqual([
      { label: 'Plan', from: 'Prueba', to: 'Básico' },
      { label: 'Estado', from: 'En prueba', to: 'Al día' },
      { label: 'Puestos contratados', from: '10', to: '25' },
      { label: 'Precio por persona', from: '$0.00', to: '$1.00' },
      { label: 'Fin de la prueba', from: '31/12/2026', to: 'sin fecha' },
      { label: 'Vencimiento', from: 'sin fecha', to: '31/12/2027' },
      { label: 'Nota interna', from: 'sin nota', to: 'Pagó por transferencia' },
    ]);
  });

  it('guardar sin tocar nada no inventa cambios', () => {
    const same = { planCode: 'BASICO', status: 'ACTIVE', seatsPurchased: 25, priceCentsPerSeat: 100, trialEndsAt: null, currentPeriodEnd: null, note: 'igual' };
    expect(subscriptionChanges(entry({ ...same }, { ...same }), PLANS)).toEqual([]);
  });

  it('la misma fecha escrita de otra forma no cuenta como cambio, y una nota vacía es "sin nota"', () => {
    const lines = subscriptionChanges(
      entry({ planCode: 'BASICO', trialEndsAt: '2026-12-31T12:00:00.000Z', note: 'algo' }, { planCode: 'BASICO', trialEndsAt: '2026-12-31T12:00:00+00:00', note: '' }),
      PLANS,
    );
    expect(lines).toEqual([{ label: 'Nota interna', from: 'algo', to: 'sin nota' }]);
  });

  it('un plan que ya no está en el catálogo se enseña con su código, sin romperse', () => {
    expect(subscriptionChanges(entry(null, { planCode: 'VIEJO' }), PLANS)).toEqual([{ label: 'Plan', from: null, to: 'VIEJO' }]);
    expect(subscriptionChanges(entry(null, { planCode: 'VIEJO' }))).toEqual([{ label: 'Plan', from: null, to: 'VIEJO' }]);
  });

  it('cada acción que escribe el servidor tiene su titular en español', () => {
    for (const action of ['TRIAL_STARTED', 'PLAN_ASSIGNED', 'PLAN_CHANGED', 'SEATS_CHANGED', 'DATES_CHANGED', 'STATUS_CHANGED', 'NOTE_CHANGED', 'NO_CHANGES']) {
      expect(SUB_ACTION_LABEL[action]).toBeTruthy();
    }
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
