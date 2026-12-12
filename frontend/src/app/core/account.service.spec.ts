import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AccountService, describeDevice } from './account.service';

describe('AccountService.changePassword', () => {
  let http: HttpTestingController;
  let service: AccountService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(AccountService);
  });

  afterEach(() => http.verify());

  it('envía las dos contraseñas por POST (no por la URL) y devuelve las sesiones cerradas', async () => {
    const result = service.changePassword('actual-actual-1', 'nueva-nueva-nueva-2');
    const req = http.expectOne('/api/account/password');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ currentPassword: 'actual-actual-1', newPassword: 'nueva-nueva-nueva-2' });
    expect(req.request.urlWithParams).not.toContain('nueva');
    req.flush({ closedSessions: 3 });
    expect(await result).toEqual({ closedSessions: 3 });
  });
});

describe('AccountService: dispositivos conocidos', () => {
  let http: HttpTestingController;
  let service: AccountService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(AccountService);
  });

  afterEach(() => http.verify());

  it('descargar mis datos es un GET; eliminar la cuenta manda la palabra de confirmación por POST', async () => {
    const e = service.exportData();
    const r1 = http.expectOne('/api/account/export');
    expect(r1.request.method).toBe('GET');
    r1.flush({ generatedAt: '2030-01-01T00:00:00.000Z' });
    expect((await e).generatedAt).toBe('2030-01-01T00:00:00.000Z');
    const d = service.deleteAccount('ELIMINAR');
    const r2 = http.expectOne('/api/account/delete');
    expect(r2.request.method).toBe('POST');
    expect(r2.request.body).toEqual({ confirm: 'ELIMINAR' });
    r2.flush(null);
    await d;
  });

  it('olvidar uno hace DELETE al id, codificado', async () => {
    const done = service.forgetDevice('a/b c');
    const req = http.expectOne('/api/account/devices/a%2Fb%20c');
    expect(req.request.method).toBe('DELETE');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await done;
  });

  it('olvidar los demás hace POST y devuelve cuántos', async () => {
    const result = service.forgetOtherDevices();
    const req = http.expectOne('/api/account/devices/forget-others');
    expect(req.request.method).toBe('POST');
    req.flush({ forgotten: 2 });
    expect(await result).toEqual({ forgotten: 2 });
  });
});

describe('describeDevice', () => {
  it.each([
    ['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'Firefox · Linux'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0', 'Edge · Windows'],
    ['Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36', 'Chrome · Android'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', 'Safari · iOS'],
    ['curl/8.5.0', 'curl'],
    [null, 'Dispositivo desconocido'],
  ])('%s → %s', (ua, expected) => {
    expect(describeDevice(ua)).toBe(expected);
  });
});
