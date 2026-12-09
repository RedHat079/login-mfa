import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { SessionsService } from '../sessions/sessions.service.js';
import { LoginAttemptsService } from './login-attempts.service.js';

const EVERY_MS = 60 * 60_000; // cada hora

/** Tarea periódica que borra lo que ya no sirve: sesiones muertas y contadores de login vencidos. */
@Injectable()
export class CleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CleanupService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly sessions: SessionsService,
    private readonly attempts: LoginAttemptsService,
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
      if (sessions + attempts > 0) {
        this.logger.log(`Limpieza: ${sessions} sesiones y ${attempts} contadores de login borrados`);
      }
    } catch (error) {
      this.logger.error('Falló la limpieza periódica', error instanceof Error ? error.stack : String(error));
    }
  }
}
