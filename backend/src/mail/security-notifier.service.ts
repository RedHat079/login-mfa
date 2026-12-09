import { Injectable } from '@nestjs/common';
import { currentRequestContext } from '../audit/request-context.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MailService } from './mail.service.js';
import { templates } from './templates.js';

/**
 * Avisa por correo al dueño de la cuenta cuando cambia algo de su seguridad. Es la defensa para el caso
 * en que alguien ya está dentro: el dueño se entera aunque el atacante haya cerrado sus sesiones.
 */
@Injectable()
export class SecurityNotifier {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  async notify(userId: string, what: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true, name: true } });
    if (!user) return;
    const { ip, userAgent } = currentRequestContext();
    this.mail.queue(templates.securityNotice(user.email, user.name, what, new Date(), ip, userAgent?.slice(0, 120)));
  }
}
