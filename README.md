# login-mfa

Sistema de autenticación con segundo factor (TOTP): registro, login con contraseña + código de una app autenticadora, pantalla protegida y logout.

**Stack:** Angular 22 · NestJS 12 · PostgreSQL 18 · Prisma 7 · Docker Compose · nginx

> 🚧 En construcción. Fase actual: **1, esqueleto** (frontend → backend → base de datos conectados).

## Cómo levantarlo

Requisitos: Docker con Compose.

```bash
cp .env.example .env        # luego cambia los valores (ver comentarios del archivo)
docker compose up --build
```

Abre http://localhost:8080. Debe mostrar "Backend y base de datos funcionando".

## Arquitectura

```
Navegador ──► nginx (:8080) ──► /        archivos de Angular
                         └──► /api/*  ──► NestJS (:3000, no expuesto) ──► PostgreSQL
```

- **Un solo origen:** nginx sirve el frontend y reenvía `/api` al backend, así las cookies de sesión funcionan sin CORS.
- **`migrate`:** un contenedor de una sola vez aplica las migraciones de Prisma antes de que arranque el backend.
- **Puertos:** solo `127.0.0.1:8080` (web) y `127.0.0.1:5432` (base de datos, para desarrollo) se publican, y solo en la máquina local.

## Desarrollo local sin Docker (opcional)

```bash
docker compose up -d db               # solo la base de datos
cd backend && npm install && npx prisma migrate dev && npm run start:dev
cd frontend && npm install && npm start   # http://localhost:4200 (proxy /api → :3000)
```

## Tests

```bash
cd backend && npm test          # unitarios
cd backend && npm run test:e2e  # e2e (requiere la base de datos levantada)
```

## Decisiones de seguridad

Se documentan aquí al implementarse en cada fase.

## Limitaciones conocidas

- **Enumeración de cuentas en el registro:** si el correo ya existe, el registro responde `409`. Eso permite saber qué correos están registrados. La solución completa es verificar el correo por email (fuera de alcance por ahora); se mitiga con rate limiting.
