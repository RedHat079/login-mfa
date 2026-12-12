import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { tokenFromFragment } from './fragment-token';
import { AuthService } from './auth.service';

describe('AuthService (registro y verificación de correo)', () => {
  let http: HttpTestingController;
  let auth: AuthService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
  });

  afterEach(() => http.verify());

  it('registrarse NO deja la sesión en ninguna etapa: hay que abrir el enlace del correo', async () => {
    const done = auth.register('Ana', 'ana@test.local', 'una-clave-larga-123');
    http.expectOne('/api/auth/register').flush({ status: 'CHECK_EMAIL' }, { status: 202, statusText: 'Accepted' });
    await done;
    expect(auth.stage()).toBeNull();
  });

  it('el registro manda la intención (por defecto PERSONAL)', async () => {
    const a = auth.register('Ana', 'ana@test.local', 'una-clave-larga-123');
    const r1 = http.expectOne('/api/auth/register');
    expect(r1.request.body.intent).toBe('PERSONAL');
    r1.flush({ status: 'CHECK_EMAIL' });
    await a;
    const b = auth.register('Ana', 'ana@test.local', 'una-clave-larga-123', 'ORGANIZATION');
    const r2 = http.expectOne('/api/auth/register');
    expect(r2.request.body.intent).toBe('ORGANIZATION');
    r2.flush({ status: 'CHECK_EMAIL' });
    await b;
  });

  it('el login indica la entrada: miembros por defecto, equipo si se pide', async () => {
    const a = auth.login('a@test.local', 'x');
    const r1 = http.expectOne('/api/auth/login');
    expect(r1.request.body).toEqual({ email: 'a@test.local', password: 'x', portal: 'MEMBER' });
    r1.flush({ stage: 'MFA_PENDING' });
    await a;
    const b = auth.login('a@test.local', 'x', 'STAFF');
    const r2 = http.expectOne('/api/auth/login');
    expect(r2.request.body.portal).toBe('STAFF');
    r2.flush({ stage: 'MFA_PENDING' });
    await b;
  });

  it('el token de verificación va en el cuerpo del POST, no en la URL', async () => {
    const done = auth.verifyEmail('t'.repeat(43));
    const req = http.expectOne('/api/auth/verify-email');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ token: 't'.repeat(43) });
    expect(req.request.urlWithParams).not.toContain('ttt');
    req.flush({ verified: true });
    await done;
  });

  it('reenviar manda solo el correo', async () => {
    const done = auth.resendVerification('ana@test.local');
    const req = http.expectOne('/api/auth/resend-verification');
    expect(req.request.body).toEqual({ email: 'ana@test.local' });
    req.flush({ status: 'CHECK_EMAIL' }, { status: 202, statusText: 'Accepted' });
    await done;
  });
});

describe('AuthService (recuperación de contraseña)', () => {
  let http: HttpTestingController;
  let auth: AuthService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
  });

  afterEach(() => http.verify());

  it('"olvidé mi contraseña" manda solo el correo', async () => {
    const done = auth.forgotPassword('ana@test.local');
    const req = http.expectOne('/api/auth/forgot-password');
    expect(req.request.body).toEqual({ email: 'ana@test.local' });
    req.flush({ status: 'CHECK_EMAIL' }, { status: 202, statusText: 'Accepted' });
    await done;
  });

  it('restablecer manda token, contraseña y código en el cuerpo (nunca en la URL) y NO deja sesión', async () => {
    const done = auth.resetPassword('t'.repeat(43), 'clave-nueva-muy-larga-1', '123456');
    const req = http.expectOne('/api/auth/reset-password');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ token: 't'.repeat(43), newPassword: 'clave-nueva-muy-larga-1', code: '123456' });
    expect(req.request.urlWithParams).not.toMatch(/ttt|clave|123456/);
    req.flush({ reset: true });
    await done;
    expect(auth.stage()).toBeNull();
  });

  it('sin código (cuenta sin MFA) no envía el campo', async () => {
    const done = auth.resetPassword('t'.repeat(43), 'clave-nueva-muy-larga-1', '');
    const req = http.expectOne('/api/auth/reset-password');
    expect(req.request.body).not.toHaveProperty('code');
    req.flush({ reset: true, mfaSetupPending: true });
    expect(await done).toEqual({ mfaSetupPending: true });
  });
});

describe('tokenFromFragment', () => {
  const token = 'abcDEF123_-'.repeat(4);

  it('lee el token del fragmento', () => {
    expect(tokenFromFragment(`token=${token}`)).toBe(token);
  });

  it.each([null, '', 'token=', 'otro=valor', 'token=corto', `token=${'x'.repeat(300)}`, 'token=<script>alert(1)</script>aaaaaaaaaaaa'])(
    'rechaza %s',
    (fragment) => {
      expect(tokenFromFragment(fragment)).toBeNull();
    },
  );
});
