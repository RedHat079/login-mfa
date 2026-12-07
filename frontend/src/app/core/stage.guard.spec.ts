import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, Router, RouterStateSnapshot, UrlTree, provideRouter } from '@angular/router';
import { AuthService, Stage } from './auth.service';
import { homeRedirect, stageGuard } from './stage.guard';

function setup(stage: Stage) {
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: AuthService, useValue: { refresh: async () => stage } }],
  });
}

const route = {} as ActivatedRouteSnapshot;
const state = {} as RouterStateSnapshot;
const run = (guard: typeof homeRedirect) =>
  TestBed.runInInjectionContext(() => guard(route, state)) as Promise<boolean | UrlTree>;

describe('homeRedirect', () => {
  const cases: [Stage, string][] = [
    [null, '/login'],
    ['MFA_SETUP', '/mfa/setup'],
    ['MFA_PENDING', '/mfa/verify'],
    ['AUTHENTICATED', '/welcome'],
  ];

  for (const [stage, url] of cases) {
    it(`etapa ${stage} → ${url}`, async () => {
      setup(stage);
      const result = await run(homeRedirect);
      expect(TestBed.inject(Router).serializeUrl(result as UrlTree)).toBe(url);
    });
  }
});

describe('stageGuard', () => {
  it('deja pasar si la etapa está permitida', async () => {
    setup(null);
    expect(await run(stageGuard(null))).toBe(true);
  });

  it('redirige a la pantalla de su etapa si no está permitida', async () => {
    setup('MFA_SETUP');
    const result = await run(stageGuard('AUTHENTICATED'));
    expect(TestBed.inject(Router).serializeUrl(result as UrlTree)).toBe('/mfa/setup');
  });
});
