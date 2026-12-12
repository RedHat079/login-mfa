import type { PrismaClient } from '../generated/prisma/client.js';
import { ROLES, type Role } from './policy.js';

type Db = Pick<PrismaClient, 'user' | 'auditEvent' | 'membership' | 'session'>;

/**
 * Concede un rol DESDE EL SERVIDOR (línea de comandos). Es la única forma de crear un OWNER: la API no
 * puede, así que comprometer una cuenta de administrador nunca sirve para fabricar propietarios.
 * Quien ejecuta esto ya tiene acceso al servidor, que es el nivel de confianza que exige un OWNER.
 */
export async function grantRole(db: Db, rawEmail: string, role: string): Promise<{ email: string; from: Role; to: Role }> {
  if (!(ROLES as readonly string[]).includes(role)) throw new Error(`Rol desconocido: ${role}. Roles: ${ROLES.join(', ')}`);
  const to = role as Role;
  const email = rawEmail.trim().toLowerCase();

  const user = await db.user.findUnique({ where: { email } });
  if (!user) throw new Error(`No existe ninguna cuenta con el correo ${email}`);

  // Un rol de administración exige una cuenta sana: verificada, con MFA y no desactivada.
  if (to !== 'USER') {
    if (!user.emailVerifiedAt) throw new Error('La cuenta no ha verificado su correo');
    if (!user.mfaEnabled) throw new Error('La cuenta no tiene el MFA activado: debe configurarlo antes de recibir un rol de administración');
    if (user.disabledAt) throw new Error('La cuenta está desactivada');
    // Separación de funciones: quien aprueba y suspende empresas no puede ser parte de una.
    if ((await db.membership.count({ where: { userId: user.id } })) > 0) {
      throw new Error('La cuenta pertenece a una organización: debe salir de ella antes de recibir un rol de la plataforma');
    }
  }

  await db.user.update({ where: { id: user.id }, data: { role: to } });
  // Sus sesiones abiertas eran de la otra entrada: ya no valen (lo comprueba cada petición) y aquí se borran.
  if (to !== user.role) await db.session.deleteMany({ where: { userId: user.id } });
  // Sin actor (userId nulo): lo hizo el operador del servidor, no un usuario de la aplicación.
  await db.auditEvent.create({
    data: { type: 'ROLE_CHANGED', outcome: 'SUCCESS', metadata: { targetUserId: user.id, from: user.role, to, via: 'cli' } },
  });
  return { email, from: user.role, to };
}
