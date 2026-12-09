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

  async register(dto: RegisterDto): Promise<User> {
    // argon2id con los parámetros por defecto de la librería (64 MiB, 3 iteraciones),
    // dentro de lo que recomienda OWASP. La sal aleatoria va incluida en el hash.
    const passwordHash = await argon2.hash(dto.password, { type: argon2.argon2id });

    try {
      return await this.prisma.user.create({
        data: { name: dto.name, email: dto.email, passwordHash },
      });
    } catch (error) {
      // P2002 = violación de la restricción UNIQUE del correo.
      // LIMITACIÓN CONOCIDA: este 409 revela que el correo existe (ver README).
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('El correo ya está registrado');
      }
      throw error;
    }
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
