# login-mfa

Sistema de autenticación con segundo factor (TOTP): registro, login con contraseña + código de una app autenticadora, pantalla protegida y logout.

**Stack:** Angular 22 · NestJS 12 · PostgreSQL 18 · Prisma 7 · Docker Compose · nginx

> 🚧 En construcción. Fase actual: **2, registro y login con contraseña**. El segundo factor (MFA) llega en la fase 3.

## Cómo levantarlo

Requisitos: Docker con Compose.

```bash
cp .env.example .env        # luego cambia los valores (ver comentarios del archivo)
docker compose up --build
```

Abre http://localhost:8080 y crea una cuenta.

> Las cookies son `Secure`. Chrome y Firefox las aceptan en `http://localhost`; Safari no. En producción todo va por HTTPS.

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

| Amenaza | Defensa |
|---|---|
| Robo de la base de datos | Contraseñas con **argon2id**; de las sesiones solo se guarda el **SHA-256** del token |
| Adivinar contraseñas débiles | Mínimo 12 caracteres (NIST 800-63B); el rate limiting llega en la fase 5 |
| Enumerar correos en el login | Mismo `401` y mismo mensaje en ambos casos; si el correo no existe se verifica igual contra un hash falso para que **el tiempo de respuesta sea el mismo** |
| Robo de sesión por XSS | Cookie `__Host-sid` **HttpOnly** (JavaScript no la lee), **Secure**, **SameSite=Strict** |
| CSRF | SameSite=Strict + **doble envío firmado** (cookie `XSRF-TOKEN` + header `X-XSRF-TOKEN`, HMAC con `SESSION_SECRET`) |
| Fijación de sesión | Token **nuevo** cada vez que cambia el nivel de acceso (registro, login) |
| La contraseña sola da acceso | Sesiones por **etapas**: solo `AUTHENTICATED` (contraseña + MFA) abre rutas protegidas |
| Olvidar proteger una ruta nueva | Guard global **seguro por defecto**: toda ruta exige sesión salvo `@Public()` explícito |
| Asignación masiva (`"mfaEnabled": true` en el registro) | DTOs con `whitelist` + `forbidNonWhitelisted`: campos extra → `400` |
| Logout que no cierra nada | La sesión se **borra en el servidor**, no solo la cookie |

## Limitaciones conocidas

- **Enumeración de cuentas en el registro:** si el correo ya existe, el registro responde `409`. Eso permite saber qué correos están registrados. La solución completa es verificar el correo por email (fuera de alcance por ahora); se mitiga con rate limiting.
