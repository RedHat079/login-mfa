import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuditService } from '../audit/audit.service.js';
import { SessionPortal, SessionStage } from '../generated/prisma/enums.js';
import type { User } from '../generated/prisma/client.js';
import { MailService } from '../mail/mail.service.js';
import { templates } from '../mail/templates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CsrfService } from '../csrf/csrf.service.js';
import { clearSessionCookie, readSessionToken, setSessionCookie } from '../sessions/session-cookie.js';
import { mfaRequired } from '../authz/mfa-required.js';
import { readDeviceToken, setDeviceCookie } from '../sessions/device-cookie.js';
import { DevicesService } from '../sessions/devices.service.js';
import { ClientInfo, SessionsService } from '../sessions/sessions.service.js';
import { RATE_LIMITS } from '../security/rate-limits.js';
import { AuthService } from './auth.service.js';
import { LoginAttemptsService } from './login-attempts.service.js';
import { EmailTokenService } from './email-token.service.js';
import { EmailDto, LoginDto, RegisterDto, ResetPasswordDto, VerifyEmailDto } from './dto/auth.dto.js';
import { PasswordResetService } from './password-reset.service.js';
import { withMinDuration } from '../security/min-duration.js';
import { Public } from './session.guard.js';

/** Duración mínima de los endpoints que responden igual exista o no la cuenta. */
const CONSTANT_TIME_MS = 300;

/** Respuesta única para registro y reenvío: no depende de si el correo existe. */
const CHECK_EMAIL = { status: 'CHECK_EMAIL' } as const;

const clientInfo = (req: Request): ClientInfo => ({ ip: req.ip, userAgent: req.get('user-agent') });

