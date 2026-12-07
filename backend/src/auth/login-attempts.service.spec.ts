import { LoginAttemptsService } from './login-attempts.service.js';

describe('LoginAttemptsService', () => {
  let service: LoginAttemptsService;

  beforeEach(() => {
    vi.useFakeTimers();
    service = new LoginAttemptsService();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const fail = (email: string, times: number) => {
    for (let i = 0; i < times; i++) service.registerFailure(email);
  };

  it('4 fallos todavía permiten intentar; el 5.º bloquea 15 minutos', () => {
    fail('a@test.local', 4);
    expect(service.blockedFor('a@test.local')).toBe(0);
    fail('a@test.local', 1);
    expect(service.blockedFor('a@test.local')).toBe(15 * 60_000);
  });

  it('el bloqueo expira solo', () => {
    fail('a@test.local', 5);
    vi.advanceTimersByTime(15 * 60_000);
    expect(service.blockedFor('a@test.local')).toBe(0);
  });

  it('un login correcto borra los fallos', () => {
    fail('a@test.local', 4);
    service.reset('a@test.local');
    fail('a@test.local', 4);
    expect(service.blockedFor('a@test.local')).toBe(0);
  });

  it('cada cuenta tiene su propio contador', () => {
    fail('a@test.local', 5);
    expect(service.blockedFor('b@test.local')).toBe(0);
  });
});
