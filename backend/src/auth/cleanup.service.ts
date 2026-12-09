import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DevicesService } from '../sessions/devices.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { EmailTokenService } from './email-token.service.js';
import { LoginAttemptsService } from './login-attempts.service.js';

const EVERY_MS = 60 * 60_000; // cada hora

/** Tarea periódica que borra lo que ya no sirve: sesiones muertas y contadores de login vencidos. */
@Injectable()
export class CleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CleanupService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly sessions: SessionsService,
    private readonly devices: DevicesService,
    private readonly attempts: LoginAttemptsService,
    private readonly verification: EmailTokenService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.run(), EVERY_MS);
    this.timer.unref(); // no impide que el proceso termine
    void this.run(); // y una vez al arrancar
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async run(): Promise<void> {
    try {
      const sessions = await this.sessions.deleteStale();
      const attempts = await this.attempts.deleteStale();
      const tokens = await this.verification.deleteStale();
      const devices = await this.devices.deleteStale();
      if (sessions + attempts + tokens + devices > 0) {
        this.logger.log(`Limpieza: ${sessions} sesiones, ${attempts} contadores de login, ${tokens} tokens de correo y ${devices} dispositivos caducados borrados`);
      }
    } catch (error) {
      this.logger.error('Falló la limpieza periódica', error instanceof Error ? error.stack : String(error));
    }
  }
}
