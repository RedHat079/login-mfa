import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuditService } from '../audit/audit.service.js';
import { SessionStage } from '../generated/prisma/enums.js';
import { CsrfService } from '../csrf/csrf.service.js';
import { clearSessionCookie, readSessionToken, setSessionCookie } from '../sessions/session-cookie.js';
import { ClientInfo, SessionsService } from '../sessions/sessions.service.js';
import { RATE_LIMITS } from '../security/rate-limits.js';
import { AuthService } from './auth.service.js';
import { LoginAttemptsService } from './login-attempts.service.js';
import { LoginDto, RegisterDto } from './dto/auth.dto.js';
import { Public } from './session.guard.js';

const clientInfo = (req: Request): ClientInfo => ({ ip: req.ip, userAgent: req.get('user-agent') });

@Controller('auth')
@Public()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
    private readonly csrf: CsrfService,
    private readonly attempts: LoginAttemptsService,
    private readonly audit: AuditService,
  ) {}

  /** En qué etapa está el navegador. El frontend lo usa para decidir qué pantalla mostrar. */
  @Get('session')
  async session(@Req() req: Request) {
    const session = await this.sessions.validate(readSessionToken(req));
    return { stage: session?.stage ?? null };
  }

  @Post('register')
  @Throttle({ default: RATE_LIMITS.register })
  async register(@Body() dto: RegisterDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = await this.auth.register(dto);
    // Recién registrado: solo puede configurar el MFA, nada más.
    await this.startSession(req, res, user.id, SessionStage.MFA_SETUP);
    await this.audit.record({ type: 'REGISTER', outcome: 'SUCCESS', userId: user.id });
    return { stage: SessionStage.MFA_SETUP };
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
    if (!user) {
      await this.attempts.registerFailure(dto.email);
      // El correo va con hash: sirve para ver ataques a una misma cuenta sin guardar correos ajenos.
      await this.audit.record({
        type: 'LOGIN_FAILURE',
        outcome: 'FAILURE',
        metadata: { emailHash: AuditService.emailHash(dto.email) },
      });
      // Mismo mensaje si el correo no existe o si la contraseña es incorrecta.
      throw new UnauthorizedException('Credenciales inválidas');
    }
    await this.attempts.reset(dto.email);

    // La contraseña sola NUNCA da acceso completo: falta el segundo factor.
    const stage = user.mfaEnabled ? SessionStage.MFA_PENDING : SessionStage.MFA_SETUP;
    await this.startSession(req, res, user.id, stage);
    await this.audit.record({ type: 'LOGIN_PASSWORD_OK', outcome: 'SUCCESS', userId: user.id, metadata: { stage } });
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

  /** Sesión nueva (token nuevo) y token CSRF nuevo cada vez que cambia el nivel de acceso. */
  private async startSession(req: Request, res: Response, userId: string, stage: SessionStage) {
    const token = await this.sessions.replace(readSessionToken(req), userId, stage, clientInfo(req));
    setSessionCookie(res, token);
    this.csrf.issue(res);
  }
}
