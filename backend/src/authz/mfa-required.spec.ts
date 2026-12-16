import { mfaRequired } from './mfa-required.js';

describe('mfaRequired', () => {
  it('opcional para cuentas personales y empleados', () => {
    expect(mfaRequired('USER')).toBe(false);
    expect(mfaRequired('USER', null)).toBe(false);
    expect(mfaRequired('USER', 'EMPLOYEE')).toBe(false);
  });
  it('obligatorio para quien administra una empresa o ve sus resultados', () => {
    for (const role of ['ORG_ADMIN', 'CAMPAIGN_MANAGER', 'REPORT_VIEWER']) expect(mfaRequired('USER', role)).toBe(true);
  });
  it('obligatorio para todo el equipo de la plataforma', () => {
    for (const role of ['SUPPORT', 'SECURITY_ADMIN', 'OWNER']) expect(mfaRequired(role)).toBe(true);
  });
});
