# login-mfa

[![CI](https://github.com/RedHat079/login-mfa/actions/workflows/ci.yml/badge.svg)](https://github.com/RedHat079/login-mfa/actions/workflows/ci.yml)

Autenticación web con **MFA (TOTP) opcional para cuentas normales y obligatorio para quien administra**: registro con verificación de correo, login con contraseña + código TOTP, recuperación de contraseña, códigos de recuperación, ajustes de seguridad con "modo sudo", gestión de sesiones y **administración de cuentas con roles y permisos al estilo IAM**. Proyecto de portafolio centrado en **decisiones de seguridad explicables**.

**Stack:** Angular 22 · NestJS 12 · PostgreSQL 18 · Prisma 7 · nginx · Docker Compose

**Tests:** backend 595 unitarios + 481 e2e · frontend 102 · `npm audit`: 0 vulnerabilidades · todo se ejecuta en **cada push** (GitHub Actions)

---

## Índice

1. [Cómo levantarlo](#cómo-levantarlo)
2. [Qué puedes probar](#qué-puedes-probar)
3. [Arquitectura](#arquitectura)
4. [API](#api)
5. [Decisiones de seguridad](#decisiones-de-seguridad)
6. [Roles y permisos](#roles-y-permisos-modelo-iam) · [Perfiles y entradas](#perfiles-y-entradas)
7. [OWASP Top 10:2025](#owasp-top-102025)
8. [OWASP ASVS 5.0](#owasp-asvs-50)
9. [Riesgos abiertos](#riesgos-abiertos-priorizados)
10. [Limitaciones conocidas](#limitaciones-conocidas)
11. [Tests](#tests)
12. [Desarrollo con IA](#desarrollo-con-ia-qué-se-revisó)
13. [Organizaciones (capacitación contra phishing)](#organizaciones-servicio-de-capacitación-contra-phishing) · [Base de datos con privilegios mínimos](#base-de-datos-con-privilegios-mínimos) · [Copias de seguridad](#copias-de-seguridad-y-recuperación)

---

## Cómo levantarlo

Requisitos: Docker con Compose.

```bash
cp .env.example .env     # cambia TODOS los valores (instrucciones dentro del archivo, incluidas las contraseñas de los roles de la base)
docker compose up --build
```

Abre http://localhost:8080. Los correos (verificación, avisos) llegan a la bandeja de desarrollo de **Mailpit**: http://localhost:8025. Nada sale de tu máquina.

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

1. **Regístrate** → abre el enlace del correo en Mailpit (http://localhost:8025) → inicia sesión → escanea el QR → escribe el código → guarda los 10 códigos de recuperación.
2. **Cierra sesión y vuelve a entrar**: contraseña **y** código.
3. **Ataques que deben fallar:**
   - Reutilizar el mismo código → rechazado.
   - 5 códigos incorrectos → vuelves al login.
   - 5 contraseñas incorrectas → la cuenta se bloquea 15 minutos.
   - Registrar un correo que ya tiene cuenta → la respuesta es idéntica (no revela que existe); el dueño recibe un aviso en su bandeja.
   - Iniciar sesión antes de abrir el enlace → `403`.
   - Abrir dos veces el mismo enlace → el segundo falla.
   - **Recuperar la contraseña** ("¿Olvidaste tu contraseña?"): el enlace llega a Mailpit; además del enlace pide un código de tu app (o de recuperación). Con 5 códigos incorrectos el enlace se anula.
4. **Perfiles:** al registrarte elige *para mí*, *para mi empresa* o *me invitó mi empresa*; la bienvenida cambia según tu perfil. Para el **equipo de la plataforma**, da el rol con `docker compose exec backend node dist/cli/grant-role.js correo OWNER` y entra por **http://localhost:8080/staff/login** (por `/login` se rechaza).
5. **Seguridad de la cuenta** (enlace en la bienvenida):
   - Confirma tu identidad.
   - Regenera tus códigos de recuperación.
   - Cambia tu contraseña.
   - Cambia de app autenticadora.
   - Cierra sesiones de otros dispositivos.

## Arquitectura

```
Navegador ──► nginx :8080 ──► /       Angular (archivos estáticos, CSP estricta)
                         └──► /api/*  NestJS :3000 (no expuesto) ──► PostgreSQL
                                                   └──► SMTP ──► Mailpit :8025 (desarrollo)
```

- **Un solo origen:** nginx sirve el frontend y reenvía `/api`. Así las cookies funcionan sin CORS.
- **`migrate`:** un contenedor de una sola vez aplica las migraciones antes de que arranque el backend.
- **Puertos:** solo se publican en `127.0.0.1`, nunca en la red.
- **Backend sin root:** el backend corre como usuario `node`, no como root.

### Flujo de autenticación: sesiones por etapas

```
Registro ──► (sin sesión) ──► enlace del correo ──► cuenta verificada
                                                          │
                                                       login con contraseña
                                                          ▼
                    ┌── MFA sin configurar ──► MFA_SETUP ──(QR + 1.er código)──┐
                    │                                                           ▼
                    └── MFA activo ──────► MFA_PENDING ──(código o recuperación)──► AUTHENTICATED
                                                token rotado en cada cambio de etapa
```

**El MFA es opcional para cuentas personales y empleados** (entran con la contraseña y reciben un recordatorio en pantalla y por correo cada `MFA_REMINDER_DAYS` días, 14 por defecto). **Es obligatorio** para el equipo de la plataforma y para quien administra una empresa, sus campañas o ve sus resultados. Activarlo desde Ajustes exige confirmar la contraseña, cierra las demás sesiones y avisa por correo. Donde es obligatorio o está activo, la contraseña sola nunca da acceso. Solo una sesión `AUTHENTICATED` abre rutas protegidas. Las etapas intermedias duran poco: 15 minutos en `MFA_SETUP` y 5 minutos en `MFA_PENDING`.

### Modelo de datos

| Tabla | Contenido sensible | Cómo se guarda |
|---|---|---|
| `User` | contraseña, secreto TOTP | argon2id · AES-256-GCM (clave fuera de la BD) |
| `Session` | token de sesión | solo su SHA-256 |
| `EmailToken` | enlaces del correo (verificar, recuperar contraseña) | solo su SHA-256 |
| `RecoveryCode` | códigos de recuperación | solo su SHA-256 |
| `KnownDevice` | token de la cookie de dispositivo | solo su SHA-256 |
| `Organization` · `OrgDomain` · `Membership` · `OrgInvitation` | empresas, dominios (con su código de verificación), pertenencia y rol, invitaciones | sin secretos; las invitaciones no llevan enlace secreto |
| `LessonProgress` · `TrainingAssignment` | progreso por persona y lección (intentos, mejor nota, aprobada), lecciones que asigna cada empresa | sin secretos; las respuestas correctas viven solo en el código del servidor |

## API

Todas las rutas exigen sesión `AUTHENTICATED` salvo que se indique otra cosa (**seguro por defecto**). Todo `POST`/`DELETE` exige el header CSRF.

| Método | Ruta | Requiere |
|---|---|---|
| GET | `/api/health` | — |
| GET | `/api/auth/session` | — (etapa y entrada de la sesión: `MEMBER` o `STAFF`) |
| POST | `/api/auth/register` · `/api/auth/login` · `/api/auth/logout` | — (`register` acepta `intent`: `PERSONAL`, `ORGANIZATION` o `INVITED`; `login` acepta `portal`: `MEMBER` por defecto o `STAFF`) |
| POST | `/api/auth/verify-email` · `/api/auth/resend-verification` | — |
| POST | `/api/auth/forgot-password` · `/api/auth/reset-password` | — |
| POST | `/api/auth/mfa/setup` · `/api/auth/mfa/enable` | etapa `MFA_SETUP`, o sesión completa con la contraseña confirmada |
| POST | `/api/auth/mfa/verify` · `/api/auth/mfa/recovery` | etapa `MFA_PENDING` |
| GET | `/api/users/me` | sesión completa, cualquier entrada (incluye `role` y `profile`: perfil, entrada, intención, organización e invitaciones pendientes; solo informativo) |
| GET | `/api/account/security` | sesión completa |
| POST | `/api/account/reauth` | sesión completa |
| POST | `/api/account/password` · `/api/account/recovery-codes` · `/api/account/mfa/replace` · `/api/account/mfa/replace/confirm` | sesión completa + **modo sudo** |
| GET | `/api/account/export` | sesión completa + **modo sudo**; 5 por hora (copia de mis datos en JSON, `no-store`) |
| POST | `/api/account/delete` | sesión completa + **modo sudo** + `{ "confirm": "ELIMINAR" }` (elimina la cuenta) |
| DELETE | `/api/account/sessions/:id` | sesión completa (solo sesiones propias) |
| POST | `/api/account/sessions/revoke-others` | sesión completa |
| DELETE | `/api/account/devices/:id` | sesión completa (olvidar un dispositivo conocido; solo propios, `404` si no) |
| POST | `/api/account/devices/forget-others` | sesión completa (olvida todos menos el actual) |
| GET | `/api/admin/users` · `/api/admin/users/:id` | permiso `user:read` |
| POST | `/api/admin/users/:id/disable` · `/enable` | `user:disable` / `user:enable` + **modo sudo** |
| POST | `/api/admin/users/:id/revoke-sessions` | `session:revoke` + **modo sudo** |
| POST | `/api/admin/users/:id/role` | `role:assign` + **modo sudo** (solo OWNER) |
| POST | `/api/admin/users/:id/mfa-reset` | `mfa:reset-request` + **modo sudo** (pide el restablecimiento) |
| GET | `/api/admin/mfa-resets` | `mfa:reset-read` |
| POST | `/api/admin/mfa-resets/:id/approve` · `/reject` | `mfa:reset-approve` + **modo sudo** (otra persona distinta) |
| GET | `/api/admin/audit` | permiso `audit:read` |
| GET | `/api/org` | sesión completa (mi organización, mi rol, mis invitaciones) |
| POST | `/api/org` · `/api/org/cancel` · `/api/org/leave` · `/api/org/notice/accept` | sesión completa (solicitar, retirar la solicitud, salir, aceptar el aviso) |
| POST | `/api/org/my-invitations/:id/accept` · `/decline` | sesión completa; solo la persona a quien va dirigida (su correo verificado) |
| POST | `/api/org/settings` · `/api/org/domains` · `/api/org/domains/:id/verify` · `/api/org/members/invite` · `/api/org/members/:id/role` | rol de la organización + **modo sudo** |
| POST | `/api/org/members/:id/archive` · `/reactivate` | **`member:archive`** + **modo sudo** (baja reversible y alta de nuevo) |
| POST | `/api/org/members/:id/transfer-admin` | **`member:transfer`** + **modo sudo** (traspasar la administración) |
| DELETE | `/api/org/domains/:id` · `/api/org/members/:id` · `/api/org/invitations/:id` | rol de la organización + **modo sudo** |
| GET | `/api/org/domains` · `/api/org/members` · `/api/org/audit` | rol de la organización (ver la matriz) |
| GET | `/api/training/lessons` · `/api/training/lessons/:id` | sesión completa (biblioteca con tu estado; lección sin respuestas correctas) |
| POST | `/api/training/lessons/:id/quiz` | sesión completa; 30 por hora; devuelve nota y explicaciones |
| GET | `/api/org/training/assignments` · `/api/org/training/report` | rol de la organización con `training:report` (el reporte se audita) |
| POST | `/api/org/training/assign` · DELETE `/api/org/training/assign/:lessonId` | `training:assign` + **modo sudo**, organización activa |
| GET · POST | `/api/org/simulations/campaigns` | `campaign:read` (lectura) · `campaign:manage` (preparar; sudo, organización activa) |
| POST | `/api/org/simulations/campaigns/:id/approve` | `campaign:approve` (solo administrador, **otra persona distinta de quien la preparó**; sudo) |
| POST | `/api/org/simulations/campaigns/:id/pause` · `cancel` · `/emergency-stop` | `campaign:stop` (sin sudo, funciona aunque la organización esté suspendida) |
| POST | `/api/org/simulations/campaigns/:id/resume` | `campaign:manage` (sudo) |
| GET | `/api/org/simulations/campaigns/:id/results` | `campaign:read`; respeta la visibilidad y el mínimo de 3 personas; auditado |
| POST | `/api/sim/click/:token` · `/api/sim/report/:token` | **Pública**: el enlace secreto del correo es la llave; filtra robots; 60 cada 15 min por IP |
| GET | `/api/org/simulations/templates` · `/api/org/simulations/templates/:id` | `template:read` (administrador o gestor de campañas, organización activa); solo lectura, sin enlaces reales |
| GET | `/api/admin/orgs` | permiso `org:list` |
| POST | `/api/admin/orgs/:id/approve` · `/reject` | `org:approve` + **modo sudo** (otra persona distinta de quien la solicitó) |
| POST | `/api/admin/orgs/:id/suspend` · `/reactivate` | `org:suspend` + **modo sudo** |
| GET | `/api/admin/plans` | `org:list` (catálogo de planes, solo lectura) |
| POST | `/api/admin/orgs/:id/subscription` | **`billing:manage`** + **modo sudo** (asignar plan, puestos, estado y fechas) |
| GET | `/api/admin/orgs/:id/subscription/history` | `org:list` (historial comercial de esa empresa) |

## Decisiones de seguridad

### Contraseñas y login

| Amenaza | Defensa |
|---|---|
| Robo de la base de datos | Contraseñas con **argon2id** (sal incluida) |
| Contraseñas débiles | Mínimo 12 caracteres, sin reglas de "mayúscula + símbolo" (NIST 800-63B); máximo 128 para evitar DoS al hashear |
| Enumerar correos en el login | Mismo `401` y mismo mensaje en ambos casos. Si el correo no existe, se verifica igual contra un hash falso para que **el tiempo de respuesta sea el mismo** |
| Enumerar cuentas por el registro | El registro responde **siempre lo mismo** (`202`, "revisa tu correo") exista o no el correo, y calcula el hash igual, para que el tiempo tampoco lo delate. Quien lo averigua es el dueño del correo: recibe un aviso. Nadie recibe sesión al registrarse |
| "Reservar" el correo de otra persona (pre-hijacking) | Una cuenta sin verificar la reemplaza quien se registra después con ese correo (contraseña y nombre nuevos, enlace anterior anulado). Solo el dueño del buzón puede verificar, y abrir el enlace **no inicia sesión**: hay que conocer la contraseña |
| Enlaces de correo robados o reutilizados | Token de 256 bits, **solo su SHA-256 en la BD**, un solo uso (reclamo atómico), 24 h, y solo vale el del último correo. Va en el fragmento `#token=` (no llega a logs de nginx) y se confirma con un **botón** (los escáneres de enlaces no lo consumen). Mensaje idéntico si es falso, vencido o usado |
| Bombardear la bandeja de una víctima | Máximo 3 correos por hora por cuenta (verificación y avisos), más el límite por IP. La respuesta no cambia, así que el tope tampoco se puede detectar |
| Inyección en el correo | Asuntos fijos, sin datos del usuario; todo dato del usuario (nombre, navegador) se escapa en el HTML |
| Asignación masiva (`"mfaEnabled": true` en el registro) | DTOs con `whitelist` + `forbidNonWhitelisted`: campos extra → `400` |

### Sesiones

| Amenaza | Defensa |
|---|---|
| Robo de sesión por XSS | Cookie `__Host-sid`: **HttpOnly** (JavaScript no la lee), **Secure**, **SameSite=Strict** |
| CSRF | SameSite=Strict + **doble envío firmado** (cookie `XSRF-TOKEN` + header `X-XSRF-TOKEN`, HMAC) |
| Fijación de sesión | Token **nuevo** cada vez que cambia el nivel de acceso |
| Olvidar proteger una ruta nueva | Guard global **seguro por defecto**: toda ruta exige sesión salvo `@Public()` explícito |
| Logout que no cierra nada | La sesión se **borra en el servidor**, no solo la cookie |
| Sesiones eternas | 30 minutos de inactividad, 8 horas como máximo absoluto (**equipo de la plataforma: 15 minutos y 4 horas**); tarea horaria que borra las muertas |
| Inundar de sesiones con una contraseña robada | Tope de 5 sesiones pendientes por usuario, **separado** del de 20 completas: el atacante no desaloja las sesiones del usuario real |

### MFA

| Amenaza | Defensa |
|---|---|
| Contraseña robada | MFA obligatorio para cuentas con poder; para el resto es opcional, con recordatorios y aviso de navegador nuevo. **Riesgo aceptado:** sin MFA, una contraseña robada da acceso a esa cuenta |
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
| Quien compromete tu **correo** toma la cuenta | **Recuperar la contraseña exige el segundo factor además del enlace**: un código de la app o uno de recuperación. Si bastara el correo, el MFA se saltaría. (Sin MFA activo, el correo basta: es el precio de que sea opcional.) Restablecer no inicia sesión |
| Adivinar el código usando el enlace de recuperación | **5 códigos incorrectos por enlace** y el enlace se anula; además **suman al bloqueo por cuenta** (10 = 15 min), así que pedir enlaces nuevos no reinicia el contador. Un código TOTP ya usado se rechaza |
| Enlace de recuperación robado o reutilizado | Vale **30 minutos**, un solo uso (reclamo atómico), solo el último correo, y solo sirve para su propósito (un enlace de verificación no restablece contraseñas, ni al revés). Mensaje idéntico si es falso, vencido o usado |
| Enumerar cuentas con "olvidé mi contraseña" | Respuesta idéntica y **duración mínima fija (300 ms)** exista o no la cuenta; solo las cuentas verificadas reciben correo, con tope de 3 por hora |
| Atacante que ya tenía la contraseña vieja o una sesión | Al restablecer se **cierran todas las sesiones** (también los logins a medias), se levantan los bloqueos (el dueño acaba de demostrar quién es) y se avisa por correo |
| Alguien ya dentro cambia tu seguridad | **Aviso por correo** (con IP y dispositivo) al cambiar la contraseña, la app autenticadora o los códigos de recuperación. Sin enlaces ni secretos en el mensaje |
| Entran con tu contraseña y tu código MFA robados | **Aviso de dispositivo nuevo**: tras un acceso completo, si el navegador no trae la cookie de dispositivo (`__Host-did`, 180 días, `HttpOnly`, solo su SHA-256 en la BD) que esta cuenta ya conocía, se manda un correo con fecha, IP y navegador y se audita `NEW_DEVICE_LOGIN`. Se reconoce por cookie y no por IP o navegador: esos cambian a diario (falsas alarmas) y se imitan fácil. Una cookie inventada no sirve; activar el MFA (primer acceso) no avisa; restablecer la contraseña o el MFA **olvida todos los dispositivos**; máximo 30 por cuenta; si el correo falla, el login no se rompe. En **Ajustes → Seguridad** se ven (navegador, IP del último acceso, fechas) y se pueden olvidar uno o todos los demás; olvidar no da acceso, solo más avisos, así que no pide modo sudo |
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

## Tus datos: descargar y eliminar la cuenta

Derechos básicos de protección de datos (acceso, portabilidad y supresión), desde **Ajustes → Seguridad**. Las dos acciones exigen **confirmar la identidad** (contraseña + código).

| | Cómo funciona |
|---|---|
| **Descargar mis datos** | Un `.json` con todo lo que se guarda de la cuenta: perfil, sesiones y dispositivos (con IP y navegador), organización, invitaciones, progreso de lecciones y actividad. **Nunca** incluye contraseña, secreto TOTP, hashes ni datos de otras personas (de los eventos se quitan identificadores y correos ajenos). Se sirve con `no-store`, máximo 5 por hora, y queda registrado (`ACCOUNT_EXPORTED`) |
| **Eliminar mi cuenta** | Hay que escribir **ELIMINAR**. Borrado **inmediato e irreversible** de la cuenta y, en cascada, sesiones, dispositivos, códigos, enlaces de correo, pertenencia, progreso, invitaciones a su correo e intentos de inicio de sesión. Se cierra la sesión en todos los dispositivos y llega un **último correo** (si no fue la persona, sabe que alguien tenía su contraseña y su código) |
| Excepciones | El **equipo de la plataforma** no puede eliminarse a sí mismo (`409`): primero un OWNER le quita el rol; así nunca desaparece el último propietario. El **último administrador** de una organización con más gente debe pasar el puesto antes (`409`). Si es la **única persona** de su organización, la organización se elimina con la cuenta |
| Lo que se conserva | El **registro de auditoría** guarda los eventos con el identificador de la cuenta, ya sin nombre ni correo detrás: es la traza de seguridad y la aplicación no puede borrarla (es de solo insertar). Las organizaciones que solicitó conservan quién las solicitó como identificador |

Con el mismo correo se puede crear una cuenta nueva, que empieza de cero.

## Perfiles y entradas

Cuatro perfiles, cada uno con su pantalla de inicio y su área. **El perfil no se elige: se deduce** de datos reales ([`profile.ts`](backend/src/users/profile.ts)).

| Perfil | Cómo se llega | Qué ve |
|---|---|---|
| **Cuenta personal** | Registrarse | Sus lecciones y la seguridad de su cuenta |
| **Empresa** (administrador, gestor de campañas o lector de reportes) | Registrarse "para mi empresa" → solicitar la organización → **la aprueba otra persona de la plataforma** | Su organización según su rol: dominios, miembros, asignar lecciones, resultados, plantillas |
| **Empleado** | **Solo por invitación** a su correo de un dominio verificado | Sus lecciones (y las asignadas), el aviso de su empresa y salir. Nada de gestión |
| **Equipo de la plataforma** (`SUPPORT`, `SECURITY_ADMIN`, `OWNER`) | **No se registra**: el rol lo da otro OWNER desde el panel o el comando del servidor | Solo el panel de administración y su cuenta |

**Al registrarse** se pregunta para qué viene la persona (para mí / para mi empresa / me invitó mi empresa). Esa respuesta (`signupIntent`) **solo cambia la bienvenida**; no concede nada: decir "empresa" no te hace administrador. No existe la opción "soy del equipo": esas cuentas las prepara un administrador.

**Dos entradas:** `/login` para miembros y `/staff/login` para el equipo. Cada sesión recuerda por cuál entró (`Session.portal`).

| Regla | Cómo se aplica |
|---|---|
| Cada mundo por su puerta | Una cuenta del equipo no puede entrar por `/login`, ni una normal por `/staff/login`. La puerta equivocada responde igual que una contraseña mala (`401 Credenciales inválidas`) y cuenta para el bloqueo: ni con la contraseña correcta se averigua quién es del equipo. El motivo real queda solo en el registro |
| Áreas separadas, cerrado por defecto | Toda ruta es **solo de miembros** salvo que se marque `@Portal('STAFF')` (administración) o `@Portal('ANY')` (cuenta propia, MFA, `/users/me`). Una sesión de la otra entrada recibe `403` con el mensaje genérico, y queda en el registro (`wrong-portal`). El guard de permisos también exige la entrada del equipo para ejercer un permiso de la plataforma (defensa en profundidad) |
| Cambiar de mundo cierra sesiones | Si el rol cambia de normal a equipo (o al revés), por la API, por el comando **o directamente en la base de datos**, las sesiones de la otra entrada **dejan de valer en la siguiente petición** (cada petición comprueba que la entrada cuadre con el rol) y se borran |
| Sesiones del equipo más cortas | 15 minutos sin actividad y 4 horas como máximo (miembros: 30 minutos y 8 horas) |
| Separación de funciones | Quien aprueba y suspende empresas **no puede pertenecer a una**: la API (`409`) y el comando se niegan a dar un rol de la plataforma a un miembro, y el equipo no puede solicitar una organización ni aceptar invitaciones (dos barreras: la entrada y el propio servicio) |

> Al desplegar esta versión, las sesiones abiertas de las cuentas del equipo se cierran solas: tienen que volver a entrar por `/staff/login`.

## Roles y permisos (modelo IAM)

Se copia lo más usado de IAM de AWS, a escala de este proyecto. La política completa vive en un solo archivo **puro** ([`policy.ts`](backend/src/authz/policy.ts), sin base de datos ni HTTP), y por eso se prueba entera.

| Concepto IAM | Aquí |
|---|---|
| Permiso `servicio:acción` | `recurso:acción`: `user:read`, `user:disable`, `user:enable`, `session:revoke`, `audit:read`, `role:assign`, `org:list`, `org:approve`, `org:suspend`, `billing:manage` |
| Rol = conjunto de permisos | `USER` · `SUPPORT` · `SECURITY_ADMIN` · `OWNER`. Sin permisos sueltos por usuario: se audita más fácil |
| Denegado por defecto | Lo que ningún rol concede está prohibido. Una ruta de `/admin` **sin permiso declarado** queda cerrada |
| Denegación explícita gana a todo | Nadie actúa sobre sí mismo; nadie actúa sobre un rango igual o superior; OWNER no se concede por la API |
| Condición `MFA presente` | Las acciones que modifican exigen **modo sudo** (contraseña + código hace menos de 5 min) |
| CloudTrail | Toda denegación (`AUTHZ_DENIED`) y toda acción o lectura de administración quedan en la auditoría, con quién y sobre quién |
| Un punto de decisión | `decide()`; el guard y el controlador pasan por `AuthzService` |

**Matriz** (✅ = el rol lo concede; las acciones sobre un usuario además exigen rango estrictamente superior al del objetivo):

| Permiso | USER | SUPPORT | SECURITY_ADMIN | OWNER | Sudo |
|---|:-:|:-:|:-:|:-:|:-:|
| `user:read` | | ✅ | ✅ | ✅ | no |
| `audit:read` | | | ✅ | ✅ | no |
| `user:disable` · `user:enable` | | ✅ | ✅ | ✅ | **sí** |
| `session:revoke` | | ✅ | ✅ | ✅ | **sí** |
| `role:assign` | | | | ✅ | **sí** |
| `mfa:reset-read` | | | ✅ | ✅ | no |
| `mfa:reset-request` | | | ✅ | ✅ | **sí** |
| `mfa:reset-approve` | | | ✅ | ✅ | **sí** |
| `org:list` | | ✅ | ✅ | ✅ | no |
| `org:approve` · `org:suspend` | | | ✅ | ✅ | **sí** |
| `billing:manage` | | | ✅ | ✅ | **sí** |

**Decisiones:**

| Amenaza | Defensa |
|---|---|
| Escalada de privilegios: un administrador se concede más poder | `role:assign` es solo de OWNER; no se puede cambiar el propio rol; **OWNER no se concede por la API**, solo con el comando del servidor, así comprometer una cuenta de administrador nunca fabrica propietarios |
| Cuenta de administrador débil | Un rol de administración exige cuenta **verificada y con MFA activo**, y no desactivada |
| Un administrador menor toca a uno mayor | Jerarquía estricta: ni SUPPORT sobre SECURITY_ADMIN, ni OWNER sobre otro OWNER |
| Un rol que ya no se tiene sigue sirviendo | El rol se lee **de la base de datos en cada petición**, no de la sesión: degradar o desactivar surte efecto en el acto, sin esperar a que caduque la sesión |
| Sesión de administrador robada | Las acciones que modifican exigen modo sudo, que es **por sesión**: otro dispositivo, aunque sea del mismo administrador, no lo hereda |
| Cuenta comprometida o abusiva | **Desactivar** la cuenta cierra todas sus sesiones, bloquea el login (`403 ACCOUNT_DISABLED` solo con contraseña correcta) y la recuperación de contraseña, y una sesión que se colara en una carrera tampoco vale |
| El panel de administración filtra datos | Solo salen campos escogidos (`id, email, name, role...`); nunca hashes, secretos, tokens ni códigos. Un test lo comprueba |
| Abusar de la búsqueda de usuarios | Cada consulta queda registrada, **sin guardar lo que se buscó** (podría ser un correo ajeno) |
| Una cuenta de administrador comprometida le quita el MFA a alguien | **Doble aprobación** (abajo): quien pide el restablecimiento no puede aprobarlo |
| El administrador se entera tarde | Al cambiarle el rol, el afectado recibe un correo |
| Olvidar proteger una ruta nueva | `@AdminArea()` exige declarar `@RequirePermission(...)` en cada ruta; sin él, el guard la rechaza y lo registra |

**Restablecer el MFA con doble aprobación** (quien perdió el celular *y* los códigos de recuperación):

1. Un administrador (SECURITY_ADMIN u OWNER) lo **pide** desde el panel y escribe **cómo comprobó la identidad** del dueño fuera de la app (videollamada, documento...; es obligatorio, 10 a 200 caracteres, y queda guardado).
2. El dueño recibe un correo: "se pidió restablecer tu MFA; aún no se ha hecho". Si no lo esperaba, puede avisar.
3. **Otro administrador distinto** lo **aprueba** (o lo rechaza). Quien lo pidió no puede aprobarlo (`same-person`); solo puede retirarlo.
4. Al aprobar: se borra el MFA y los códigos de recuperación, se cierran todas sus sesiones y se anulan sus enlaces de recuperación de contraseña pendientes (si no, servirían ahora sin segundo factor). En su próximo login el sistema le obliga a configurar el MFA de nuevo.

Reglas: cada paso exige modo sudo; jerarquía estricta (un SECURITY_ADMIN no toca a otro SECURITY_ADMIN ni a un OWNER); la cuenta debe tener MFA; **una sola solicitud pendiente por cuenta**, garantizada por un índice único en la base de datos (aunque lleguen a la vez); caduca a las 24 h; aprobar es atómico (con dos aprobaciones simultáneas, solo una procede). La contraseña no se cambia: quien pierde el celular no ha perdido la contraseña. La app no puede comprobar la identidad por sí sola: **la verificación fuera de la app es responsabilidad de las dos personas**.

**Panel de administración** (`/admin`, enlace "🛠 Administración" en la pantalla de bienvenida para SUPPORT o superior): buscar usuarios, desactivar/activar, cerrar sus sesiones, cambiar roles (solo OWNER), pedir/aprobar restablecimientos de MFA (SECURITY_ADMIN o superior) y consultar la auditoría con filtros (SECURITY_ADMIN o superior). Pide confirmar la identidad (modo sudo) antes de modificar. La interfaz usa el rol solo como **pista** para esconder botones que no servirían; si alguien la manipula, la API responde 403 igual.

**Crear al primer propietario** (nunca por la API ni por el registro). La cuenta debe existir, tener el correo verificado y el MFA activo:

```bash
docker compose exec backend node dist/cli/grant-role.js tu@correo.com OWNER
```

Con `SUPPORT` o `SECURITY_ADMIN` funciona igual; con `USER` quita el rol. Queda en la auditoría sin actor y marcado `via: cli`.

**Salida de emergencia ("root")**: si un OWNER pierde el celular y los códigos de recuperación, nadie desde la web puede restablecerle el MFA (la jerarquía lo impide). Se hace desde el servidor, que no depende de la web:

```bash
docker compose exec backend node dist/cli/reset-mfa.js tu@correo.com
```

Hace lo mismo que la aprobación del panel (borra el MFA y los códigos, cierra sesiones, anula enlaces de recuperación pendientes) y además cierra cualquier solicitud pendiente de esa cuenta. Conserva el rol: en el siguiente login configura el MFA de nuevo y vuelve a administrar. Queda en la auditoría sin actor y marcado `via: cli`. Quien tiene acceso al servidor ya tiene la máxima confianza (igual que para crear un OWNER), así que **protege ese acceso**: es la llave maestra del sistema.

## Organizaciones (servicio de capacitación contra phishing)

Base del servicio donde una **empresa entrena a sus empleados** contra el phishing. Esta sección cubre la **fase 1**; el diseño completo, las decisiones tomadas y las fases siguientes (lecciones, plantillas, simulaciones, reportes) están en **[docs/formacion-phishing.md](docs/formacion-phishing.md)**.

**Dos ejes de roles, independientes:** el rol en la plataforma (`USER`, `SUPPORT`, `SECURITY_ADMIN`, `OWNER`) y el rol dentro de una empresa (`ORG_ADMIN`, `CAMPAIGN_MANAGER`, `REPORT_VIEWER`, `EMPLOYEE`). Los administradores de la plataforma **aprueban y suspenden empresas, pero no ven a sus empleados ni sus resultados**; `SUPPORT` solo puede **mirar** la lista de empresas y sus planes (para atender a quien escribe), sin cambiar nada.

| Defensa | Cómo |
|---|---|
| Una empresa ve datos de otra (IDOR) | **Ninguna ruta lleva el identificador de la organización**: se deduce de quién eres (tu pertenencia, leída de la base en cada petición). Un miembro, dominio o invitación de otra empresa responde `404`, idéntico a uno que no existe. La política (`org-policy.ts`) además rechaza `cross-org` como defensa en profundidad |
| Abusar del servicio para enviar phishing real | Cada empresa se **solicita y la aprueba otra persona** de la plataforma (quien la pidió no puede aprobarla). Solo se invita a correos de un **dominio verificado por DNS** (registro `TXT` en `_loginmfa-verify.<dominio>`), que pertenece a una sola empresa en toda la plataforma (índice único en la base). No valen gmail, outlook, proton... |
| Entrar sin saber qué se registra | Al unirse hay que **aceptar un aviso** (con el nombre de la empresa y qué verá: totales o nombres). Se guarda qué revisión aceptó cada persona; si la empresa cambia la visibilidad de los resultados, **todos deben aceptarlo de nuevo**. Se puede salir cuando se quiera |
| Invitaciones robadas o reutilizadas | Sin enlace secreto: la invitación aparece al iniciar sesión con **ese correo verificado**; 7 días; un uso (reclamo atómico); reinvitar anula la anterior; al aceptar se vuelve a comprobar que el dominio siga verificado y la organización activa. Máximo 200 pendientes y 30 por hora |
| Administrador de empresa comprometido | Todo lo que modifica exige **modo sudo**. No puede actuar sobre sí mismo, y la organización **nunca se queda sin administrador** (también si dos se quitan el rol a la vez: la fila de la organización se bloquea durante el cambio) |
| Alguien dado de baja que sigue entrando | La baja se decide **antes que el rol** en la política: de baja solo quedan mirar la propia situación y salirse, con cualquier rol. Tampoco ocupa puesto, ni recibe simulaciones, ni sale en los informes, ni se le exige MFA por un rol que ya no puede ejercer |
| Empresa que se descontrola | **Suspensión** inmediata: solo lectura y salir. Si está pendiente solo puede preparar nombre y dominios |
| Falta de trazabilidad | Cada acción deja un evento con `orgId`; el administrador de la empresa ve **solo los de la suya** (sin IP ni navegador de las personas y con las decisiones de la plataforma como "Plataforma") |

### Capacitación (fase 2)

Seis lecciones con cuestionario (se aprueba con 80 %), progreso por persona y asignaciones por empresa. Las respuestas correctas **solo existen en el servidor**; los resultados que ve la empresa respetan reglas de privacidad: solo lo que ella asignó, solo personas con el aviso vigente, **sin nombres en modo «totales» y sin cifras si cuentan menos de 3 personas**, y cada consulta queda auditada. Detalle en [docs/formacion-phishing.md](docs/formacion-phishing.md) (sección 7b). Pantallas: **Capacitación** (`/training`, `/training/:id`) para todos y **Capacitación de la organización** (`/org/training`: asignar y ver resultados).

### Plantillas de simulación (fase 3)

Ocho correos de prueba genéricos con **reglas automáticas** (sin marcas reales, sin enlaces ni teléfonos escritos, sin temas delicados, con al menos 3 señales de alarma): si una plantilla las incumple, **el servidor no arranca**. Al renderizarlas se escapa todo, el enlace debe ser `https` sin credenciales y se añade siempre una marca visible de simulacro. Se ven y se previsualizan en `/org/simulations`. Detalle en la sección 7c del [diseño](docs/formacion-phishing.md).

### Campañas de simulación (fase 4)

Una organización prepara una campaña (plantilla + ventana de envío de 1 h a 7 días), **otra persona administradora la aprueba** y el servidor reparte los correos al azar dentro de la ventana. Se mide **clic** y **reporte** (no aperturas: no son fiables), con **filtro de robots** (los filtros antivirus de correo abren los enlaces solos). Quien hace clic llega a una página que le explica qué señales había; quien lo reporta, también. **Nunca se pide ni se guarda lo que la persona escriba.**

| Defensa | Cómo |
|---|---|
| Envío masivo por una sola persona | Doble aprobación (quien prepara no aprueba), con identidad reciente |
| Escribir a gente ajena | Solo miembros con el aviso al día y correo de un dominio verificado, **comprobado otra vez justo antes de cada envío** |
| Frenar | Pausar, cancelar y **freno de emergencia** sin confirmar identidad; suspender la organización detiene el envío; interruptor global `SIMULATIONS_ENABLED=false` |
| Límites | 3–500 personas por campaña, 3 campañas abiertas, 500 correos al día por organización, una simulación por persona cada 3 días |
| Clics falsos | El clic solo cuenta con un POST de la página (un GET no cuenta), sin robots conocidos y no antes de 4 s del envío; lo descartado se cuenta aparte y se muestra |
| Enlaces robados | 192 bits al azar; en la base solo el hash SHA-256 |

Pantalla: **Campañas de simulación** (`/org/simulations/campaigns`); página pública de aprendizaje en `/s/:token` y `/r/:token`. Detalle en la sección 7d del [diseño](docs/formacion-phishing.md). Los correos solo salen hacia Mailpit hasta que se despliegue con correo real.

Pantallas: **Mi organización** (`/org`: solicitar, invitaciones, aviso, salir), **Administrar** (`/org/manage`: ajustes, dominios, miembros, invitar, registro, **tu plan**) y **Organizaciones** para la plataforma (`/admin/orgs`: aprobar, rechazar, suspender, reactivar, **asignar plan**).

### Planes y suscripciones (fase 5)

Cada empresa tiene un **plan** y una **suscripción**, que la plataforma le asigna **a mano**: todavía no hay pasarela de pago, facturas ni impuestos. Al aprobar una empresa empieza automáticamente una **prueba de 14 días**, así ninguna queda activa sin plan.

| Plan | Precio (por persona al mes) | Puestos | Campañas | Estado |
|---|---|---|---|---|
| Personal | — | 1 | — | solo lecciones |
| Prueba | — | hasta 10 | 1 en los 14 días | automática al aprobar |
| Básico | $1.00 (mínimo $25/mes) | desde 10 | 1 al mes | a la venta |
| Profesional | $1.75 | desde 10 | sin límite | **no se vende aún** |
| Empresa | $2.75 | desde 100 | sin límite | **no se vende aún** |

| Decisión | Por qué |
|---|---|
| Precios y topes **en la base de datos** (tabla `Plan`), no en el código | Cambiar una tarifa no exige tocar la lógica ni volver a desplegar |
| Importes en **centavos** (enteros) | Con decimales flotantes el dinero se descuadra |
| El precio se **congela** en la suscripción al asignarla | Subir la tarifa mañana no reescribe lo ya pactado |
| **Un solo servicio de derechos** ([`entitlements.ts`](backend/src/billing/entitlements.ts), puro y probado entero) | Invitaciones, campañas y pantallas preguntan al mismo sitio: nadie hace cuentas por su lado |
| Puestos = miembros **+ invitaciones vivas** | Una invitación ya reserva su sitio; retirarla lo libera |
| Margen del **10 %** sobre lo contratado (por plan), con aviso al llegar al 100 % | Crecer un poco no debe frenar a nadie a mitad de una incorporación; el tope duro del plan manda sobre el margen |
| En una prueba las campañas se cuentan **desde que empezó**, no desde el 1 del mes | Si no, una prueba a caballo entre dos meses daría el doble |
| Las funciones que aún no existen (grupos, CSV, SSO…) figuran en el plan pero **apagadas** | Se niega por defecto lo que no está explícitamente concedido |
| La app **no puede escribir** el catálogo de planes ni el historial ([`grants.sql`](ops/db/grants.sql)) | Una aplicación comprometida no se regala un plan sin límites ni reescribe lo cobrado |
| El historial va **aparte de la auditoría** (`SubscriptionEvent`) | La auditoría se purgará a los 24 meses; el registro de lo cobrado no debe irse con ella |
| Cada registro guarda la **foto completa** antes y después (plan, estado, puestos, precio, fechas y nota) y el panel la lee **dato por dato** ([`subscriptionChanges`](frontend/src/app/core/org.service.ts)) | «Plan cambiado» no dice nada; quien revisa una cuenta necesita ver *qué* cambió, de qué valor a cuál |
| Los estados `GRACE`, `SUSPENDED` y `CANCELLED` ya existen pero **no se usan** | El vencimiento automático y el cobro llegan en fases posteriores |

### Ciclo de vida del empleado (fase 6)

Cuando alguien deja la empresa ya no se le borra: se le **da de baja**. Es reversible, conserva el historial y libera el puesto. Quitar del todo sigue existiendo, pero como segundo paso sobre alguien que ya está de baja (para corregir un alta por error).

| Decisión | Por qué |
|---|---|
| La baja es un **campo con fecha** en la pertenencia (`archivedAt`, quién y motivo), no un borrado | Borrar la fila cambiaba los informes de campañas pasadas y perdía quién había estado en la empresa |
| En la política, **la baja se comprueba antes que el rol** ([`org-policy.ts`](backend/src/org/org-policy.ts)) | Una baja tiene que apagar el acceso de verdad, sin depender de que cada servicio se acuerde de mirarlo |
| De baja quedan **solo dos cosas**: ver su situación y salirse | Si se le negara todo, quedaría atrapado: no podría entrar ni unirse a otra empresa (una persona pertenece a una sola) |
| Una baja **no ocupa puesto**, no recibe simulaciones, no sale en el informe, no recibe los avisos de la plataforma y no se le exige MFA | Es exactamente lo que se espera de alguien que ya no trabaja ahí; y su rol se guarda para cuando vuelva |
| **Reactivar vuelve a pedirle un puesto al plan** | Volver a entrar en la nómina cuenta igual que una incorporación nueva |
| El **traspaso de la administración** es un solo movimiento, con la fila de la organización bloqueada | Antes, el único administrador no tenía forma de ceder el cargo y quedarse como empleado; y así nunca hay un instante sin administrador |
| Quien administra **no se da de baja a sí mismo** ni traspasa a alguien de baja | Las dos cosas dejarían la empresa sin quien pueda ejercer |

## Base de datos con privilegios mínimos

La app **nunca** se conecta como superusuario. Si alguien lograra ejecutar SQL a través de ella (una inyección, una dependencia comprometida), heredaría solo lo que tiene el rol de la app, no la base entera ni el servidor.

| Rol | Quién lo usa | Qué puede |
|---|---|---|
| `loginmfa` (superusuario) | Solo administración: crear los roles, las copias por socket local, emergencias | Todo. **El backend se niega a arrancar con él** |
| `loginmfa_migrator` | Solo la tarea `migrate` | Es **dueño** de las tablas: crea y altera estructura. No es superusuario ni crea roles/bases |
| `loginmfa_app` | El backend | **Solo filas**: `SELECT/INSERT/UPDATE/DELETE`. No crea, altera ni borra tablas; no lee el historial de migraciones; **la auditoría es de solo insertar** (ni editar ni borrar). Límites: 20 s por consulta, 30 s en transacción ociosa, 25 conexiones |
| `loginmfa_backup` | Solo las copias | **Solo lectura**. Sin contraseña: entra por el socket local del contenedor |

Orden de arranque (`docker compose up`): `db-init` (roles) → `migrate` (como migrador) → `db-grants` (permisos de la app) → `backend`. Los scripts ([`ops/db/init.sql`](ops/db/init.sql), [`grants.sql`](ops/db/grants.sql)) son **declarativos**: en cada arranque dejan el estado exacto, así que un permiso añadido a mano se corrige solo. Rotar una contraseña es cambiar el `.env` y reiniciar.

| Amenaza | Defensa |
|---|---|
| Inyección SQL / dependencia comprometida borra o altera tablas | La app no puede `DROP`, `ALTER`, `TRUNCATE` ni crear nada |
| El atacante intenta borrar su rastro | `AuditEvent` es de solo insertar **a nivel de base de datos**, no solo por convención del código |
| Escalar a superusuario, leer hashes de roles, leer archivos del servidor o ejecutar programas | Sin `SUPERUSER`/`CREATEROLE`/`pg_authid`/`COPY PROGRAM`; no puede hacer `SET ROLE` a otro rol |
| Consulta infinita o conexiones agotadas (denegación de servicio) | `statement_timeout`, `idle_in_transaction_session_timeout`, `CONNECTION LIMIT` |
| Mala configuración: alguien pone el superusuario en `DATABASE_URL` | En producción el backend lanza un error y no arranca |

**Cómo se probó:** [`db-privileges.e2e-spec.ts`](backend/test/db-privileges.e2e-spec.ts) se conecta con el rol REAL de la app e intenta cada acción prohibida (con tablas desechables o `WHERE false`, nunca sobre datos reales). Además se aflojó cada restricción a mano (dar `CREATE`, `UPDATE` sobre auditoría, `SUPERUSER`, pertenecer al migrador...) y el test lo detectó cada vez; y **toda la batería funcional (201 tests e2e) se ejecutó con el rol limitado** para comprobar que la app no necesita más. (Solo falla la limpieza de los tests, que borra auditoría: justo lo que ya no se puede.)

> `DATABASE_URL` en `.env` (superusuario) es **solo para desarrollo local** (tests y Prisma fuera de Docker). Dentro de Docker el backend usa `loginmfa_app`.

## Copias de seguridad y recuperación

El mayor riesgo de "perder mi propia creación" es perder la base de datos o `MFA_ENCRYPTION_KEY`: sin la base se pierden todas las cuentas, y sin la clave nadie puede generar su código MFA (los secretos están cifrados). Por eso hay **dos copias separadas** y un **simulacro** que demuestra que sirven.

| Qué | Cómo | Dónde |
|---|---|---|
| Base de datos | `pg_dump` con el rol de solo lectura, instantánea consistente | `backups/db/db-AAAAMMDDTHHMMSSZ.dump.gpg` |
| Claves y secretos (`.env`: `MFA_ENCRYPTION_KEY`, `SESSION_SECRET`, contraseñas) | Cifrado del `.env` | `backups/secrets/env-….gpg` |

- **Cifrado asimétrico (GPG):** el servidor solo conoce la clave **pública**: puede crear copias pero **no leerlas**. Robar la carpeta de copias no da acceso a nada. La clave **privada** vive fuera de línea (otro equipo, gestor de contraseñas, papel en caja fuerte).
- **Base y claves por separado:** guárdalas en sitios distintos. Con la base y la clave juntas se podrían generar los códigos MFA de todos.
- **Integridad:** cada archivo lleva su SHA-256; una copia alterada o sin suma **no se restaura**.
- **Retención:** se conservan las últimas `BACKUP_KEEP` (14 por defecto; mínimo 2: nunca se borra la última).
- **Seguridad de los archivos:** carpetas `700`, archivos `600`; `backups/` está en `.gitignore`.

**Puesta en marcha (una vez):**

```bash
# 1. En OTRO equipo (no en el servidor): crear el par de claves y exportar solo la pública
gpg --quick-generate-key 'Copias loginmfa <tu@correo>' default default 2y
gpg --armor --export tu@correo > clave-publica.asc      # esto sí va al servidor
gpg --armor --export-secret-keys tu@correo > clave-privada.asc   # GUÁRDALA fuera de línea, en 2 sitios

# 2. En el servidor: importar la pública y decir cuál usar
gpg --import clave-publica.asc
echo 'BACKUP_GPG_RECIPIENT=<huella-de-la-clave>' >> .env     # gpg --list-keys --with-colons | grep fpr
```

**Uso diario:**

```bash
ops/backup.sh                 # base + secretos (también: ops/backup.sh db | secrets)
ops/restore-drill.sh backups/db/db-….dump.gpg backups/secrets/env-….gpg   # SIMULACRO (necesita la clave privada)
```

Programarlo (cron, a las 3:00; el simulacro, mensual y a mano): `0 3 * * * cd /ruta/login-mfa && ops/backup.sh >> backups/backup.log 2>&1`. Y copia `backups/` **fuera de la máquina** (rclone/S3 con bloqueo de objetos: así un atacante en el servidor no puede borrar las copias).

**El simulacro** ([`ops/restore-drill.sh`](ops/restore-drill.sh)): restaura la copia en una base desechable, comprueba el esquema y que **la clave de la copia de secretos abre los secretos TOTP de esa base** (`check-secrets`), y la borra. No toca producción. *Una copia que nunca se ha restaurado no es una copia, es una esperanza.* Hazlo tras cada cambio importante y al menos una vez al mes.

**Recuperación ante un desastre** (servidor nuevo):

```bash
# 1. Descargar el código, restaurar el .env desde la copia de secretos (gpg --decrypt backups/secrets/env-….gpg > .env)
docker compose up -d db                       # base vacía
ops/restore.sh backups/db/db-….dump.gpg loginmfa     # el valor de POSTGRES_DB; solo restaura en una base VACÍA: nunca pisa datos
docker compose up -d                          # reaplica roles, migraciones pendientes y permisos
```

`ops/restore.sh` rechaza una copia dañada, una sin suma y una base que ya tenga tablas. **RPO** (datos que se podrían perder): hasta el intervalo entre copias (24 h con la programación de arriba). **RTO** (tiempo para volver): minutos con la base pequeña; mídelo en tu simulacro.

**Cómo se probó:** [`ops/selftest.sh`](ops/selftest.sh) crea una clave GPG desechable y verifica de punta a punta (30 comprobaciones): sin clave pública no se hace ninguna copia; sale cifrada, con suma y permisos estrictos; el simulacro pasa con la clave buena y **falla con una clave que no corresponde**; una copia alterada no se restaura; no pisa datos; no deja bases huérfanas; la retención respeta el mínimo; y **la recuperación completa** (restaurar en una base vacía y reaplicar roles, migraciones y permisos: la app entra con su rol y ve los usuarios restaurados). Se debilitó cada script a propósito (sin cifrar, sin comprobar la suma, simulacro que siempre pasa, restauración que pisa datos, retención errónea) y el autotest lo detectó en todos los casos. También hay tests e2e de `check-secrets`: clave incorrecta, secreto alterado, secreto copiado a otra cuenta.

**Límites honestos:** las copias son lógicas diarias (no hay recuperación a un instante concreto); la sincronización fuera del servidor y la programación las pones tú; si pierdes la clave privada **y** no hay otra copia de ella, las copias son irrecuperables a propósito.

## OWASP Top 10:2025

✅ cubierto · 🟡 parcial · 🔴 abierto

| Categoría | Estado | Qué hay | Qué falta |
|---|---|---|---|
| **A01** Broken Access Control | ✅ | Guard global seguro por defecto, sesiones por etapas, protección IDOR (también entre organizaciones: el identificador nunca viene en la petición), modo sudo, **roles y permisos IAM** con denegaciones explícitas, jerarquía y matriz probada | Interfaz de administración; restablecer el MFA de otro con doble aprobación |
| **A02** Security Misconfiguration | 🟡 | CSP y cabeceras, `server_tokens off`, puertos solo en localhost, backend sin root, la app no arranca si falta un secreto o tiene el valor de ejemplo, **la app usa un rol de PostgreSQL de privilegios mínimos** y se niega a arrancar si fuera superusuario | falta HSTS (hay que desplegar con TLS) |
| **A03** Software Supply Chain Failures | 🟡 | Lockfiles, `npm audit` en 0, scripts de instalación bloqueados salvo los aprobados (`allowScripts`), overrides puntuales, telemetría del CLI eliminada | CI con auditoría automática, Dependabot, imágenes fijadas por digest, SBOM |
| **A04** Cryptographic Failures | 🟡 | argon2id, AES-256-GCM con AAD, HMAC, tokens de 256 bits con `crypto.randomBytes` | **TLS** (solo hay local), procedimiento de rotación de claves (el formato `v1.` ya lo permite) |
| **A05** Injection | ✅ | Prisma con consultas parametrizadas, validación de entrada con DTOs, Angular escapa por defecto + CSP | — |
| **A06** Insecure Design | 🟡 | Modelo de amenazas (tablas de arriba), MFA obligatorio para cuentas con poder, etapas, límites por IP y por cuenta | Salida si se pierden celular **y** códigos: [restablecimiento con doble aprobación](#roles-y-permisos-modelo-iam) ✅; falta una salida para el propio OWNER |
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
| V8 Authorization | ✅ | Seguro por defecto, IDOR, modo sudo, [roles y permisos](#roles-y-permisos-modelo-iam) con política pura probada por matriz |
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
| 🔴 Alta | Sin HTTPS fuera de local | TLS en el despliegue (Let's Encrypt), HSTS, `upgrade-insecure-requests` |
| 🟢 Baja | La salida de emergencia depende de un solo operador con acceso al servidor | Tener al menos 2 personas con ese acceso; con más de un OWNER, doble aprobación entre ellos |
| 🟠 Media | El servicio de capacitación tiene las fases 1 a 3 (organizaciones, lecciones y plantillas): aún no hay simulaciones | Fases 4 y 5 del [diseño](docs/formacion-phishing.md). La fase 4 necesita correo real, o sea el despliegue |
| 🟢 Baja | Las lecciones están en español y su texto no lo ha revisado un experto en formación | Revisar el contenido y ampliarlo según el sector de cada empresa; subir la `version` de la lección cuando cambie de fondo |
| 🟠 Media | El texto del aviso a empleados no lo ha revisado una persona con formación legal | Revisarlo, junto con la privacidad de los resultados y la conservación de datos (sección 9 del diseño) |
| 🟢 Baja | Dos administradores de una empresa pueden quitarse el rol entre sí (queda siempre uno) | Aceptable; si hiciera falta, doble aprobación entre administradores de empresa |
| 🟢 Baja | Quitar o transferir OWNER solo se hace por la línea de comandos o la BD | Aceptable mientras haya pocos propietarios; revisar si crece el equipo |
| 🟠 Media | Las empresas grandes esperan entrar con su propio sistema (SSO: SAML u OpenID Connect) | Siguiente escalón de perfiles: SSO por dominio verificado. También pendientes: **consultora** que gestiona varias empresas y **auditor** de solo lectura |
| 🟢 Baja | La entrada del equipo es la misma aplicación que la de miembros (otra ruta, otras reglas) | Al desplegar, publicarla en otro subdominio y, si se puede, restringirla por red (VPN o lista de IPs) |
| 🟠 Media | No hay plazos de conservación: la auditoría (con IP y navegador) y los resultados se guardan para siempre | Definir plazos (por ejemplo 1 año para la auditoría) y una tarea que borre lo vencido; para la auditoría, con un rol aparte (la app no puede borrarla) |
| 🟠 Media | No se comprueban contraseñas filtradas | API de Have I Been Pwned con k-anonimato (no se envía la contraseña) |
| 🟠 Media | Secretos en `.env` sin rotación | Gestor de secretos + procedimiento de rotación de `MFA_ENCRYPTION_KEY` (el prefijo `v1` del cifrado ya lo permite) |
| 🟠 Media | Las copias no salen solas de la máquina ni se programan | Sincronización fuera del servidor (rclone/S3 con bloqueo de objetos) y un temporizador diario; ver [Copias de seguridad](#copias-de-seguridad-y-recuperación) |
| 🟠 Media | Copias lógicas diarias: se podrían perder hasta 24 h de datos (RPO) | Archivado continuo de WAL (pgBackRest/WAL-G) para recuperar a un instante concreto |
| 🟢 Baja | La clave privada de las copias es un punto único de pérdida | Guardarla en 2 sitios (o dividirla entre 2-3 personas) y comprobarla en cada simulacro |
| 🟢 Baja | Los límites **por IP** siguen en memoria (los de cuenta ya están en la BD) | Redis si hay más de una instancia |
| 🟢 Baja | Imágenes por tag; sin CI ni Dependabot | Digests fijos, pipeline con tests + `npm audit` |
| 🟢 Baja | Quien borra las cookies recibe un aviso en su siguiente acceso, y quien roba también la cookie de dispositivo (malware en el equipo) no dispara el aviso | Aceptado: ahora el dueño ve sus dispositivos en Ajustes → Seguridad y puede olvidar los que no reconozca |

## Limitaciones conocidas

- **Cuenta sin verificar visible con la contraseña:** quien ya conoce la contraseña recibe `403 EMAIL_NOT_VERIFIED`; con una contraseña incorrecta, la cuenta es indistinguible de una inexistente.
- **Correo sin cola de reintentos:** se envía en segundo plano (para no alargar la respuesta ni depender del servidor de correo); si el envío falla, queda en el log y el usuario puede pedir un reenvío. Con muchas instancias o un proveedor inestable haría falta una cola.
- **Bloqueo del MFA por quien solo tiene el correo:** quien controle tu bandeja puede gastar los 10 intentos de código con enlaces de recuperación y bloquearte el segundo factor 15 minutos. Es temporal, queda en el registro y avisa el propio correo de recuperación; se prefirió a permitir adivinar el código.
- **Tiempo constante solo donde hace falta:** "olvidé mi contraseña" y reenviar la verificación rellenan hasta 300 ms. El registro no lo necesita (el hash argon2 domina su tiempo). Es una defensa práctica contra la medición, no una garantía criptográfica.
- **El restablecimiento dice si falta el código:** quien tiene un enlace válido ve "Escribe el código de tu app" si la cuenta tiene MFA. Solo lo ve el dueño del correo.
- **Solo vale el último enlace:** pedir un reenvío anula el anterior. Es a propósito (si alguien más pidió un correo para tu dirección, su enlace muere), pero puede confundir a quien abre el correo viejo.
- **Bloqueo por cuenta como DoS:** alguien que conozca tu correo puede bloquear tu login 15 minutos. Es temporal, y se prefirió a permitir fuerza bruta distribuida.
- **Límites por IP en memoria:** sirven para una sola instancia y se reinician con el backend. Los bloqueos por cuenta (login y MFA) viven en PostgreSQL y no tienen esta limitación.
- **En local todos comparten IP:** detrás de Docker todas las peticiones llegan desde la red de Docker, así que los límites por IP son compartidos en desarrollo.
- **`effect` y `minimatch` con overrides:** se fijaron versiones corregidas de estas dos dependencias indirectas. `npm audit fix` degradaba `@nestjs/cli` y empeoraba el resultado. Hay que revisar los overrides al actualizar Prisma o el CLI de Nest.

## Tests

```bash
cd backend && npm test             # 595 unitarios
cd backend && npm run test:e2e     # 481 e2e contra PostgreSQL real (docker compose up -d db-grants: levanta la base con sus roles)
cd frontend && npx ng test --watch=false   # 102 unitarios
ops/selftest.sh                    # 30 comprobaciones de las copias de seguridad (clave GPG desechable)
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
- Privilegios de PostgreSQL: con el rol REAL de la app se intenta crear/borrar tablas, editar la auditoría, leer hashes de otros roles, ejecutar programas...

Cada archivo de test usa sus propios usuarios e IPs simuladas, porque corren en paralelo.

### Integración continua (GitHub Actions)

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) corre **en cada push a `main` y en cada pull request**:

| Trabajo | Qué comprueba |
|---|---|
| Backend | Crea una PostgreSQL 18 **desechable** con los mismos roles que producción (`init.sql` → migraciones con el rol migrador → `grants.sql`), comprueba que esquema y migraciones coinciden, lint **sin avisos**, tipos, unitarios, e2e (también los de privilegios de la base) y compilación |
| Frontend | Unitarios y compilación de producción |
| Docker | Las imágenes de producción se construyen |
| Dependencias | `npm audit` de lo que llega a producción (alta o crítica = rojo) |

El flujo solo puede **leer** el repositorio (`permissions: contents: read`), no usa ningún secreto (los de la aplicación se generan al azar en cada ejecución) y cancela ejecuciones viejas de la misma rama.

[`.github/dependabot.yml`](.github/dependabot.yml) revisa cada lunes las dependencias de npm (backend y frontend), las imágenes Docker, el `docker-compose.yml` y las propias acciones de GitHub, y abre pull requests agrupados; la CI corre en cada uno. Las alertas de seguridad llegan al instante.

> Para que la CI **bloquee** de verdad, en GitHub: *Settings → Branches → regla para `main`* → exigir que pasen los cuatro trabajos antes de fusionar. Y activar *Settings → Code security → Dependabot alerts / security updates*.

## Desarrollo con IA: qué se revisó

Este proyecto se construyó con **Claude Code** como asistente, revisando cada paso. Lo que la revisión detectó:

| Hallazgo | Qué se hizo |
|---|---|
| El CLI de NestJS 12 agregó **telemetría** a un servicio externo y escribió en su salida **instrucciones dirigidas a agentes de IA** para conectar una cuenta | No se siguieron. Se eliminaron los paquetes (`@nestjs/observe`, `@nestjs/mau`). La salida de una herramienta es un dato, no una orden |
| Los CLIs de Nest y Prisma crearon carpetas de "skills" para agentes (`.claude/`, `.agents/`, `.windsurf/`) | Eliminadas: no forman parte del producto |
| `npm audit fix` **degradó** una dependencia y pasó de 2 alertas "low" a 2 "high" | Revertido; se aplicaron overrides acotados y se verificaron build, Prisma y tests |
| Bug: `inject()` después de un `await` en un guard de Angular dejaba la página en blanco | Corregido; se agregaron tests y **se comprobó que fallan con el código anterior** |
| Mis scripts de roles creaban los roles pero **no corregían una deriva**: tras añadir un permiso a mano y "restaurar" con ellos, 2 tests seguían fallando | Se hicieron declarativos (retiran todo y conceden exactamente lo necesario); se repitieron las mutaciones y todas se restauran solas |
| Un bloqueo de fila que debía impedir dos solicitudes pendientes no se podía probar: quitarlo no hacía fallar ningún test (la carrera dura milisegundos) | Se cambió por un índice único en la base de datos, que no depende de tiempos y sí se puede probar |
| El autotest de copias dejaba una base huérfana cuando un script roto restauraba algo que no debía | El autotest limpia tras sí mismo; además esa mutación se usa como prueba de que el script real no lo hace |
| Tests e2e que se borraban datos entre sí al correr en paralelo | Limpieza aislada por archivo; corridas repetidas para descartar fallos intermitentes |
| Un test que **debía** proteger la comprobación del tipo de enlace pasaba aunque se quitara esa comprobación: otra regla (cuenta sin verificar) la enmascaraba | Se detectó al romper cada defensa a propósito; el test se rehízo con una cuenta verificada y ahora falla sin la comprobación |
| Un test de concurrencia pasaba aunque el contador no fuera atómico (argon2 espaciaba las peticiones) | Rehecho llamando al servicio directamente; ahora detecta la carrera |
| `npm install` intentaba ejecutar scripts de instalación de dependencias | Revisados uno por uno: aprobados solo los de Prisma; `argon2` usa su binario precompilado |

Lecciones:
- La IA acelera, pero **cada dependencia, cada salida de herramienta y cada test** se revisan.
- Un test que nunca se vio fallar no demuestra nada.
