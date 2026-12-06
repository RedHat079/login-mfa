import { ConflictException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AuthService } from './auth.service.js';

// Base de datos simulada: solo los métodos que usa AuthService.
function createPrismaMock() {
  return {
    user: {
      create: vi.fn(),
      findUnique: vi.fn(),
    },
  };
}

describe('AuthService', () => {
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: AuthService;

  beforeEach(async () => {
    prisma = createPrismaMock();
    service = new AuthService(prisma as unknown as PrismaService);
    await service.onModuleInit();
  });

  describe('register', () => {
    it('guarda un hash argon2id, nunca la contraseña en claro', async () => {
      prisma.user.create.mockImplementation(({ data }) => Promise.resolve({ id: 'u1', ...data }));

      await service.register({ name: 'Ana', email: 'ana@test.local', password: 'una-clave-larga-123' });

      const saved = prisma.user.create.mock.calls[0][0].data;
      expect(saved.passwordHash).toMatch(/^\$argon2id\$/);
      expect(JSON.stringify(saved)).not.toContain('una-clave-larga-123');
      expect(await argon2.verify(saved.passwordHash, 'una-clave-larga-123')).toBe(true);
    });

    it('responde 409 si el correo ya existe (restricción UNIQUE)', async () => {
      prisma.user.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );

      await expect(
        service.register({ name: 'Ana', email: 'ana@test.local', password: 'una-clave-larga-123' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('validateCredentials', () => {
    const password = 'una-clave-larga-123';
    let user: { id: string; email: string; passwordHash: string };

    beforeEach(async () => {
      user = { id: 'u1', email: 'ana@test.local', passwordHash: await argon2.hash(password) };
    });

    it('devuelve el usuario si correo y contraseña son correctos', async () => {
      prisma.user.findUnique.mockResolvedValue(user);
      await expect(service.validateCredentials(user.email, password)).resolves.toEqual(user);
    });

    it('devuelve null si la contraseña es incorrecta', async () => {
      prisma.user.findUnique.mockResolvedValue(user);
      await expect(service.validateCredentials(user.email, 'otra-clave-incorrecta')).resolves.toBeNull();
    });

    it('devuelve null si el correo no existe (y aun así verifica contra un hash falso)', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      const start = performance.now();
      await expect(service.validateCredentials('nadie@test.local', password)).resolves.toBeNull();
      // Si no se ejecutara argon2, respondería en ~0 ms y delataría que el correo no existe.
      expect(performance.now() - start).toBeGreaterThan(10);
    });
  });
});
