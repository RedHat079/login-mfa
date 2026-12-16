import { Controller, Get, UnauthorizedException } from '@nestjs/common';
import { CurrentSession, Portal } from '../auth/session.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ActiveSession } from '../sessions/sessions.service.js';
import { orgPermissionsOf, profileKind } from './profile.js';

// Sin @Public(): el guard global exige sesión AUTHENTICATED (contraseña + MFA). Común a las dos entradas.
@Controller('users')
@Portal('ANY')
export class UsersController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Quién soy y qué perfil tengo. Solo sirve para que la pantalla muestre lo que corresponde:
   * la autorización real se decide en el servidor en cada petición.
   */
  @Get('me')
  async me(@CurrentSession() session: ActiveSession) {
    // select: solo se devuelven estos campos; jamás el hash ni el secreto MFA.
    const user = await this.prisma.user.findUnique({
      where: { id: session.userId },
      select: {
        name: true,
        email: true,
        role: true,
        signupIntent: true,
        mfaEnabled: true,
        membership: { select: { role: true, noticeRevision: true, org: { select: { name: true, status: true, noticeRevision: true } } } },
      },
    });
    if (!user) throw new UnauthorizedException('No autenticado');

    const m = user.membership;
    const kind = profileKind(user.role, m?.role ?? null);
    // Invitaciones vigentes a su correo (solo para quien aún no tiene organización ni es del equipo).
    const pendingInvitations =
      kind === 'PERSONAL'
        ? await this.prisma.orgInvitation.count({
            where: { email: user.email.toLowerCase(), usedAt: null, revokedAt: null, expiresAt: { gt: new Date() }, org: { status: 'ACTIVE' } },
          })
        : 0;

    return {
      name: user.name,
      email: user.email,
      role: user.role,
      mfaEnabled: user.mfaEnabled,
      profile: {
        kind,
        portal: session.portal,
        signupIntent: user.signupIntent,
        pendingInvitations,
        org: m
          ? {
              name: m.org.name,
              status: m.org.status,
              role: m.role,
              permissions: orgPermissionsOf(m.role),
              noticeCurrent: m.noticeRevision === m.org.noticeRevision,
            }
          : null,
      },
    };
  }
}
