import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Equals, IsOptional, IsString, Length, Matches } from 'class-validator';
import { Transform } from 'class-transformer';
import type { Request, Response } from 'express';
import { AuditService } from '../audit/audit.service.js';
import { AuthService } from '../auth/auth.service.js';
import { ChangePasswordDto } from '../auth/dto/auth.dto.js';
import { CurrentSession, Portal } from '../auth/session.guard.js';
import { SecurityNotifier } from '../mail/security-notifier.service.js';
import { MfaService } from '../mfa/mfa.service.js';
import { TotpCodeDto } from '../mfa/mfa.controller.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { readDeviceToken } from '../sessions/device-cookie.js';
import { DevicesService } from '../sessions/devices.service.js';
import { clearSessionCookie } from '../sessions/session-cookie.js';
import type { ActiveSession } from '../sessions/sessions.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { RATE_LIMITS } from '../security/rate-limits.js';
import { SudoGuard } from './sudo.guard.js';
import { AccountDataService } from './account-data.service.js';

export class ReauthDto {
  @IsString()
  @Length(1, 128)
  password: string;

  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.replace(/\s/g, '') : value))
  @Matches(/^\d{6}$/, { message: 'El código debe tener 6 dígitos' })
  @IsOptional()
  code?: string; // obligatorio solo si la cuenta tiene MFA
}

export class DeleteAccountDto {
  @IsString()
  @Equals('ELIMINAR', { message: 'Escribe ELIMINAR para confirmar' })
  confirm: string;
}

/**
 * Ajustes → Seguridad. Todas las rutas exigen sesión completa (guard global).
 * Las marcadas con SudoGuard exigen, además, haber confirmado la identidad hace menos de 5 minutos.
 */
// La cuenta propia (contraseña, sesiones, dispositivos, confirmar identidad) es común a las dos entradas.
@Controller('account')
@Portal('ANY')
export class AccountController {
  constructor(
    private readonly auth: AuthService,
    private readonly mfa: MfaService,
    private readonly sessions: SessionsService,
    private readonly devices: DevicesService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifier: SecurityNotifier,
    private readonly accountData: AccountDataService,
  ) {}

  /**
   * Descargar una copia de mis datos (JSON). Exige confirmar la identidad: es todo tu historial de una vez.
   * No se guarda en ninguna caché (no-store) y queda en el registro de actividad.
   */
  @Get('export')
  @UseGuards(SudoGuard)
  @Throttle({ default: RATE_LIMITS.export })
  async export(@CurrentSession() session: ActiveSession, @Res({ passthrough: true }) res: Response) {
    const data = await this.accountData.export(session.userId);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', `attachment; filename="mis-datos-${data.generatedAt.slice(0, 10)}.json"`);
    return data;
  }

  /**
   * Eliminar mi cuenta, de forma inmediata e irreversible. Exige confirmar la identidad Y escribir "ELIMINAR":
   * un clic accidental, o alguien con la sesión abierta un momento, no basta.
   */
  @Post('delete')
  @HttpCode(204)
  @UseGuards(SudoGuard)
  async deleteAccount(@CurrentSession() session: ActiveSession, @Body() _dto: DeleteAccountDto, @Res({ passthrough: true }) res: Response) {
    await this.accountData.delete(session.userId);
    clearSessionCookie(res);
  }

