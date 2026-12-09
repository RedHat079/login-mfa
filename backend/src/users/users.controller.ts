import { Controller, Get, UnauthorizedException } from '@nestjs/common';
import { CurrentSession } from '../auth/session.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ActiveSession } from '../sessions/sessions.service.js';

// Sin @Public(): el guard global exige sesión AUTHENTICATED (contraseña + MFA).
@Controller('users')
export class UsersController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('me')
  async me(@CurrentSession() session: ActiveSession) {
    // select: solo se devuelven estos campos; jamás el hash ni el secreto MFA.
    // El rol es solo para que la pantalla muestre u oculte opciones: la autorización real está en el servidor.
    const user = await this.prisma.user.findUnique({
      where: { id: session.userId },
      select: { name: true, email: true, role: true },
    });
    if (!user) throw new UnauthorizedException('No autenticado');
    return user;
  }
}
