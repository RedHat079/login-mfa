import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { SessionsService } from './sessions.service.js';

const EVERY_MS = 60 * 60_000; // cada hora

/** Tarea periódica que borra las sesiones muertas. Sin dependencias externas: un simple temporizador. */
@Injectable()
export class SessionCleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SessionCleanupService.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly sessions: SessionsService) {}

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
      const count = await this.sessions.deleteStale();
      if (count > 0) this.logger.log(`Sesiones caducadas borradas: ${count}`);
    } catch (error) {
      this.logger.error('Falló la limpieza de sesiones', error instanceof Error ? error.stack : String(error));
    }
  }
}
