import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { AuditOutcome, AuditType } from '../generated/prisma/enums.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { currentRequestContext } from './request-context.js';

export type AuditInput = {
  type: AuditType;
  outcome: AuditOutcome;
  userId?: string;
  /** Organización a la que pertenece el evento (la ve su administrador en su registro). */
  orgId?: string;
  /** Datos de contexto. NUNCA contraseñas, códigos, tokens ni secretos. */
  metadata?: Prisma.InputJsonObject;
};

/**
 * Registro de eventos de seguridad (solo inserta; no hay update ni delete).
 *
 * Si la escritura falla, la petición sigue (falla abierto) pero se deja un error en el log del
 * servidor: preferimos no tumbar el login por un problema del registro. Es una decisión explícita.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Hash del correo, para registrar intentos contra cuentas que no existen sin guardar el correo. */
  static emailHash(email: string): string {
    return createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 16);
  }

  async record(event: AuditInput): Promise<void> {
    const { ip, userAgent } = currentRequestContext();
    try {
      await this.prisma.auditEvent.create({
        data: {
          type: event.type,
          outcome: event.outcome,
          userId: event.userId,
          orgId: event.orgId,
          ip: ip?.slice(0, 64),
          userAgent: userAgent?.slice(0, 255),
          metadata: event.metadata,
        },
      });
    } catch (error) {
      this.logger.error(`No se pudo registrar el evento ${event.type}`, error instanceof Error ? error.stack : String(error));
    }
  }
}
