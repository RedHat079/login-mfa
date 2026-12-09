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
      findUniqueOrThrow: vi.fn(),
      updateMany: vi.fn(),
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
    const dto = { name: 'Ana', email: 'ana@test.local', password: 'una-clave-larga-123' };
    const uniqueViolation = () =>
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });

    it('guarda un hash argon2id, nunca la contraseña en claro', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockImplementation(({ data }) => Promise.resolve({ id: 'u1', ...data }));

      const { outcome } = await service.register(dto);

      expect(outcome).toBe('created');
      const saved = prisma.user.create.mock.calls[0][0].data;
      expect(saved.passwordHash).toMatch(/^\$argon2id\$/);
      expect(JSON.stringify(saved)).not.toContain(dto.password);
      expect(await argon2.verify(saved.passwordHash, dto.password)).toBe(true);
    });

    it('con un correo de cuenta verificada no toca nada y NO lanza error (no revela que existe)', async () => {
      const existing = { id: 'u1', email: dto.email, name: 'Dueña', emailVerifiedAt: new Date() };
      prisma.user.findUnique.mockResolvedValue(existing);

      await expect(service.register(dto)).resolves.toEqual({ outcome: 'exists', user: existing });
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(prisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('con un correo SIN verificar sustituye nombre y contraseña (gana el último en registrarse)', async () => {
      const existing = { id: 'u1', email: dto.email, name: 'Atacante', emailVerifiedAt: null };
      prisma.user.findUnique.mockResolvedValue(existing);
      prisma.user.updateMany.mockResolvedValue({ count: 1 });
      prisma.user.findUniqueOrThrow.mockResolvedValue({ ...existing, name: dto.name });

      const { outcome } = await service.register(dto);

      expect(outcome).toBe('reregistered');
      const { where, data } = prisma.user.updateMany.mock.calls[0][0];
      expect(where).toEqual({ id: 'u1', emailVerifiedAt: null }); // nunca pisa una cuenta que ya se verificó
      expect(data.name).toBe(dto.name);
      expect(await argon2.verify(data.passwordHash, dto.password)).toBe(true);
    });

    it('si se verifica justo mientras tanto, no la pisa y se trata como cuenta existente', async () => {
      const existing = { id: 'u1', email: dto.email, name: 'Dueña', emailVerifiedAt: null };
      prisma.user.findUnique.mockResolvedValue(existing);
      prisma.user.updateMany.mockResolvedValue({ count: 0 });
      prisma.user.findUniqueOrThrow.mockResolvedValue(existing);

      expect((await service.register(dto)).outcome).toBe('exists');
    });

    it('si otro registro gana la carrera (UNIQUE), no lanza error: lo trata como cuenta existente', async () => {
      const existing = { id: 'u1', email: dto.email, name: 'Otra', emailVerifiedAt: new Date() };
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockRejectedValue(uniqueViolation());
      prisma.user.findUniqueOrThrow.mockResolvedValue(existing);

      expect((await service.register(dto)).outcome).toBe('exists');
    });

    it('calcula el hash aunque el correo exista (el tiempo de respuesta no delata la cuenta)', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'u1', emailVerifiedAt: new Date() });
      const start = performance.now();
      await service.register(dto);
      expect(performance.now() - start).toBeGreaterThan(10); // sin argon2 respondería en ~0 ms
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
