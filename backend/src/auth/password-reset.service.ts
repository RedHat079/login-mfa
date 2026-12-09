import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../audit/audit.service.js';
import type { User } from '../generated/prisma/client.js';
import { MailService } from '../mail/mail.service.js';
import { SecurityNotifier } from '../mail/security-notifier.service.js';
import { templates } from '../mail/templates.js';
import { MfaService } from '../mfa/mfa.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthService } from './auth.service.js';
import { EmailTokenService, MAX_TOKEN_ATTEMPTS } from './email-token.service.js';
import { LoginAttemptsService } from './login-attempts.service.js';

const INVALID_LINK = 'El enlace no es válido o ya venció. Pide uno nuevo.';

/**
 * Recuperación de contraseña.
 *
 * Tener el correo NO basta: con el MFA activo, restablecer exige además un código de la app o de
 * recuperación. Si bastara el correo, quien comprometa esa bandeja se saltaría el segundo factor, que
 * es justo lo que el MFA obligatorio evita. Costo asumido: quien pierde el celular Y los códigos de
 * recuperación no puede recuperar la cuenta por esta vía (queda como riesgo documentado).
 *
 * Restablecer NO inicia sesión: después hay que entrar con la contraseña nueva y el MFA, como siempre.
 */
@Injectable()
export class PasswordResetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: EmailTokenService,
    private readonly mfa: MfaService,
    private readonly auth: AuthService,
    private readonly attempts: LoginAttemptsService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly notifier: SecurityNotifier,
    private readonly config: ConfigService,
  ) {}

  /**
   * "Olvidé mi contraseña". Solo envía correo si la cuenta existe y está verificada; si no, no hace
   * nada y quien llama no puede saberlo (la respuesta HTTP es la misma, y de duración constante).
   */
  async request(email: string): Promise<void> {
    const user = await this.auth.findByEmail(email);
    if (!user?.emailVerifiedAt || user.disabledAt) return; // una cuenta desactivada no recupera nada

    const token = await this.tokens.issue(user.id, 'RESET_PASSWORD');
    if (!token) return; // tope de correos por hora alcanzado
    await this.audit.record({ type: 'PASSWORD_RESET_REQUESTED', outcome: 'SUCCESS', userId: user.id });
    const url = `${this.config.getOrThrow<string>('FRONTEND_ORIGIN')}/reset-password#token=${token}`;
    this.mail.queue(templates.passwordReset(user.email, user.name, url));
  }

  async reset(token: string, newPassword: string, code: string | undefined): Promise<{ mfaSetupPending: boolean }> {
    const row = await this.prisma.emailToken.findUnique({
      where: { tokenHash: EmailTokenService.hash(token) },
      include: { user: true },
    });
    // Mismo mensaje si el enlace no existe, es de otro tipo, ya se usó o venció.
    if (!row || row.purpose !== 'RESET_PASSWORD' || row.usedAt || row.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException(INVALID_LINK);
    }
    const user = row.user;
    if (!user.emailVerifiedAt || user.disabledAt) throw new BadRequestException(INVALID_LINK);

    await this.mfa.assertNotLocked(user);

    if (user.mfaEnabled) {
      if (!code) throw new BadRequestException('Escribe el código de tu app autenticadora o uno de recuperación');
      if (!(await this.checkSecondFactor(user, code))) await this.failSecondFactor(row.id, user.id);
    }

    // Reclamar el enlace es atómico: con dos peticiones simultáneas, solo una restablece.
    const { count } = await this.prisma.emailToken.updateMany({
      where: { id: row.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (count !== 1) throw new BadRequestException(INVALID_LINK);

    await this.auth.setPassword(user.id, newPassword);

    // Quien tenía la contraseña vieja (o una sesión) queda fuera: se cierran TODAS las sesiones, se
    // anulan otros enlaces pendientes y se levantan los bloqueos (el dueño acaba de demostrar quién es).
    await this.prisma.session.deleteMany({ where: { userId: user.id } });
    // Nada de lo "conocido" antes es de fiar: el próximo inicio de sesión de cada navegador volverá a avisar.
    await this.prisma.knownDevice.deleteMany({ where: { userId: user.id } });
    await this.tokens.invalidateAll(user.id, 'RESET_PASSWORD');
    await this.mfa.clearUserFailures(user.id);
    await this.attempts.reset(user.email);

    await this.audit.record({ type: 'PASSWORD_RESET', outcome: 'SUCCESS', userId: user.id, metadata: { secondFactor: user.mfaEnabled } });
    await this.notifier.notify(user.id, 'Se restableció la contraseña de tu cuenta y se cerraron todas tus sesiones');
    // Solo se dice DESPUÉS de demostrar que se controla el correo (el enlace), así que no revela nada a un extraño.
    return { mfaSetupPending: !user.mfaEnabled };
  }

  /** Un código de 6 dígitos es TOTP; cualquier otra cosa se toma como código de recuperación. */
  private async checkSecondFactor(user: User, rawCode: string): Promise<boolean> {
    const code = rawCode.replace(/\s/g, '');
    return /^\d{6}$/.test(code) ? this.mfa.consumeTotp(user, code) : this.mfa.consumeRecoveryCode(user.id, code);
  }

  /** Cuenta el fallo en el enlace y en la cuenta; siempre lanza. */
  private async failSecondFactor(tokenId: string, userId: string): Promise<never> {
    const tokenAttempts = await this.tokens.registerFailure(tokenId);
    const accountLocked = await this.mfa.registerUserFailure(userId);

    await this.audit.record({ type: 'MFA_FAILURE', outcome: 'FAILURE', userId, metadata: { method: 'reset', tokenAttempts } });
    if (accountLocked) await this.audit.record({ type: 'MFA_LOCKED', outcome: 'FAILURE', userId, metadata: { duringLock: false } });

    if (accountLocked || tokenAttempts >= MAX_TOKEN_ATTEMPTS) {
      throw new UnauthorizedException('Demasiados intentos. Pide un enlace nuevo.');
    }
    throw new UnauthorizedException('Código inválido');
  }
}
