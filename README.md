# login-mfa

Autenticación web con **MFA obligatorio**: registro, login con contraseña + código TOTP, códigos de recuperación, ajustes de seguridad con "modo sudo" y gestión de sesiones. Proyecto de portafolio centrado en **decisiones de seguridad explicables**.

**Stack:** Angular 22 · NestJS 12 · PostgreSQL 18 · Prisma 7 · nginx · Docker Compose

**Tests:** backend 17 unitarios + 79 e2e · frontend 13 · `npm audit`: 0 vulnerabilidades

---

## Índice

1. [Cómo levantarlo](#cómo-levantarlo)
2. [Qué puedes probar](#qué-puedes-probar)
3. [Arquitectura](#arquitectura)
4. [API](#api)
5. [Decisiones de seguridad](#decisiones-de-seguridad)
6. [OWASP Top 10:2025](#owasp-top-102025)
7. [OWASP ASVS 5.0](#owasp-asvs-50)
8. [Riesgos abiertos](#riesgos-abiertos-priorizados)
9. [Limitaciones conocidas](#limitaciones-conocidas)
10. [Tests](#tests)
11. [Desarrollo con IA](#desarrollo-con-ia-qué-se-revisó)

---

## Cómo levantarlo

Requisitos: Docker con Compose.

```bash
cp .env.example .env     # cambia TODOS los valores (instrucciones dentro del archivo)
docker compose up --build
```

Abre http://localhost:8080.

- Las cookies son `Secure`. Chrome y Firefox las aceptan en `http://localhost`; Safari no.
- Si te bloqueas probando los límites:
  - **Por IP** (registro, login, códigos): `docker compose restart backend` (esos contadores viven en memoria).
  - **Por cuenta** (login y MFA): viven en la base de datos y un reinicio no los borra; vencen solos a los 15 minutos. Para desbloquear ya:
    `docker compose exec db psql -U loginmfa -c 'DELETE FROM "LoginAttempt"; UPDATE "User" SET "mfaFailedCount" = 0, "mfaLastFailureAt" = NULL;'`

<details>
<summary>Desarrollo sin Docker (opcional)</summary>

```bash
docker compose up -d db                     # solo la base de datos
cd backend && npm install && npx prisma migrate dev && npm run start:dev
cd frontend && npm install && npm start     # http://localhost:4200 (proxy /api → :3000)
```
</details>

## Qué puedes probar

Necesitas una app TOTP: Google Authenticator, Aegis, 2FAS…

1. **Regístrate** → escanea el QR → escribe el código → guarda los 10 códigos de recuperación.
2. **Cierra sesión y vuelve a entrar**: contraseña **y** código.
3. **Ataques que deben fallar:**
   - Reutilizar el mismo código → rechazado.
   - 5 códigos incorrectos → vuelves al login.
   - 5 contraseñas incorrectas → la cuenta se bloquea 15 minutos.
   - Registrar el mismo correo → `409` (limitación conocida, ver abajo).
4. **Seguridad de la cuenta** (enlace en la bienvenida):
   - Confirma tu identidad.
   - Regenera tus códigos de recuperación.
   - Cambia tu contraseña.
   - Cambia de app autenticadora.
   - Cierra sesiones de otros dispositivos.

## Arquitectura

```
Navegador ──► nginx :8080 ──► /       Angular (archivos estáticos, CSP estricta)
                         └──► /api/*  NestJS :3000 (no expuesto) ──► PostgreSQL
```

- **Un solo origen:** nginx sirve el frontend y reenvía `/api`. Así las cookies funcionan sin CORS.
- **`migrate`:** un contenedor de una sola vez aplica las migraciones antes de que arranque el backend.
- **Puertos:** solo se publican en `127.0.0.1`, nunca en la red.
- **Backend sin root:** el backend corre como usuario `node`, no como root.

### Flujo de autenticación: sesiones por etapas

```
                    ┌──────────── contraseña correcta ────────────┐
                    │                                             ▼
Registro ──► MFA_SETUP ──(QR + 1.er código)──► AUTHENTICATED ◄──(código o recuperación)── MFA_PENDING
                                                    │
                                          token rotado en cada cambio de etapa
```

**La contraseña sola nunca da acceso.** Solo una sesión `AUTHENTICATED` abre rutas protegidas. Las etapas intermedias duran poco: 15 minutos en `MFA_SETUP` y 5 minutos en `MFA_PENDING`.

### Modelo de datos

| Tabla | Contenido sensible | Cómo se guarda |
|---|---|---|
| `User` | contraseña, secreto TOTP | argon2id · AES-256-GCM (clave fuera de la BD) |
| `Session` | token de sesión | solo su SHA-256 |
| `RecoveryCode` | códigos de recuperación | solo su SHA-256 |

## API

Todas las rutas exigen sesión `AUTHENTICATED` salvo que se indique otra cosa (**seguro por defecto**). Todo `POST`/`DELETE` exige el header CSRF.

| Método | Ruta | Requiere |
|---|---|---|
| GET | `/api/health` | — |
| GET | `/api/auth/session` | — |
| POST | `/api/auth/register` · `/api/auth/login` · `/api/auth/logout` | — |
| POST | `/api/auth/mfa/setup` · `/api/auth/mfa/enable` | etapa `MFA_SETUP` |
| POST | `/api/auth/mfa/verify` · `/api/auth/mfa/recovery` | etapa `MFA_PENDING` |
| GET | `/api/users/me` | sesión completa |
| GET | `/api/account/security` | sesión completa |
| POST | `/api/account/reauth` | sesión completa |
| POST | `/api/account/password` · `/api/account/recovery-codes` · `/api/account/mfa/replace` · `/api/account/mfa/replace/confirm` | sesión completa + **modo sudo** |
| DELETE | `/api/account/sessions/:id` | sesión completa (solo sesiones propias) |
| POST | `/api/account/sessions/revoke-others` | sesión completa |

## Decisiones de seguridad

### Contraseñas y login

| Amenaza | Defensa |
|---|---|
| Robo de la base de datos | Contraseñas con **argon2id** (sal incluida) |
| Contraseñas débiles | Mínimo 12 caracteres, sin reglas de "mayúscula + símbolo" (NIST 800-63B); máximo 128 para evitar DoS al hashear |
| Enumerar correos en el login | Mismo `401` y mismo mensaje en ambos casos. Si el correo no existe, se verifica igual contra un hash falso para que **el tiempo de respuesta sea el mismo** |
| Asignación masiva (`"mfaEnabled": true` en el registro) | DTOs con `whitelist` + `forbidNonWhitelisted`: campos extra → `400` |

### Sesiones

| Amenaza | Defensa |
|---|---|
| Robo de sesión por XSS | Cookie `__Host-sid`: **HttpOnly** (JavaScript no la lee), **Secure**, **SameSite=Strict** |
| CSRF | SameSite=Strict + **doble envío firmado** (cookie `XSRF-TOKEN` + header `X-XSRF-TOKEN`, HMAC) |
| Fijación de sesión | Token **nuevo** cada vez que cambia el nivel de acceso |
| Olvidar proteger una ruta nueva | Guard global **seguro por defecto**: toda ruta exige sesión salvo `@Public()` explícito |
| Logout que no cierra nada | La sesión se **borra en el servidor**, no solo la cookie |
| Sesiones eternas | 30 minutos de inactividad, 8 horas como máximo absoluto; tarea horaria que borra las muertas |
| Inundar de sesiones con una contraseña robada | Tope de 5 sesiones pendientes por usuario, **separado** del de 20 completas: el atacante no desaloja las sesiones del usuario real |

### MFA

| Amenaza | Defensa |
|---|---|
| Contraseña robada | **MFA obligatorio** desde el registro |
| Robo de la BD → generar códigos | Secreto TOTP cifrado con **AES-256-GCM**; la clave está en el entorno, no en la BD. AAD = id del usuario: copiar el secreto a otra fila no sirve |
| Secreto filtrado a terceros | El QR se genera en el servidor, no en un servicio externo |
| Reutilizar un código visto o interceptado | Cada paso TOTP se **consume una sola vez** (actualización atómica) |
| Fuerza bruta de 6 dígitos | **5 intentos por sesión**; luego la sesión se destruye |
| Fuerza bruta del código repartida en muchas sesiones e IPs (con la contraseña ya robada) | **Bloqueo por cuenta**: 10 códigos incorrectos seguidos, sumando todas las sesiones = 15 minutos sin segundo factor, incluso con el código correcto. Los intentos durante el bloqueo no lo alargan. Un código correcto borra el contador. Costo aceptado: quien tenga la contraseña puede bloquear el MFA 15 minutos (queda en el registro) |
| Celular perdido | 10 **códigos de recuperación** de un solo uso, 80 bits de entropía (Crockford Base32), guardados con SHA-256. Al ser aleatorios no necesitan un hash lento |

### Cuenta

| Amenaza | Defensa |
|---|---|
| Computadora desbloqueada o cookie robada | **Modo sudo** (como GitHub): cambiar el MFA o los códigos exige contraseña + código y abre una ventana de 5 minutos |
| Celular robado | Cambiar de app **cierra todas las demás sesiones**. El secreto viejo sigue valiendo hasta confirmar el nuevo, para que no quedes fuera de tu cuenta |
| Contraseña robada o filtrada | **Cambio de contraseña** con modo sudo **y** la contraseña actual (una sesión ajena dentro de la ventana sudo tampoco basta). Cierra **todas** las demás sesiones, también las que estén a medias del login, y termina el modo sudo. Rechaza reutilizar la misma contraseña. Una actual incorrecta cuenta en el límite de 5 intentos de la sesión |
| IDOR: cerrar sesiones ajenas cambiando el id | La consulta filtra por id de sesión **y** por id de usuario; si no es tuya responde `404` sin confirmar que existe |

### Abuso y navegador

| Amenaza | Defensa |
|---|---|
| Fuerza bruta desde una IP | **Rate limiting** por IP y por ruta: registro 5/h, login 10/15 min, códigos 10/15 min, resto 120/min → `429` + `Retry-After` |
| Botnet contra una cuenta | **Bloqueo por cuenta**: 5 fallos desde cualquier IP = 15 minutos, incluso con la contraseña correcta. También aplica a correos inexistentes, así que no revela cuáles existen. Persiste en la BD (sobrevive a reinicios, atómico con varias instancias) y guarda solo el hash del correo |
| Falsificar `X-Forwarded-For` | nginx agrega la IP real y el backend confía en **un solo** proxy. Probado: 11 IPs falsas → la petición 11 recibe `429` |
| XSS | Angular escapa todo por defecto + **CSP estricta** sin `'unsafe-inline'` ni `'unsafe-eval'`. Probado: un `<script>` inyectado no se ejecuta |
| Clickjacking | `frame-ancestors 'none'` + `X-Frame-Options: DENY` |
| Otras cabeceras | `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, COOP. La API usa CSP `default-src 'none'` y no revela `X-Powered-By` |
| Cuerpos enormes | 10 KB en el backend y 16 KB en nginx → `413` |
| Datos sensibles en caché | `Cache-Control: no-store` en toda la API |

## OWASP Top 10:2025

✅ cubierto · 🟡 parcial · 🔴 abierto

| Categoría | Estado | Qué hay | Qué falta |
|---|---|---|---|
| **A01** Broken Access Control | ✅ | Guard global seguro por defecto, sesiones por etapas, protección IDOR, modo sudo | Roles y permisos (fuera de alcance) |
| **A02** Security Misconfiguration | 🟡 | CSP y cabeceras, `server_tokens off`, puertos solo en localhost, backend sin root, la app no arranca si falta un secreto o tiene el valor de ejemplo | La app usa un **usuario superusuario** de PostgreSQL; falta HSTS |
| **A03** Software Supply Chain Failures | 🟡 | Lockfiles, `npm audit` en 0, scripts de instalación bloqueados salvo los aprobados (`allowScripts`), overrides puntuales, telemetría del CLI eliminada | CI con auditoría automática, Dependabot, imágenes fijadas por digest, SBOM |
| **A04** Cryptographic Failures | 🟡 | argon2id, AES-256-GCM con AAD, HMAC, tokens de 256 bits con `crypto.randomBytes` | **TLS** (solo hay local), procedimiento de rotación de claves (el formato `v1.` ya lo permite) |
| **A05** Injection | ✅ | Prisma con consultas parametrizadas, validación de entrada con DTOs, Angular escapa por defecto + CSP | — |
| **A06** Insecure Design | 🟡 | Modelo de amenazas (tablas de arriba), MFA obligatorio, etapas, límites por IP y por cuenta | Verificación de correo, proceso de recuperación si se pierden celular **y** códigos |
| **A07** Authentication Failures | ✅ | Todo el apartado de [decisiones de seguridad](#decisiones-de-seguridad) | Comprobar contraseñas filtradas (HIBP), passkeys |
| **A08** Software or Data Integrity Failures | 🟡 | Códigos de un solo uso con actualizaciones atómicas, CSRF, migraciones versionadas | CI que bloquee merges sin tests, firma de commits e imágenes |
| **A09** Security Logging and Alerting Failures | 🟡 | Tabla `AuditEvent` (solo inserta): registro, login, fallos de código, bloqueos, sudo, cambios de MFA y revocaciones, con IP y navegador. Sin contraseñas, códigos ni tokens; el correo de un login fallido va con hash | **Alertas** sobre esos eventos; leer el registro desde la app; retención |
| **A10** Mishandling of Exceptional Conditions | 🟡 | Falla cerrado: guard que niega por defecto, un descifrado o verificación que falla nunca da acceso, validación de configuración al arrancar; errores `500` sin detalles internos | Filtro de excepciones propio con logging; algunos `400` repiten el mensaje del parser de JSON |

## OWASP ASVS 5.0

Revisión **por capítulos** frente al nivel 1. No es una auditoría formal requisito por requisito.

| Capítulo | Estado | Notas |
|---|---|---|
| V1 Encoding and Sanitization | ✅ | Angular escapa la salida; Prisma parametriza |
| V2 Validation and Business Logic | ✅ | DTOs estrictos; límites de intentos en la lógica de negocio |
| V3 Web Frontend Security | ✅ | CSP estricta, cookies `__Host-`, anti-clickjacking |
| V4 API and Web Service | ✅ | CSRF, `Content-Type` JSON, límites de tamaño, `no-store` |
| V6 Authentication | ✅ | Ver [decisiones](#decisiones-de-seguridad). Falta: contraseñas filtradas |
| V7 Session Management | ✅ | Tokens aleatorios con hash, rotación, inactividad, logout real, revocación |
| V8 Authorization | ✅ | Seguro por defecto, IDOR, modo sudo |
| V11 Cryptography | 🟡 | Algoritmos correctos; falta procedimiento de rotación de claves |
| V12 Secure Communication | 🔴 | Sin TLS en local; se resuelve al desplegar |
| V13 Configuration | 🟡 | Secretos fuera del código y validados; falta usuario de BD con mínimo privilegio |
| V14 Data Protection | ✅ | Datos sensibles con hash o cifrados; la API nunca devuelve hashes ni secretos |
| V15 Secure Coding and Architecture | 🟡 | Dependencias auditadas; falta CI |
| V16 Security Logging and Error Handling | 🟡 | Errores genéricos y registro de auditoría; faltan alertas y un filtro de excepciones propio |
| V5, V9, V10, V17 | N/A | Sin subida de archivos, sin JWT, sin OAuth, sin WebRTC |

## Riesgos abiertos (priorizados)

| Prioridad | Riesgo | Propuesta |
|---|---|---|
| 🟠 Media | El registro de auditoría existe pero nadie lo mira | Alertas (ráfagas de `LOGIN_FAILURE` / `MFA_LOCKED`) y pantalla de consulta |
| 🔴 Alta | La app se conecta a PostgreSQL como superusuario | Un rol con solo `SELECT/INSERT/UPDATE/DELETE` para la app; otro rol para las migraciones |
| 🔴 Alta | Sin HTTPS fuera de local | TLS en el despliegue (Let's Encrypt), HSTS, `upgrade-insecure-requests` |
| 🟠 Media | No se comprueban contraseñas filtradas | API de Have I Been Pwned con k-anonimato (no se envía la contraseña) |
| 🟠 Media | Correo sin verificar (y el `409` del registro) | Verificación por email; el registro respondería siempre igual |
| 🟠 Media | Si se pierden el celular **y** los códigos, no hay salida | Proceso de soporte con verificación de identidad |
| 🟠 Media | Secretos en `.env` sin rotación | Gestor de secretos + procedimiento de rotación de `MFA_ENCRYPTION_KEY` |
| 🟢 Baja | Los límites **por IP** siguen en memoria (los de cuenta ya están en la BD) | Redis si hay más de una instancia |
| 🟢 Baja | Imágenes por tag; sin CI ni Dependabot | Digests fijos, pipeline con tests + `npm audit` |
| 🟢 Baja | Sin aviso al usuario de cambios de seguridad | Correo al cambiar MFA, regenerar códigos o iniciar sesión desde un dispositivo nuevo |

## Limitaciones conocidas

- **Enumeración de cuentas en el registro:** si el correo ya existe, responde `409`. La solución completa es verificar el correo (pendiente). Está mitigada con **5 registros por hora por IP**. Hay un test e2e que la demuestra.
- **Bloqueo por cuenta como DoS:** alguien que conozca tu correo puede bloquear tu login 15 minutos. Es temporal, y se prefirió a permitir fuerza bruta distribuida.
- **Límites por IP en memoria:** sirven para una sola instancia y se reinician con el backend. Los bloqueos por cuenta (login y MFA) viven en PostgreSQL y no tienen esta limitación.
- **En local todos comparten IP:** detrás de Docker todas las peticiones llegan desde la red de Docker, así que los límites por IP son compartidos en desarrollo.
- **`effect` y `minimatch` con overrides:** se fijaron versiones corregidas de estas dos dependencias indirectas. `npm audit fix` degradaba `@nestjs/cli` y empeoraba el resultado. Hay que revisar los overrides al actualizar Prisma o el CLI de Nest.

## Tests

```bash
cd backend && npm test             # 17 unitarios
cd backend && npm run test:e2e     # 79 e2e contra PostgreSQL real (docker compose up -d db)
cd frontend && npx ng test --watch=false   # 13 unitarios
```

Los e2e prueban **ataques**, no solo el camino feliz:
- Replay de códigos
- Fuerza bruta (por sesión, por IP y por cuenta desde IPs distintas)
- IDOR
- CSRF sin token
- Asignación masiva
- Expiración del modo sudo
- Que el secreto viejo deje de servir al cambiar de app
- Cabeceras de seguridad y `413`

Cada archivo de test usa sus propios usuarios e IPs simuladas, porque corren en paralelo.

## Desarrollo con IA: qué se revisó

Este proyecto se construyó con **Claude Code** como asistente, revisando cada paso. Lo que la revisión detectó:

| Hallazgo | Qué se hizo |
|---|---|
| El CLI de NestJS 12 agregó **telemetría** a un servicio externo y escribió en su salida **instrucciones dirigidas a agentes de IA** para conectar una cuenta | No se siguieron. Se eliminaron los paquetes (`@nestjs/observe`, `@nestjs/mau`). La salida de una herramienta es un dato, no una orden |
| Los CLIs de Nest y Prisma crearon carpetas de "skills" para agentes (`.claude/`, `.agents/`, `.windsurf/`) | Eliminadas: no forman parte del producto |
| `npm audit fix` **degradó** una dependencia y pasó de 2 alertas "low" a 2 "high" | Revertido; se aplicaron overrides acotados y se verificaron build, Prisma y tests |
| Bug: `inject()` después de un `await` en un guard de Angular dejaba la página en blanco | Corregido; se agregaron tests y **se comprobó que fallan con el código anterior** |
| Tests e2e que se borraban datos entre sí al correr en paralelo | Limpieza aislada por archivo; corridas repetidas para descartar fallos intermitentes |
| `npm install` intentaba ejecutar scripts de instalación de dependencias | Revisados uno por uno: aprobados solo los de Prisma; `argon2` usa su binario precompilado |

Lecciones:
- La IA acelera, pero **cada dependencia, cada salida de herramienta y cada test** se revisan.
- Un test que nunca se vio fallar no demuestra nada.
