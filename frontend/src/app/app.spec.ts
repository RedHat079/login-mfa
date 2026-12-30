import { layoutFor } from './app';

describe('layoutFor (marco visual según la ruta)', () => {
  it('las pantallas de entrada usan el panel de marca', () => {
    for (const url of ['/login', '/staff/login', '/register', '/forgot-password', '/reset-password?token=abc', '/verify-email#x', '/mfa/setup', '/mfa/verify']) {
      expect(layoutFor(url), url).toBe('auth');
    }
  });

  it('los enlaces públicos de simulación van sin menús', () => {
    expect(layoutFor('/s/abc123')).toBe('plain');
    expect(layoutFor('/r/abc123?x=1')).toBe('plain');
  });

  it('el resto (ya con sesión) usa la barra superior', () => {
    for (const url of ['/welcome', '/org', '/org/manage', '/admin/orgs', '/settings/security', '/training/1']) {
      expect(layoutFor(url), url).toBe('app');
    }
  });

  it('no confunde rutas que solo se parecen', () => {
    expect(layoutFor('/settings/login')).toBe('app');
    expect(layoutFor('/mfafoo')).toBe('app');
    expect(layoutFor('/sobre')).toBe('app');
  });
});
