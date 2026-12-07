/** Descarga los códigos de recuperación como .txt (se genera en el navegador, no pasa por el servidor). */
export function downloadRecoveryCodes(codes: string[]): void {
  const text = ['Login MFA: códigos de recuperación', '', ...codes].join('\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: 'login-mfa-codigos-recuperacion.txt' });
  a.click();
  URL.revokeObjectURL(url);
}
