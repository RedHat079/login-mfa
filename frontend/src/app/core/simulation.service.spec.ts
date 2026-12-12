import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { DIFFICULTY_LABEL, PLACE_LABEL, SimulationService } from './simulation.service';

describe('SimulationService', () => {
  let http: HttpTestingController;
  let service: SimulationService;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(SimulationService);
  });
  afterEach(() => http.verify());

  it('pide el catálogo por GET', async () => {
    const p = service.templates();
    const req = http.expectOne('/api/org/simulations/templates');
    expect(req.request.method).toBe('GET');
    req.flush([]);
    expect(await p).toEqual([]);
  });

  it('la vista previa codifica el identificador', async () => {
    const p = service.preview('a/b c');
    const req = http.expectOne('/api/org/simulations/templates/a%2Fb%20c');
    expect(req.request.method).toBe('GET');
    req.flush({});
    await p;
  });

  it('hay etiqueta para cada dificultad y para cada lugar de señal', () => {
    expect(Object.keys(DIFFICULTY_LABEL)).toEqual(['1', '2', '3']);
    expect(Object.keys(PLACE_LABEL).sort()).toEqual(['body', 'link', 'sender', 'subject']);
  });
});
