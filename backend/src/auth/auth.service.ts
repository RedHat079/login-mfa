import { ConflictException, Injectable, OnModuleInit } from '@nestjs/common';
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import type { User } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RegisterDto } from './dto/auth.dto.js';

@Injectable()
export class AuthService implements OnModuleInit {
  // Hash de una contraseña aleatoria que nadie conoce. Se usa cuando el correo no existe,
  // para que el login tarde LO MISMO exista o no el usuario (ver validateCredentials).
  private dummyHash = '';

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    this.dummyHash = await argon2.hash(randomBytes(32).toString('hex'), { type: argon2.argon2id });
  }

  /**
   * Alta de cuenta. NUNCA revela si el correo ya estaba registrado: el que llama recibe siempre la misma
   * respuesta, y quien lo averigua es el dueño del correo, por el mensaje que le llega.
   *
   * - 'created': cuenta nueva, sin verificar.
   * - 'reregistered': el correo tenía una cuenta SIN verificar (quizá la creó otra persona con el correo
   *   de la víctima). Se sustituyen nombre y contraseña por los nuevos: gana el último en registrarse, y
   *   solo el dueño del buzón puede verificar. Así nadie puede "reservar" un correo ajeno.
   * - 'exists': ya hay una cuenta verificada; no se toca nada.
   */
  async register(dto: RegisterDto): Promise<{ outcome: 'created' | 'reregistered' | 'exists'; user: User }> {
    // El hash se calcula SIEMPRE, aunque el correo exista: el tiempo de respuesta no delata nada.
    // argon2id con los parámetros por defecto de la librería (64 MiB, 3 iteraciones),
    // dentro de lo que recomienda OWASP. La sal aleatoria va incluida en el hash.
    const passwordHash = await argon2.hash(dto.password, { type: argon2.argon2id });

    let existing = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (!existing) {
      try {
        const user = await this.prisma.user.create({ data: { name: dto.name, email: dto.email, passwordHash, signupIntent: dto.intent ?? 'PERSONAL' } });
        return { outcome: 'created', user };
      } catch (error) {
        // P2002 = violación de UNIQUE: otro registro del mismo correo ganó la carrera.
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
        existing = await this.prisma.user.findUniqueOrThrow({ where: { email: dto.email } });
      }
    }

    if (existing.emailVerifiedAt) return { outcome: 'exists', user: existing };

    // La condición emailVerifiedAt: null evita pisar una cuenta que se verifica justo ahora.
    const { count } = await this.prisma.user.updateMany({
      where: { id: existing.id, emailVerifiedAt: null },
      data: { name: dto.name, passwordHash, signupIntent: dto.intent ?? 'PERSONAL' },
    });
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: existing.id } });
    return { outcome: count === 1 ? 'reregistered' : 'exists', user };
  }

  /** Fija una contraseña nueva (recuperación). El que llama ya comprobó quién es el dueño. */
  async setPassword(userId: string, newPassword: string): Promise<void> {
    const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
    await this.prisma.user.update({ where: { id: userId }, data: { passwordHash } });
  }

  findByEmail(email: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { email } });
  }

  /**
   * Cambia la contraseña. Devuelve 'wrong-current' o 'same' sin cambiar nada si no procede.
   * El UPDATE solo se aplica si el hash sigue siendo el que se verificó: dos cambios simultáneos
   * no se pisan (el segundo recibe 409).
   */
  async changePassword(
    user: User,
    currentPassword: string,
    newPassword: string,
  ): Promise<'ok' | 'wrong-current' | 'same'> {
    if (!(await argon2.verify(user.passwordHash, currentPassword))) return 'wrong-current';
    // Reutilizar la misma contraseña no cambia nada: se rechaza en vez de fingir que se cambió.
    if (await argon2.verify(user.passwordHash, newPassword)) return 'same';

    const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
    const { count } = await this.prisma.user.updateMany({
      where: { id: user.id, passwordHash: user.passwordHash },
      data: { passwordHash },
    });
    if (count !== 1) throw new ConflictException('La contraseña cambió mientras tanto, vuelve a intentarlo');
    return 'ok';
  }

  /** Comprueba la contraseña de un usuario ya identificado (para el modo sudo). */
  async verifyPassword(userId: string, password: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    return argon2.verify(user?.passwordHash ?? this.dummyHash, password);
  }

  /**
   * Devuelve el usuario si correo y contraseña son correctos; si no, null.
   * Nunca dice CUÁL de los dos falló, y siempre ejecuta argon2.verify
   * (contra el hash falso si el correo no existe) para que el tiempo de respuesta
   * no delate qué correos están registrados.
   */
  async validateCredentials(email: string, password: string): Promise<User | null> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    const passwordOk = await argon2.verify(user?.passwordHash ?? this.dummyHash, password);
    return user && passwordOk ? user : null;
  }
}
