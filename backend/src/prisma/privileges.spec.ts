import { privilegeProblems, type RoleAttributes } from './privileges.js';

const safe: RoleAttributes = { rolname: 'loginmfa_app', rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false, rolreplication: false };

describe('privilegeProblems', () => {
  it('un rol sin atributos peligrosos no tiene problemas', () => {
    expect(privilegeProblems(safe)).toEqual([]);
  });

  it.each([
    ['rolsuper', 'es superusuario'],
    ['rolcreaterole', 'puede crear roles'],
    ['rolcreatedb', 'puede crear bases de datos'],
    ['rolbypassrls', 'se salta la seguridad por filas'],
    ['rolreplication', 'puede replicar toda la base'],
  ] as const)('%s se detecta', (attribute, message) => {
    expect(privilegeProblems({ ...safe, [attribute]: true })).toEqual([message]);
  });

  it('acumula varios problemas', () => {
    expect(privilegeProblems({ ...safe, rolsuper: true, rolcreatedb: true })).toHaveLength(2);
  });
});
