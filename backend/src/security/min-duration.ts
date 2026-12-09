/**
 * Hace que una operación tarde AL MENOS `ms`, pase lo que pase por dentro.
 *
 * Sirve para endpoints que responden igual exista o no la cuenta ("olvidé mi contraseña", reenviar
 * verificación): si buscar una cuenta real tarda unos milisegundos más que no encontrarla (consultas,
 * escrituras), esa diferencia delata qué correos existen. Rellenando hasta un mínimo fijo, los dos
 * casos tardan lo mismo. (El registro no lo necesita: el hash argon2 domina su tiempo.)
 */
export async function withMinDuration<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await fn();
  } finally {
    const rest = ms - (performance.now() - start);
    if (rest > 0) await new Promise((resolve) => setTimeout(resolve, rest));
  }
}
