/** Descarga los códigos de recuperación como .txt (se genera en el navegador, no pasa por el servidor). */
export function downloadRecoveryCodes(codes: string[]): void {
  const text = ['Simulacro 507: códigos de recuperación', '', ...codes].join('\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: 'simulacro507-codigos-recuperacion.txt' });
  a.click();
  URL.revokeObjectURL(url);
}

/** Descarga un objeto como archivo .json (se genera en el navegador a partir de lo que ya llegó del servidor). */
export function downloadJson(data: unknown, filename: string): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  URL.revokeObjectURL(url);
}
