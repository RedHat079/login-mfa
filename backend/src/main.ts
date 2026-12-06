import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Todas las rutas viven bajo /api (nginx y el proxy de Angular mandan /api aquí).
  app.setGlobalPrefix('api');
  // Cierra conexiones limpiamente cuando Docker detiene el contenedor.
  app.enableShutdownHooks();

  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
