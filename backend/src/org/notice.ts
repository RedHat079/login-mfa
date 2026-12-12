/**
 * Aviso que ve y acepta cada persona al unirse a una organización. Es la descripción exacta de lo que el
 * sistema hace. Si cambia lo que se registra (por ejemplo, la visibilidad de los resultados), sube la
 * "revisión" de la organización y todos deben volver a aceptarlo. El texto definitivo conviene que lo
 * revise una persona con formación legal (ver docs/formacion-phishing.md, sección 9).
 */
export function orgNotice(orgName: string, visibility: 'AGGREGATE' | 'NAMED'): string[] {
  return [
    `${orgName} realiza entrenamiento contra el phishing.`,
    'Puede enviarte correos de simulación a esta dirección y registrar si los abres, haces clic o los reportas.',
    'Nunca se guardan las contraseñas ni los datos que escribas en una simulación.',
    visibility === 'NAMED'
      ? 'Tu organización verá los resultados con tu nombre.'
      : 'Tu organización verá solo totales agregados, sin tu nombre.',
    'Puedes salir de la organización cuando quieras desde Mi organización.',
  ];
}
