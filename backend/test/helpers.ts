import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request, { Response } from 'supertest';
import { configureApp } from '../src/app.setup.js';
import { AppModule } from '../src/app.module.js';

const rand255 = () => Math.floor(Math.random() * 255);

export async function createTestApp(): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  return app;
}

/**
 * Simula un navegador: guarda las cookies que manda el servidor y las reenvía.
 * (Las cookies son "Secure" y los tests van por http, así que se manejan a mano.)
 * Igual que Angular, copia la cookie XSRF-TOKEN en el header X-XSRF-TOKEN en cada POST.
 */
export class FakeBrowser {
  readonly cookies = new Map<string, string>();

  /**
   * Cada navegador simula una IP distinta (como haría nginx con X-Forwarded-For),
   * así los límites por IP de un test no afectan a los demás.
   */
  constructor(
    private readonly app: NestExpressApplication,
    readonly ip = `10.${rand255()}.${rand255()}.${rand255()}`,
    readonly userAgent = 'FakeBrowser/1.0',
  ) {}

  private absorb(res: Response): Response {
    const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
    for (const line of raw ?? []) {
      const [pair] = line.split(';');
      const [name, ...rest] = pair.split('=');
      const value = decodeURIComponent(rest.join('='));
      if (value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  private cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');
  }

  async get(path: string) {
    return this.absorb(
      await request(this.app.getHttpServer()).get(path).set('Cookie', this.cookieHeader()).set('X-Forwarded-For', this.ip).set('User-Agent', this.userAgent),
    );
  }

  async post(path: string, body: object = {}, { csrf = true } = {}) {
    const req = request(this.app.getHttpServer()).post(path).set('Cookie', this.cookieHeader()).set('X-Forwarded-For', this.ip).set('User-Agent', this.userAgent);
    const token = this.cookies.get('XSRF-TOKEN');
    if (csrf && token) req.set('X-XSRF-TOKEN', token);
    return this.absorb(await req.send(body));
  }

  async delete(path: string) {
    const req = request(this.app.getHttpServer()).delete(path).set('Cookie', this.cookieHeader()).set('X-Forwarded-For', this.ip).set('User-Agent', this.userAgent);
    const token = this.cookies.get('XSRF-TOKEN');
    if (token) req.set('X-XSRF-TOKEN', token);
    return this.absorb(await req);
  }
}

/**
 * Correos de prueba con un prefijo propio de cada archivo de test.
 * Los archivos corren EN PARALELO: cada uno debe borrar solo sus usuarios,
 * o borraría los que otro archivo está usando en ese momento.
 */
export function testEmails(suite: string) {
  const prefix = `e2e-${suite}-${Date.now().toString(36)}-`;
  let n = 0;
  return {
    next: () => `${prefix}${++n}@test.local`,
    cleanupFilter: { email: { startsWith: prefix } },
  };
}
