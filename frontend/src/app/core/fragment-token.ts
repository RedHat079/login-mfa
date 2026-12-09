/**
 * Los enlaces de los correos llevan el token en el fragmento de la URL (#token=...): el navegador no lo
 * envía al servidor ni a los logs de nginx. Devuelve null si no hay un token con aspecto válido.
 */
export function tokenFromFragment(fragment: string | null): string | null {
  const token = new URLSearchParams(fragment ?? '').get('token');
  return token && /^[\w-]{20,200}$/.test(token) ? token : null;
}
