import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { CampaignService, canApprove, canCancel, canPause, canResume, startIso, type CampaignStatus } from './campaign.service';

describe('CampaignService', () => {
  let http: HttpTestingController;
  let service: CampaignService;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(CampaignService);
  });
  afterEach(() => http.verify());

  it('crea y lista con las rutas de la organización', async () => {
    const created = service.create({ name: 'Prueba', templateId: 'password-expiry', windowHours: 2 });
    const post = http.expectOne('/api/org/simulations/campaigns');
    expect(post.request.method).toBe('POST');
    expect(post.request.body).toEqual({ name: 'Prueba', templateId: 'password-expiry', windowHours: 2 });
    post.flush({ id: 'x' });
    expect(await created).toEqual({ id: 'x' });

    const listed = service.list();
    http.expectOne('/api/org/simulations/campaigns').flush([]);
    expect(await listed).toEqual([]);
  });

  it.each([
    ['approve', 'approve'],
    ['cancel', 'cancel'],
    ['pause', 'pause'],
    ['resume', 'resume'],
  ] as const)('%s hace POST a la acción y codifica el identificador', async (method, path) => {
    const p = service[method]('a/b');
    const req = http.expectOne(`/api/org/simulations/campaigns/a%2Fb/${path}`);
    expect(req.request.method).toBe('POST');
    req.flush(null);
    await p;
  });

  it('freno de emergencia y resultados', async () => {
    const stop = service.emergencyStop();
    http.expectOne('/api/org/simulations/campaigns/emergency-stop').flush({ paused: 2 });
    expect(await stop).toEqual({ paused: 2 });
    const res = service.results('id1');
    const req = http.expectOne('/api/org/simulations/campaigns/id1/results');
    expect(req.request.method).toBe('GET');
    req.flush({});
    await res;
  });

  it('visit primero hace un GET a la API (cookie CSRF) y después el POST con el enlace codificado', async () => {
    const p = service.visit('click', 'ab/cd');
    http.expectOne('/api/health').flush({});
    await Promise.resolve();
    await Promise.resolve();
    const req = http.expectOne('/api/sim/click/ab%2Fcd');
    expect(req.request.method).toBe('POST');
    req.flush({ kind: 'click', orgName: 'X', title: null, category: null, flags: [], lessonId: 'phishing-basics' });
    expect((await p).kind).toBe('click');
  });
});

describe('estados de una campaña', () => {
  const all: CampaignStatus[] = ['PENDING_APPROVAL', 'APPROVED', 'PAUSED', 'COMPLETED', 'CANCELLED'];
  it('pausar solo en marcha, reanudar solo en pausa', () => {
    expect(all.filter(canPause)).toEqual(['APPROVED']);
    expect(all.filter(canResume)).toEqual(['PAUSED']);
  });
  it('cancelar solo mientras está abierta', () => {
    expect(all.filter(canCancel)).toEqual(['PENDING_APPROVAL', 'APPROVED', 'PAUSED']);
  });
  it('aprobar: pendiente y que no la haya preparado yo', () => {
    expect(canApprove({ status: 'PENDING_APPROVAL', createdByMe: false })).toBe(true);
    expect(canApprove({ status: 'PENDING_APPROVAL', createdByMe: true })).toBe(false);
    expect(canApprove({ status: 'APPROVED', createdByMe: false })).toBe(false);
  });
});

describe('startIso', () => {
  it('vacío es empezar ya; una fecha válida pasa a ISO; basura es null', () => {
    expect(startIso('')).toBeUndefined();
    expect(startIso('2027-01-31T09:30')).toMatch(/^2027-01-3\dT\d\d:30:00\.000Z$/);
    expect(startIso('no es fecha')).toBeNull();
  });
});
