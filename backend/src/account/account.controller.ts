import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsString, Length, Matches } from 'class-validator';
import { Transform } from 'class-transformer';
import type { Response } from 'express';
import { AuthService } from '../auth/auth.service.js';
import { CurrentSession } from '../auth/session.guard.js';
import { MfaService } from '../mfa/mfa.service.js';
import { TotpCodeDto } from '../mfa/mfa.controller.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { clearSessionCookie } from '../sessions/session-cookie.js';
import type { ActiveSession } from '../sessions/sessions.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { RATE_LIMITS } from '../security/rate-limits.js';
import { SudoGuard } from './sudo.guard.js';

export class ReauthDto {
  @IsString()
  @Length(1, 128)
  password: string;

  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.replace(/\s/g, '') : value))
  @Matches(/^\d{6}$/, { message: 'El código debe tener 6 dígitos' })
  code: string;
}

/**
 * Ajustes → Seguridad. Todas las rutas exigen sesión completa (guard global).
 * Las marcadas con SudoGuard exigen, además, haber confirmado la identidad hace menos de 5 minutos.
 */
@Controller('account')
export class AccountController {
  constructor(
    private readonly auth: AuthService,
    private readonly mfa: MfaService,
    private readonly sessions: SessionsService,
    private readonly prisma: PrismaService,
  ) {}

  /** Resumen para la pantalla de seguridad. */
  @Get('security')
  async security(@CurrentSession() session: ActiveSession) {
    const sessions = await this.sessions.listForUser(session.userId);
    return {
      remainingRecoveryCodes: await this.mfa.remainingRecoveryCodes(session.userId),
      sudoUntil: session.sudoUntil && session.sudoUntil.getTime() > Date.now() ? session.sudoUntil : null,
      sessions: sessions.map((s) => ({ ...s, current: s.id === session.id })),
    };
  }

  /**
   * Confirmar identidad (entrar en modo sudo): contraseña + código TOTP.
   * Los fallos cuentan en el mismo límite de 5 intentos: al quinto, se cierra la sesión.
   */
  @Post('reauth')
  @Throttle({ default: RATE_LIMITS.code })
  @HttpCode(200)
  async reauth(@CurrentSession() session: ActiveSession, @Body() dto: ReauthDto) {
    const passwordOk = await this.auth.verifyPassword(session.userId, dto.password);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: session.userId } });
    // El código solo se consume si la contraseña es correcta (no se "gastan" códigos en vano).
    const codeOk = passwordOk && (await this.mfa.consumeTotp(user, dto.code));
    if (!codeOk) {
      // Un único mensaje: no revela cuál de los dos falló.
      await this.mfa.failAttempt(session, 'Contraseña o código incorrecto');
    }
    return { sudoUntil: await this.sessions.grantSudo(session.id) };
  }

  /** Genera 10 códigos de recuperación nuevos; los anteriores dejan de servir. */
  @Post('recovery-codes')
  @HttpCode(200)
  @UseGuards(SudoGuard)
  async regenerateRecoveryCodes(@CurrentSession() session: ActiveSession) {
    return { recoveryCodes: await this.mfa.regenerateRecoveryCodes(session.userId) };
  }

  /** Cambiar de app autenticadora, paso 1: QR del secreto nuevo. */
  @Post('mfa/replace')
  @HttpCode(200)
  @UseGuards(SudoGuard)
  startReplace(@CurrentSession() session: ActiveSession) {
    return this.mfa.startReplace(session.userId);
  }

  /**
   * Cambiar de app, paso 2: confirmar con un código de la app nueva.
   * Si alguien cambia el MFA, quizá es porque el celular viejo se perdió o fue robado:
   * por seguridad se cierran TODAS las demás sesiones.
   */
  @Post('mfa/replace/confirm')
  @HttpCode(200)
  @UseGuards(SudoGuard)
  async confirmReplace(@CurrentSession() session: ActiveSession, @Body() dto: TotpCodeDto) {
    await this.mfa.confirmReplace(session, dto.code);
    const closedSessions = await this.sessions.revokeOthers(session.userId, session.id);
    return { closedSessions };
  }

  /** Cerrar una sesión concreta (por ejemplo, la de un dispositivo que ya no usas). */
  @Delete('sessions/:id')
  @HttpCode(204)
  async revokeSession(
    @CurrentSession() session: ActiveSession,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    // 404 tanto si no existe como si es de otro usuario: no se revela cuál de los dos.
    if (!(await this.sessions.revokeForUser(session.userId, id))) {
      throw new NotFoundException('Sesión no encontrada');
    }
    if (id === session.id) clearSessionCookie(res); // cerró la suya: es un logout
  }

  /** Cerrar todas las demás sesiones (por ejemplo, si sospechas que alguien entró). */
  @Post('sessions/revoke-others')
  @HttpCode(200)
  async revokeOthers(@CurrentSession() session: ActiveSession) {
    return { closedSessions: await this.sessions.revokeOthers(session.userId, session.id) };
  }
}