@Controller('auth')
@Public()
export class AuthController {
  constructor(
    private readonly devices: DevicesService,
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
    private readonly csrf: CsrfService,
    private readonly attempts: LoginAttemptsService,
    private readonly audit: AuditService,
    private readonly verification: EmailTokenService,
    private readonly mail: MailService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  /** En qué etapa está el navegador. El frontend lo usa para decidir qué pantalla mostrar. */
  @Get('session')
  async session(@Req() req: Request) {
    const session = await this.sessions.validate(readSessionToken(req));
    return { stage: session?.stage ?? null, portal: session?.portal ?? null };
  }

  /**
   * Registro. Responde SIEMPRE lo mismo (202 "revisa tu correo"), exista o no el correo, y no inicia
   * sesión: hay que abrir el enlace del correo primero. Quien averigua si el correo ya tenía cuenta es
   * su dueño, por el mensaje que recibe; un desconocido no puede enumerar cuentas.
   */
  @Post('register')
  @HttpCode(202)
  @Throttle({ default: RATE_LIMITS.register })
  async register(@Body() dto: RegisterDto) {
    const { outcome, user } = await this.auth.register(dto);
    if (outcome === 'exists') {
      await this.noticeExistingAccount(user);
    } else {
      await this.audit.record({ type: 'REGISTER', outcome: 'SUCCESS', userId: user.id, metadata: { reregistered: outcome === 'reregistered' } });
      await this.sendVerification(user);
    }
    return CHECK_EMAIL;
  }

  /** Abrir el enlace del correo (el frontend lo envía por POST: los escáneres de enlaces no lo consumen). */
  @Post('verify-email')
  @HttpCode(200)
  @Throttle({ default: RATE_LIMITS.code })
  async verifyEmail(@Body() dto: VerifyEmailDto) {
    const userId = await this.verification.verify(dto.token);
    if (!userId) throw new BadRequestException('El enlace no es válido o ya venció. Pide uno nuevo.');
    await this.audit.record({ type: 'EMAIL_VERIFIED', outcome: 'SUCCESS', userId });
    return { verified: true };
  }

  /** Pedir otro correo de verificación. Responde siempre igual: no revela si el correo tiene cuenta. */
  @Post('resend-verification')
  @HttpCode(202)
  @Throttle({ default: RATE_LIMITS.register })
  async resendVerification(@Body() dto: EmailDto) {
    await withMinDuration(CONSTANT_TIME_MS, async () => {
      const user = await this.auth.findByEmail(dto.email);
      if (user && !user.emailVerifiedAt) await this.sendVerification(user);
    });
    return CHECK_EMAIL;
  }

  /**
   * "Olvidé mi contraseña". Responde SIEMPRE lo mismo y tarda un tiempo fijo, exista o no la cuenta:
   * no sirve para averiguar qué correos están registrados. El correo solo llega al dueño.
   */
  @Post('forgot-password')
  @HttpCode(202)
  @Throttle({ default: RATE_LIMITS.register })
  async forgotPassword(@Body() dto: EmailDto) {
    await withMinDuration(CONSTANT_TIME_MS, () => this.passwordReset.request(dto.email));
    return CHECK_EMAIL;
  }

  /**
   * Restablecer con el enlace del correo. Con MFA activo exige además un código (app o recuperación).
   * No inicia sesión: después se entra con la contraseña nueva y el MFA, como siempre.
   */
  @Post('reset-password')
  @HttpCode(200)
  @Throttle({ default: RATE_LIMITS.code })
  async resetPassword(@Body() dto: ResetPasswordDto) {
    const { mfaSetupPending } = await this.passwordReset.reset(dto.token, dto.newPassword, dto.code);
    return { reset: true, mfaSetupPending };
  }

  @Post('login')
  @HttpCode(200)
  @Throttle({ default: RATE_LIMITS.login })
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const waitMs = await this.attempts.blockedFor(dto.email);
    if (waitMs > 0) {
      const minutes = Math.ceil(waitMs / 60_000);
      await this.audit.record({
        type: 'LOGIN_BLOCKED',
        outcome: 'FAILURE',
        metadata: { emailHash: AuditService.emailHash(dto.email) },
      });
      res.setHeader('Retry-After', Math.ceil(waitMs / 1000));
      throw new HttpException(
        `Demasiados intentos fallidos para esta cuenta. Inténtalo en ${minutes} min.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const user = await this.auth.validateCredentials(dto.email, dto.password);
    const portal = dto.portal ?? 'MEMBER';
    // Cada mundo por su puerta: el equipo de la plataforma entra por la suya y el resto por la de miembros.
    // La puerta equivocada se trata EXACTAMENTE como una contraseña mala (mismo mensaje y mismo contador):
    // ni siquiera con la contraseña correcta se puede averiguar si una cuenta es del equipo.
    const wrongPortal = !!user && (user.role !== 'USER') !== (portal === 'STAFF');
    if (!user || wrongPortal) {
      await this.attempts.registerFailure(dto.email);
      // El correo va con hash: sirve para ver ataques a una misma cuenta sin guardar correos ajenos.
      // El motivo real queda solo en el registro interno.
      await this.audit.record({
        type: 'LOGIN_FAILURE',
        outcome: 'FAILURE',
        ...(user && { userId: user.id }),
        metadata: wrongPortal ? { reason: 'wrong_portal', portal } : { emailHash: AuditService.emailHash(dto.email) },
      });
      // Mismo mensaje si el correo no existe, la contraseña es incorrecta o la puerta no es la suya.
      throw new UnauthorizedException('Credenciales inválidas');
    }
    await this.attempts.reset(dto.email);

    // Contraseña correcta pero la cuenta fue desactivada por un administrador.
    if (user.disabledAt) {
      await this.audit.record({ type: 'LOGIN_FAILURE', outcome: 'FAILURE', userId: user.id, metadata: { reason: 'account_disabled' } });
      throw new ForbiddenException({ message: 'Esta cuenta está desactivada. Contacta con soporte.', code: 'ACCOUNT_DISABLED' });
    }

    // Contraseña correcta pero el correo sin verificar: aún no hay cuenta utilizable. Esto solo se
    // revela a quien ya conoce la contraseña, así que no permite enumerar cuentas.
    if (!user.emailVerifiedAt) {
      await this.audit.record({ type: 'LOGIN_FAILURE', outcome: 'FAILURE', userId: user.id, metadata: { reason: 'email_not_verified' } });
      throw new ForbiddenException({ message: 'Confirma tu correo para poder entrar. Revisa tu bandeja.', code: 'EMAIL_NOT_VERIFIED' });
    }

    // Con MFA activo falta el código. Sin MFA se entra, salvo que la cuenta esté obligada a tenerlo.
    // Quien está de baja en su empresa no administra nada: no se le exige MFA por un rol que no puede ejercer.
    const membership = await this.prisma.membership.findUnique({ where: { userId: user.id }, select: { role: true, archivedAt: true } });
    const stage = user.mfaEnabled
      ? SessionStage.MFA_PENDING
      : mfaRequired(user.role, membership?.archivedAt ? undefined : membership?.role)
        ? SessionStage.MFA_SETUP
        : SessionStage.AUTHENTICATED;
    await this.startSession(req, res, user.id, stage, portal);
    if (stage === SessionStage.AUTHENTICATED) {
      // Sin segundo factor, el aviso de navegador nuevo es la única señal de un acceso ajeno.
      const client = { ip: req.ip, userAgent: req.get('user-agent') };
      // El primer acceso de la cuenta no avisa: no hay nada anterior con lo que comparar.
      const firstLogin = (await this.prisma.auditEvent.count({ where: { userId: user.id, type: 'LOGIN_PASSWORD_OK' } })) === 0;
      const check = firstLogin ? ({ alert: false } as const) : ({ alert: true, via: 'password' } as const);
      setDeviceCookie(res, await this.devices.onLogin(user.id, readDeviceToken(req), client, check));
    }
    await this.audit.record({ type: 'LOGIN_PASSWORD_OK', outcome: 'SUCCESS', userId: user.id, metadata: { stage, portal } });
    return { stage };
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = readSessionToken(req);
    const session = await this.sessions.validate(token);
    await this.sessions.destroy(token); // se borra en el servidor, no solo la cookie
    if (session) await this.audit.record({ type: 'LOGOUT', outcome: 'SUCCESS', userId: session.userId });
    clearSessionCookie(res);
  }

  private async sendVerification(user: User): Promise<void> {
    const token = await this.verification.issue(user.id, 'VERIFY_EMAIL');
    if (!token) return; // tope de correos por hora alcanzado: se calla, la respuesta no cambia
    const url = `${this.config.getOrThrow<string>('FRONTEND_ORIGIN')}/verify-email#token=${token}`;
    this.mail.queue(templates.verifyEmail(user.email, user.name, url));
  }

  /** Alguien intentó registrar un correo con cuenta: se avisa a su dueño (máximo 3 avisos por hora). */
  private async noticeExistingAccount(user: User): Promise<void> {
    const recent = await this.prisma.auditEvent.count({
      where: { userId: user.id, type: 'REGISTER_EXISTING_EMAIL', createdAt: { gt: new Date(Date.now() - 60 * 60_000) } },
    });
    await this.audit.record({ type: 'REGISTER_EXISTING_EMAIL', outcome: 'FAILURE', userId: user.id });
    if (recent >= 3) return;
    const loginUrl = `${this.config.getOrThrow<string>('FRONTEND_ORIGIN')}/login`;
    this.mail.queue(templates.accountAlreadyExists(user.email, user.name, loginUrl));
  }

  /** Sesión nueva (token nuevo) y token CSRF nuevo cada vez que cambia el nivel de acceso. */
  private async startSession(req: Request, res: Response, userId: string, stage: SessionStage, portal: SessionPortal) {
    const token = await this.sessions.replace(readSessionToken(req), userId, stage, clientInfo(req), portal);
    setSessionCookie(res, token);
    this.csrf.issue(res);
  }
}
