import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';

// Configuración compartida por main.ts y por los tests e2e:
// así los tests prueban la app exactamente como corre en producción.
export function configureApp(app: NestExpressApplication) {
  app.setGlobalPrefix('api');

  // El backend está detrás de nginx: confiar en UN proxy para obtener la IP real del cliente.
  app.set('trust proxy', 1);

  app.use(cookieParser());

  // Las respuestas de la API (QR, códigos de recuperación, datos del usuario)
  // no deben quedar guardadas en la caché del navegador ni de proxies intermedios.
  app.use((_req: unknown, res: { setHeader(name: string, value: string): void }, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true, // elimina campos que no están en el DTO
      forbidNonWhitelisted: true, // ...y si llegan campos extra, responde 400
      transform: true, // aplica los @Transform (trim, minúsculas)
    }),
  );

  return app;
}
