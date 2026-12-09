import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, type Transporter } from 'nodemailer';

export type MailMessage = { to: string; subject: string; text: string; html: string };

/**
 * Envío de correo por SMTP. En desarrollo apunta a Mailpit (nada sale de tu máquina);
 * en producción basta con cambiar las variables SMTP_* para usar un proveedor real.
 *
 * Los correos se envían EN SEGUNDO PLANO (queue): la respuesta HTTP no espera al servidor de correo.
 * Así el registro tarda lo mismo exista o no el correo (no se puede distinguir por el tiempo)
 * y una caída del servidor de correo no tumba el login. Si el envío falla queda en el log.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transport: Transporter;
  private readonly from: string;

  constructor(config: ConfigService) {
    const user = config.get<string>('SMTP_USER');
    this.from = config.getOrThrow<string>('MAIL_FROM');
    this.transport = createTransport({
      host: config.getOrThrow<string>('SMTP_HOST'),
      port: Number(config.getOrThrow<string>('SMTP_PORT')),
      // Con credenciales (proveedor real) se EXIGE TLS: nunca se mandan por un canal sin cifrar.
      requireTLS: !!user,
      auth: user ? { user, pass: config.getOrThrow<string>('SMTP_PASS') } : undefined,
      connectionTimeout: 10_000,
      socketTimeout: 15_000,
    });
  }

  queue(message: MailMessage): void {
    void this.transport
      .sendMail({ from: this.from, ...message })
      .catch((error: unknown) =>
        // Sin el destinatario ni el contenido en el log: el enlace del correo es un secreto.
        this.logger.error(`No se pudo enviar el correo "${message.subject}"`, error instanceof Error ? error.message : String(error)),
      );
  }
}
