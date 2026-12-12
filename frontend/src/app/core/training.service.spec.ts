import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TrainingService, endOfDayIso } from './training.service';

describe('endOfDayIso', () => {
  it('convierte una fecha en el final de ese día', () => {
    const iso = endOfDayIso('2030-05-20')!;
    const d = new Date(iso);
    expect([d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2030, 5, 20, 23, 59]);
  });
  it('vacío o mal formado: undefined', () => {
    for (const bad of ['', '20/05/2030', 'mañana', '2030-13-45']) expect(endOfDayIso(bad)).toBeUndefined();
  });
});

describe('TrainingService', () => {
  let http: HttpTestingController;
  let service: TrainingService;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(TrainingService);
  });
  afterEach(() => http.verify());

  it('pide la biblioteca por GET', async () => {
    const p = service.lessons();
    const req = http.expectOne('/api/training/lessons');
    expect(req.request.method).toBe('GET');
    req.flush([]);
    expect(await p).toEqual([]);
  });

  it('el cuestionario manda solo la lista de respuestas, y el id va codificado', async () => {
    const p = service.submit('a b', [0, 1]);
    const req = http.expectOne('/api/training/lessons/a%20b/quiz');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ answers: [0, 1] });
    req.flush({});
    await p;
  });

  it('asignar manda la fecha solo si hay', async () => {
    const a = service.assign('x');
    const first = http.expectOne('/api/org/training/assign');
    expect(first.request.body).toEqual({ lessonId: 'x' });
    first.flush(null);
    await a;
    const b = service.assign('x', '2030-01-01T00:00:00.000Z');
    const req = http.expectOne('/api/org/training/assign');
    expect(req.request.body).toEqual({ lessonId: 'x', dueAt: '2030-01-01T00:00:00.000Z' });
    req.flush(null);
    await b;
  });

  it('desasignar usa DELETE y el reporte GET', async () => {
    const d = service.unassign('x');
    const del = http.expectOne('/api/org/training/assign/x');
    expect(del.request.method).toBe('DELETE');
    del.flush(null);
    await d;
    const r = service.report();
    const get = http.expectOne('/api/org/training/report');
    expect(get.request.method).toBe('GET');
    get.flush({});
    await r;
  });
});