  /** Resumen para la pantalla de seguridad. */
  @Get('security')
  async security(@CurrentSession() session: ActiveSession, @Req() req: Request) {
    const sessions = await this.sessions.listForUser(session.userId);
    const { mfaEnabled } = await this.prisma.user.findUniqueOrThrow({ where: { id: session.userId }, select: { mfaEnabled: true } });
    return {
      mfaEnabled,
      remainingRecoveryCodes: await this.mfa.remainingRecoveryCodes(session.userId),
      sudoUntil: session.sudoUntil && session.sudoUntil.getTime() > Date.now() ? session.sudoUntil : null,
      sessions: sessions.map((s) => ({ ...s, current: s.id === session.id })),
      devices: await this.devices.list(session.userId, readDeviceToken(req)),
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
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: session.userId } });
    await this.mfa.assertNotLocked(user);
    const passwordOk = await this.auth.verifyPassword(session.userId, dto.password);
    // El código solo se consume si la contraseña es correcta (no se "gastan" códigos en vano).
    const codeOk = passwordOk && (!user.mfaEnabled || (!!dto.code && (await this.mfa.consumeTotp(user, dto.code))));
    if (!codeOk) {
      // Un único mensaje: no revela cuál de los dos falló.
      await this.mfa.failAttempt(session, 'reauth', 'Contraseña o código incorrecto');
    }
    const sudoUntil = await this.sessions.grantSudo(session.id);
    await this.audit.record({ type: 'SUDO_GRANTED', outcome: 'SUCCESS', userId: session.userId });
    return { sudoUntil };
  }

  /**
   * Cambiar la contraseña. Exige modo sudo y la contraseña actual.
   * Si alguien tenía la contraseña vieja (o una sesión), que deje de servirle: se cierran TODAS las
   * demás sesiones, incluidas las que estén a medias del login, y se termina el modo sudo.
   */
  @Post('password')
  @Throttle({ default: RATE_LIMITS.code })
  @HttpCode(200)
  @UseGuards(SudoGuard)
  async changePassword(@CurrentSession() session: ActiveSession, @Body() dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: session.userId } });
    await this.mfa.assertNotLocked(user);

    const result = await this.auth.changePassword(user, dto.currentPassword, dto.newPassword);
    // Una contraseña actual incorrecta cuenta como cualquier otro fallo de confirmación:
    // al quinto, se cierra la sesión.
    if (result === 'wrong-current') await this.mfa.failAttempt(session, 'password', 'La contraseña actual es incorrecta');
    if (result === 'same') throw new BadRequestException('La contraseña nueva debe ser distinta de la actual');

    const closedSessions = await this.sessions.revokeOthers(session.userId, session.id);
    await this.sessions.clearSudo(session.id);
    await this.audit.record({
      type: 'PASSWORD_CHANGED',
      outcome: 'SUCCESS',
      userId: session.userId,
      metadata: { closedSessions },
    });
    await this.notifier.notify(session.userId, 'Se cambió la contraseña de tu cuenta y se cerraron tus otras sesiones');
    return { closedSessions };
  }

  /** Genera 10 códigos de recuperación nuevos; los anteriores dejan de servir. */
  @Post('recovery-codes')
  @HttpCode(200)
  @UseGuards(SudoGuard)
  async regenerateRecoveryCodes(@CurrentSession() session: ActiveSession) {
    await this.assertHasMfa(session.userId);
    const recoveryCodes = await this.mfa.regenerateRecoveryCodes(session.userId);
    await this.audit.record({ type: 'RECOVERY_CODES_REGENERATED', outcome: 'SUCCESS', userId: session.userId });
    await this.notifier.notify(session.userId, 'Se generaron códigos de recuperación nuevos; los anteriores ya no sirven');
    return { recoveryCodes };
  }

  /** Cambiar de app autenticadora, paso 1: QR del secreto nuevo. */
  @Post('mfa/replace')
  @HttpCode(200)
  @UseGuards(SudoGuard)
  async startReplace(@CurrentSession() session: ActiveSession) {
    await this.assertHasMfa(session.userId);
    const setup = await this.mfa.startReplace(session.userId);
    await this.audit.record({ type: 'MFA_REPLACE_STARTED', outcome: 'SUCCESS', userId: session.userId });
    return setup;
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
    await this.audit.record({
      type: 'MFA_REPLACED',
      outcome: 'SUCCESS',
      userId: session.userId,
      metadata: { closedSessions },
    });
    await this.notifier.notify(session.userId, 'Se cambió la app autenticadora de tu cuenta y se cerraron tus otras sesiones');
    return { closedSessions };
  }

  private async assertHasMfa(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { mfaEnabled: true } });
    if (!user.mfaEnabled) throw new ConflictException('Primero activa la verificación en dos pasos');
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
    await this.audit.record({
      type: 'SESSION_REVOKED',
      outcome: 'SUCCESS',
      userId: session.userId,
      metadata: { revokedSelf: id === session.id },
    });
    if (id === session.id) clearSessionCookie(res); // cerró la suya: es un logout
  }

  /**
   * Olvidar un dispositivo conocido: su próximo inicio de sesión volverá a avisar por correo.
   * No pide modo sudo: olvidar nunca da más acceso, solo más avisos.
   */
  @Delete('devices/:id')
  @HttpCode(204)
  async forgetDevice(@CurrentSession() session: ActiveSession, @Param('id', new ParseUUIDPipe()) id: string) {
    // 404 tanto si no existe como si es de otra cuenta: no se revela cuál de los dos.
    if (!(await this.devices.forget(session.userId, id))) throw new NotFoundException('Dispositivo no encontrado');
    await this.audit.record({ type: 'DEVICE_FORGOTTEN', outcome: 'SUCCESS', userId: session.userId, metadata: { count: 1 } });
  }

  /** Olvidar todos los dispositivos menos este. */
  @Post('devices/forget-others')
  @HttpCode(200)
  async forgetOtherDevices(@CurrentSession() session: ActiveSession, @Req() req: Request) {
    const forgotten = await this.devices.forgetOthers(session.userId, readDeviceToken(req));
    await this.audit.record({ type: 'DEVICE_FORGOTTEN', outcome: 'SUCCESS', userId: session.userId, metadata: { count: forgotten } });
    return { forgotten };
  }

  /** Cerrar todas las demás sesiones (por ejemplo, si sospechas que alguien entró). */
  @Post('sessions/revoke-others')
  @HttpCode(200)
  async revokeOthers(@CurrentSession() session: ActiveSession) {
    const closedSessions = await this.sessions.revokeOthers(session.userId, session.id);
    await this.audit.record({
      type: 'SESSIONS_REVOKED_OTHERS',
      outcome: 'SUCCESS',
      userId: session.userId,
      metadata: { closedSessions },
    });
    return { closedSessions };
  }
}
