import { ownMetadata } from './account-data.service.js';

describe('ownMetadata (la copia no incluye datos de otras personas)', () => {
  it('quita identificadores y correos ajenos, deja el resto', () => {
    expect(ownMetadata({ targetUserId: 'x', emailHash: 'y', reason: 'no-permission', stage: 'MFA_PENDING' })).toEqual({ reason: 'no-permission', stage: 'MFA_PENDING' });
  });
  it('cualquier variante de "userId" o "email"', () => {
    expect(ownMetadata({ user_id: 1, requestedByUserId: 2, EMAIL: 3, invitedEmail: 4, ok: 5 })).toEqual({ ok: 5 });
  });
  it('si no queda nada, o no es un objeto, devuelve null', () => {
    expect(ownMetadata({ targetUserId: 'x' })).toBeNull();
    expect(ownMetadata(null)).toBeNull();
    expect(ownMetadata('texto')).toBeNull();
    expect(ownMetadata([1, 2])).toBeNull();
  });
});
