export type RoleAttributes = { rolname: string; rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean; rolbypassrls: boolean; rolreplication: boolean };

/**
 * Atributos peligrosos del rol con el que se conecta la aplicación. Una aplicación web nunca debe poder
 * crear roles ni bases de datos, saltarse la seguridad por filas ni ser superusuario: si alguien lograra
 * inyectar SQL, heredaría exactamente esto. Devuelve la lista de problemas (vacía si todo está bien).
 */
export function privilegeProblems(role: RoleAttributes): string[] {
  const problems: string[] = [];
  if (role.rolsuper) problems.push('es superusuario');
  if (role.rolcreaterole) problems.push('puede crear roles');
  if (role.rolcreatedb) problems.push('puede crear bases de datos');
  if (role.rolbypassrls) problems.push('se salta la seguridad por filas');
  if (role.rolreplication) problems.push('puede replicar toda la base');
  return problems;
}
