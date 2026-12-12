import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Transform } from 'class-transformer';
import { IsString, Length, Matches } from 'class-validator';
import type { Request, Response } from 'express';
import { CurrentSession, Portal, RequireStage } from '../auth/session.guard.js';
import { CsrfService } from '../csrf/csrf.service.js';
import { SessionStage } from '../generated/prisma/enums.js';
import { readSessionToken, setSessionCookie } from '../sessions/session-cookie.js';
import type { ActiveSession } from '../sessions/sessions.service.js';
import { readDeviceToken, setDeviceCookie } from '../sessions/device-cookie.js';
import { DevicesService } from '../sessions/devices.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { RATE_LIMITS } from '../security/rate-limits.js';
import { MfaService } from './mfa.service.js';

export class TotpCodeDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.replace(/\s/g, '') : value))
  @Matches(/^\d{6}$/, { message: 'El código debe tener 6 dígitos' })
  code: string;
}

export class RecoveryCodeDto {
  @IsString()
  @Length(16, 40)
  code: string;
}

@Controller('auth/mfa')
@Portal('ANY')
@Throttle({ default: RATE_LIMITS.code })
export class MfaController {
  constructor(
    private readonly mfa: MfaService,
    private readonly sessions: SessionsService,
    private readonly csrf: CsrfService,
    private readonly devices: DevicesService,
  ) {}

  /** Paso 1 de la configuración: genera el secreto y devuelve el QR. */
  @Post('setup')
  @HttpCode(200)
  @RequireStage(SessionStage.MFA_SETUP)
  setup(@CurrentSession() session: ActiveSession) {
    return this.mfa.startSetup(session.userId);
  }

  /** Paso 2 de la configuración: el usuario escribe el código de su app y se activa el MFA. */
  @Post('enable')
  @HttpCode(200)
  @RequireStage(SessionStage.MFA_SETUP)
  async enable(
    @CurrentSession() session: ActiveSession,
    @Body() dto: TotpCodeDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const recoveryCodes = await this.mfa.enable(session, dto.code);
    await this.completeLogin(req, res, session, { alert: false });
    return { stage: SessionStage.AUTHENTICATED, recoveryCodes };
  }

  /** Login, segundo factor: código de la app. */
  @Post('verify')
  @HttpCode(200)
  @RequireStage(SessionStage.MFA_PENDING)
  async verify(
    @CurrentSession() session: ActiveSession,
    @Body() dto: TotpCodeDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.mfa.verify(session, dto.code);
    await this.completeLogin(req, res, session, { alert: true, via: 'totp' });
    return { stage: SessionStage.AUTHENTICATED };
  }

  /** Login, segundo factor: código de recuperación (si se perdió el celular). */
  @Post('recovery')
  @HttpCode(200)
  @RequireStage(SessionStage.MFA_PENDING)
  async recovery(
    @CurrentSession() session: ActiveSession,
    @Body() dto: RecoveryCodeDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const remainingRecoveryCodes = await this.mfa.useRecoveryCode(session, dto.code);
    await this.completeLogin(req, res, session, { alert: true, via: 'recovery' });
    return { stage: SessionStage.AUTHENTICATED, remainingRecoveryCodes };
  }

  /** Sesión completa con token NUEVO (anti fijación de sesión) y token CSRF nuevo. */
  private async completeLogin(
    req: Request,
    res: Response,
    session: ActiveSession,
    deviceAlert: { alert: false } | { alert: true; via: 'totp' | 'recovery' },
  ) {
    const client = { ip: req.ip, userAgent: req.get('user-agent') };
    const token = await this.sessions.replace(readSessionToken(req), session.userId, SessionStage.AUTHENTICATED, client, session.portal); // conserva la entrada
    setSessionCookie(res, token);
    // Reconoce (o registra) este navegador y, si era nuevo, avisa al dueño. La cookie se renueva en cada inicio.
    setDeviceCookie(res, await this.devices.onLogin(session.userId, readDeviceToken(req), client, deviceAlert));
    this.csrf.issue(res);
  }
}
