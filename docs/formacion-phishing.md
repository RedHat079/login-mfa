# Servicio de capacitación y simulaciones de phishing — Diseño

> Estado: **diseño aprobado, fases 1 a 6 implementadas** (organizaciones, capacitación, plantillas, campañas, planes y ciclo de vida del empleado). De la 7 en adelante sigue pendiente.
> Este documento explica qué se va a construir, por qué se decidió así y qué límites de seguridad tiene.
> Está escrito para que lo pueda leer alguien que no programa; los detalles técnicos están al final de cada sección.

## 1. Qué es y para quién

Un servicio donde **una empresa entrena a sus empleados** contra el phishing (correos falsos que intentan robar contraseñas o engañar):

1. **Capacitación:** lecciones cortas y cuestionarios.
2. **Simulaciones:** la empresa envía correos de prueba a sus propios empleados y mide quién hace clic o quién los reporta.
3. **Reportes y reentrenamiento:** resultados para la empresa, y una lección automática para quien cayó.

Es una herramienta de **doble uso**: la misma técnica que entrena también sirve para atacar. Por eso las barreras de la sección 5 son parte del diseño, no un añadido.

## 2. Decisiones tomadas (y por qué)

| Pregunta | Decisión | Motivo |
|---|---|---|
| ¿Una persona en cuántas empresas? | **Una sola** | Evita que una cuenta mezcle datos de dos empresas y simplifica los permisos. Se puede ampliar después |
| ¿Los administradores ven nombres o solo totales? | **Totales por defecto** (la empresa puede activar nombres) | Es lo que menos problemas legales y de confianza da. Cambiarlo obliga a los empleados a **volver a aceptar** el aviso |
| ¿Cualquiera crea una empresa? | **Se solicita y la aprueba una persona de la plataforma** | Es la primera barrera contra el abuso: nadie envía simulaciones sin que alguien haya mirado quién es |
| ¿Quién escribe las lecciones? | **Tú (la plataforma)**, iguales para todas las empresas | Calidad controlada. Las empresas con contenido propio pueden venir más adelante |

## 3. Tipos de usuario

> Desde la versión de **perfiles y entradas** (ver la sección del mismo nombre en el README), estos ejes se presentan como cuatro perfiles: cuenta personal, empresa, empleado y equipo de la plataforma. El equipo entra por su propio acceso y **no puede pertenecer a ninguna empresa**.

Hay **dos ejes** independientes: el rol en la plataforma (el que ya existía) y el rol dentro de una empresa.

| Eje | Rol | Qué puede hacer |
|---|---|---|
| Plataforma | `OWNER` | Tú. Solo se asigna desde el servidor. Todo, incluido el freno de emergencia |
| | `SECURITY_ADMIN` | Ver, aprobar, rechazar y suspender empresas. **No ve empleados ni resultados** |
| | `SUPPORT` | Atiende cuentas. **No tiene ningún permiso sobre empresas** |
| | `USER` | Cuenta normal. Puede solicitar una empresa o aceptar una invitación |
| Empresa | `ORG_ADMIN` | Gestiona su empresa: nombre, dominios, miembros, invitaciones, roles y registro de actividad |
| | `CAMPAIGN_MANAGER` | Verá y creará campañas (fases 2 a 4). Hoy: ve la lista de miembros |
| | `REPORT_VIEWER` | Solo lectura de reportes (fase 5) |
| | `EMPLOYEE` | Hace las lecciones y recibe simulaciones |

Los roles de plataforma **no dan acceso** a los datos internos de ninguna empresa: son dos mundos separados.

### Matriz de permisos de la empresa (fase 1)

| Permiso | `EMPLOYEE` | `REPORT_VIEWER` | `CAMPAIGN_MANAGER` | `ORG_ADMIN` | Confirmar identidad (sudo) |
|---|:-:|:-:|:-:|:-:|:-:|
| Ver la empresa y su aviso | ✔ | ✔ | ✔ | ✔ | |
| Salir de la empresa | ✔ | ✔ | ✔ | ✔ | |
| Ver miembros | | | ✔ | ✔ | |
| Ver dominios y registro de actividad | | | | ✔ | |
| Cambiar nombre y visibilidad de resultados | | | | ✔ | ✔ |
| Añadir, verificar y quitar dominios | | | | ✔ | ✔ |
| Invitar / retirar invitaciones | | | | ✔ | ✔ |
| Cambiar el rol de un miembro | | | | ✔ | ✔ |
| Quitar a un miembro | | | | ✔ | ✔ |
| Dar de baja y reactivar a un miembro (fase 6) | | | | ✔ | ✔ |
| Traspasar la administración (fase 6) | | | | ✔ | ✔ |
| Ver las lecciones asignadas y los resultados de la empresa (fase 2) | | ✔ | ✔ | ✔ | |
| Asignar y quitar lecciones (fase 2) | | | ✔ | ✔ | ✔ |
| Ver las plantillas de simulación y su vista previa (fase 3; empresa activa) | | | ✔ | ✔ | |

Todo miembro, sea cual sea su rol, puede **hacer las lecciones** (es su propio progreso, no un permiso de la empresa).

Permisos de plataforma nuevos: `org:list`, `org:approve`, `org:suspend` → `SECURITY_ADMIN` y `OWNER`; las acciones que modifican exigen confirmar identidad.

### Reglas que se aplican siempre (denegaciones explícitas)

- **Aislamiento entre empresas:** ninguna ruta recibe el identificador de la empresa. El servidor la deduce de **quién eres**; un identificador de otra empresa responde `404`, igual que uno que no existe.
- **No puedes cambiar ni quitar tu propio rol** (para salir existe "Salir de la empresa").
- **Nunca se queda una empresa sin administrador:** no se puede quitar, degradar, dar de baja ni salirse al último `ORG_ADMIN`. El traspaso sí se permite aunque sea el único: nombra al sustituto en el mismo movimiento.
- **Quien está de baja no puede nada** salvo ver su situación y salirse, sea cual sea su rol (fase 6).
- **Empresa no activa:** pendiente → solo ajustes y dominios; suspendida → solo lectura y salir.
- **Quien solicitó una empresa no puede aprobarla** (dos personas distintas), igual que el restablecimiento de MFA.
- **Invitar solo a correos de un dominio verificado** de la empresa.

## 4. Cómo se prueba que un dominio es de la empresa

La empresa añade `miempresa.com`. La plataforma le da un código y le pide crear un registro DNS `TXT` en `_loginmfa-verify.miempresa.com` con el valor `loginmfa-verify=<código>`. Solo quien controla el DNS puede hacerlo. Reglas:

- Un dominio **verificado pertenece a una sola empresa** en toda la plataforma (restricción en la base de datos).
- Se rechazan los proveedores públicos (gmail, outlook, proton...): cualquiera tiene una cuenta ahí, no demuestran pertenecer a una empresa.
- Máximo 5 dominios por empresa.

## 5. Barreras contra el abuso (la parte más importante)

| Cómo lo intentaría alguien con malas intenciones | Barrera |
|---|---|
| Crear una "empresa" para enviar phishing real a víctimas | Aprobación manual de cada empresa + dominios verificados por DNS + (fase 4) solo se envía a empleados de esos dominios que aceptaron el aviso |
| Verificar un dominio ajeno | La verificación exige controlar su DNS |
| Invitar a correos de cualquiera | Solo se invita a correos de dominios verificados de la empresa |
| Saltarse el aviso a los empleados | Para unirse hay que aceptarlo; queda registrada la versión aceptada. (Fase 4) quien no lo aceptó, o lo tiene desactualizado, **no entra en ninguna campaña** |
| Ver datos de otra empresa (IDOR) | El identificador de la empresa nunca viene en la petición; se prueba con tests que mezclan dos empresas |
| Administrador de empresa comprometido | Acciones que modifican exigen contraseña y código recientes; todo queda en el registro de la empresa |
| Administrador de la plataforma comprometido | No ve datos internos de las empresas; aprobar exige otra persona y confirmación de identidad |
| Inundar de invitaciones | Tope de invitaciones pendientes (200) y de envíos por hora (30) por empresa |
| Empresa que se descontrola | **Suspensión** inmediata por la plataforma. Fases 4 en adelante: freno de emergencia por campaña, por empresa y global |

Pendientes para la fase 3 y 4 (ya decididos): plantillas **genéricas** sin marcas ni personas reales y con marca visible de simulacro; **nunca** se guarda lo que el empleado escribe en una página falsa; la página avisa al instante de que era un simulacro; límites por campaña, por día y por empresa; doble aprobación para lanzar una campaña.

## 6. Aviso a los empleados

Al unirse (y de nuevo si la empresa cambia la visibilidad de resultados), la persona ve y acepta este aviso, con el nombre de su empresa:

> **{Empresa}** realiza entrenamiento contra el phishing. Puede enviarte correos de simulación a esta dirección y registrar si los abres, haces clic o los reportas. **Nunca se guardan las contraseñas ni los datos que escribas** en una simulación. {Resultados: la empresa verá solo totales agregados / la empresa verá resultados con tu nombre}. Puedes salir de la empresa cuando quieras desde Mi organización.

Se guarda **qué versión** aceptó cada persona y cuándo. Esto es una descripción técnica de lo que hace el sistema; el texto definitivo debería revisarlo una persona con formación legal de tu país.

## 7. Datos que se guardan (fase 1)

| Tabla | Contenido |
|---|---|
| `Organization` | nombre, estado (pendiente, activa, suspendida), visibilidad de resultados, revisión del aviso, quién la solicitó y quién la decidió |
| `OrgDomain` | dominio, código de verificación, cuándo se verificó. El dominio verificado es único en toda la plataforma |
| `Membership` | persona ↔ empresa (una por persona), rol, revisión del aviso aceptada y cuándo |
| `OrgInvitation` | correo, rol, caducidad (7 días), usada o retirada. **Sin enlace secreto**: la invitación aparece al iniciar sesión con ese correo verificado |
| `AuditEvent` (ampliada) | columna `orgId`: el administrador de la empresa ve solo los eventos de la suya |

## 7b. Capacitación (fase 2)

**Contenido en el código, no en la base de datos.** Las lecciones (`backend/src/training/content/`) se revisan como cualquier cambio y las respuestas correctas **solo existen en el servidor**: lo que recibe el navegador antes de responder no incluye cuál es la correcta ni la explicación; esas llegan después de enviar, para cada pregunta, acierte o falle (ahí está el aprendizaje).

- **6 lecciones, 24 preguntas:** qué es el phishing, revisar un correo, sitios falsos, mensajes y llamadas, adjuntos y códigos QR, y qué hacer si ya hiciste clic.
- **Se aprueba con 80 %** (`PASS_SCORE`), con intentos ilimitados. La mejor nota nunca baja y lo aprobado no se pierde por un mal intento posterior. Las posiciones de la respuesta correcta están repartidas (un test lo vigila).
- **Versión de lección:** si el contenido cambia de forma importante se sube su versión; quien la había aprobado pasa a *Actualizada: repítela*, y esa aprobación vieja ya no cuenta en los resultados de la empresa.
- **Envíos simultáneos:** el progreso se guarda con una sola sentencia SQL atómica (intentos, mejor nota y aprobación), así que cinco envíos a la vez cuentan cinco intentos.
- **Límite:** 30 cuestionarios por hora y cuenta. Respuestas mal formadas (otra cantidad, no enteras, fuera de rango) → `400` y no cuentan como intento.

**Reglas de privacidad de los resultados** (lo que ve la empresa):

1. Solo el progreso de **las lecciones que la propia empresa asignó**. El resto de lo que estudia una persona es suyo.
2. Solo cuentan las personas **con el aviso vigente aceptado**; las demás se cuentan aparte, sin ningún dato.
3. Con visibilidad **«totales»** nunca salen nombres ni correos; y si cuentan **menos de 3 personas** (`MIN_GROUP`) tampoco cifras, porque con 1 persona «el 100 % aprobó» *es* esa persona.
4. Con visibilidad **«nominal»** salen nombre, correo, aprobada o no, mejor nota e intentos (la persona lo aceptó en el aviso).
5. **Cada consulta de resultados queda auditada** (`ORG_REPORT_READ`, con la visibilidad y cuántas personas); asignar y quitar también (`TRAINING_ASSIGNED` / `TRAINING_UNASSIGNED`).
6. Quien sale de la empresa deja de contar; las asignaciones de una empresa pendiente o suspendida no se muestran a sus miembros.

Asignar una lección: fecha límite opcional (futura, máximo un año), exige **modo sudo** y empresa **activa**.

## 7c. Plantillas de simulación (fase 3)

Ocho correos de prueba **genéricos**, escritos por la plataforma e iguales para todas las empresas (`backend/src/simulation/templates/`): contraseña a punto de caducar, buzón lleno, paquete retenido, documento compartido, factura vencida, inicio de sesión sospechoso, acta de reunión y petición urgente de la dirección. Hay tres niveles de dificultad (cuanto más difícil, menos señales evidentes) y cada plantilla trae **las señales de alarma** que debería haber notado la persona; en la fase 4 se le mostrarán al descubrir que era un simulacro.

Esta fase **no envía nada**: la empresa solo puede ver el catálogo y una vista previa (`/org/simulations`). Es el paso que deja listo el contenido antes de construir las campañas.

**Reglas automáticas** (`rules.ts`). Una plantilla que incumpla alguna **no puede usarse**: el servidor se niega a arrancar y un test recorre todo el catálogo. Son un filtro de seguridad, no de estilo:

| Regla | Qué evita |
|---|---|
| Sin marcas reales (lista de marcas, sin importar mayúsculas ni acentos) | Suplantar a una empresa o servicio real |
| Sin direcciones web, correos ni teléfonos escritos | Que una plantilla lleve a un sitio o contacto fijo; el destino siempre lo pone el servidor |
| Solo se pueden sustituir `{{name}}` y `{{org}}` | Meter datos arbitrarios en el correo |
| Sin `<` ni `>` ni caracteres de control o de dirección de texto | HTML inyectado y trucos de texto invisible o invertido |
| Sin temas delicados (despidos, sueldos, bonos, enfermedad, premios, policía…) | Aprovecharse de un miedo o una necesidad real de la gente |
| Longitudes acotadas y mínimo 3 señales de alarma de al menos 2 lugares del correo | Plantillas sin valor de aprendizaje |

Al convertir una plantilla en correo (`render.ts`): el nombre y la organización se limpian y se escapan para el HTML; el enlace debe ser `https`, sin usuario ni contraseña incrustados; y **se añade siempre al final una marca visible de simulacro** con el nombre de la empresa, más la cabecera `X-Training-Simulation: yes` para poder filtrarlo. La plantilla no puede quitarlas. Decisión consciente: algunos programas dejan los correos sin marca para que sean más realistas; aquí se prefiere la opción más segura y honesta con el empleado.

La vista previa **nunca incluye un enlace real**, solo el texto del botón. Ver las plantillas no cambia nada, así que no pide confirmar identidad, pero sí exige la empresa activa y el rol de administrador o gestor de campañas.

## 7d. Campañas de simulación (fase 4)

Una **campaña** envía una plantilla (fase 3) a las personas de una organización, repartiendo los correos al azar durante una ventana de 1 hora a 7 días, y anota quién hizo clic y quién lo **reportó**. Todo el código está en `backend/src/simulation/campaigns/`. Las reglas puras (límites, reparto, filtro de robots, estadísticas) están en `rules.ts` y se prueban enteras.

**Ciclo de vida:** `PENDING_APPROVAL` → `APPROVED` (en marcha) ⇄ `PAUSED` → `COMPLETED`; se puede pasar a `CANCELLED` desde cualquier estado abierto.

| Barrera | Cómo |
|---|---|
| Una sola persona lanza un envío masivo | **Doble aprobación**: quien prepara la campaña (administrador o gestor de campañas) **no puede aprobarla**; la aprueba un administrador distinto, con identidad reciente (sudo). Si la organización tiene un solo administrador y es él quien la preparó, necesita otro administrador. Dos aprobaciones a la vez: solo una pasa (reclamo atómico) |
| Escribir a gente ajena | Los destinatarios se **fijan al aprobar** y son solo miembros con el aviso de la revisión vigente, cuenta activa, correo verificado y correo de un **dominio verificado** de la organización. **Justo antes de cada envío se vuelve a comprobar** (salió de la organización, aviso desactualizado, cuenta desactivada, dominio sin verificar, organización suspendida): si ya no cumple, se omite y queda anotado el motivo |
| Todos los correos a la vez | Cada envío cae en un instante al azar dentro de la ventana. Al reanudar una pausa, lo vencido **no sale de golpe**: se vuelve a repartir en la hora siguiente |
| Descontrol | Mínimo 3 y máximo 500 personas por campaña; 3 campañas abiertas a la vez por organización; **tope duro de 500 correos cada 24 horas por organización** (lo que no cabe se aplaza); una persona no recibe otra simulación en **3 días** |
| Frenar | **Pausar, cancelar y el freno de emergencia** (pausa todas las campañas de la organización) no piden confirmar identidad y funcionan aunque la organización esté suspendida. La plataforma además puede suspender la organización (el planificador solo envía de organizaciones activas) y existe un **interruptor global**, `SIMULATIONS_ENABLED=false`, que detiene todos los envíos |
| Enlaces falsificables | Cada correo lleva un enlace secreto de 192 bits; en la base solo se guarda su **hash SHA-256**, así que con acceso a la base no se pueden fabricar clics. Un enlace desconocido, mal formado o de un correo que no salió responde siempre el mismo 404 |
| Datos de la persona | La página a la que llega **no tiene formularios**: nunca se pide ni se guarda lo que escriba. Solo se anota *si* hizo clic y *si* reportó (y cuándo) |
| Correos duplicados | El planificador reclama cada envío con `FOR UPDATE SKIP LOCKED`: aunque haya dos copias del servidor, cada correo sale una sola vez. Un envío que falla **no se reintenta** (podría duplicarse); un envío atascado más de 10 minutos se da por fallido |

**Filtro de robots.** Los filtros antivirus de correo y los previsualizadores de enlaces abren los enlaces por su cuenta y falsean las cifras. Por eso el clic **no se cuenta al hacer GET** al enlace: la página (que solo un navegador de verdad ejecuta) envía después un POST, y además se descartan las visitas sin navegador, de programas conocidos (Proofpoint, Safe Links, curl, Python, WhatsApp, Slack…) o que llegan menos de 4 segundos después del envío. Las visitas descartadas **se cuentan aparte** (`botClicks`) y se muestran, para que se vea cuánto se filtró. Ninguna pista es perfecta: un robot muy cuidadoso puede colarse, y una persona con un navegador raro puede no contar. Se prefiere subestimar clics a inventarlos.

**Aperturas: no se miden.** Una imagen invisible no es fiable (muchos clientes de correo la descargan solos, por ejemplo la protección de privacidad de Apple Mail) y mide más a los robots que a las personas. Las métricas son **clic y reporte**.

**Reportar.** Cada correo lleva al final, tras la marca de simulacro, un enlace «Si te parece sospechoso, avísalo». Quien lo usa ve que acertó y qué señales había. **Reportar es la métrica más importante**: no cuánta gente cae, sino cuánta avisa y lo rápido (se muestra la mediana de minutos). Limitación conocida: un enlace de reporte dentro del propio correo no existe en un phishing real; lo que se acabará usando es un botón en el cliente de correo o una dirección de reenvío, que necesitan el despliegue.

**Resultados y privacidad.** Se calculan sobre los correos **enviados** (no sobre los programados) y solo con quienes siguen en la organización con el aviso al día; el resto se cuenta aparte, sin datos. Con visibilidad «totales» **nunca salen nombres, y con menos de 3 personas tampoco cifras**. Cada consulta queda en el registro de la organización. La descarga de «mis datos» incluye lo anotado de cada persona (sin su enlace) y eliminar la cuenta borra sus envíos y clics.

**Límites de esta fase.** Solo se envía a *todas* las personas disponibles (aún no hay grupos ni departamentos). La marca visible de simulacro en el correo (decisión de la fase 3) hace la prueba menos realista que la de otros productos: se ha preferido la honestidad con el empleado. Sin despliegue real (HTTPS, proveedor de correo, SPF/DKIM/DMARC y una guía para que el correo de simulación no caiga en spam) los envíos solo se pueden probar con Mailpit.

## 8. Fases

| Fase | Contenido | Estado |
|---|---|---|
| 1 | Organizaciones, roles, dominios verificados, invitaciones, aviso, registro de actividad, aprobación y suspensión | **Hecha** |
| 2 | Capacitación: lecciones, cuestionarios, progreso, asignaciones, resultados con privacidad | **Hecha** |
| 3 | Plantillas genéricas con reglas automáticas | **Hecha** |
| 4 | Simulaciones: campañas, límites, freno de emergencia, doble aprobación, clic y reporte con filtro de robots | **Hecha** (probada con correo de prueba; falta el despliegue con correo real) |
| 5 | Planes y suscripción manual (sección 8b) | **Hecha** |
| 6 | Ciclo de vida del empleado: baja reversible, reactivación y traspaso de la administración (sección 8c) | **Hecha** |
| 7 | Página "qué ve mi empresa de mí" | Pendiente |
| 8 | Estados por vencimiento (activa → gracia → suspendida → cancelada) y avisos por correo | Pendiente |
| 9 | Cobro manual: proforma, pago por transferencia, número de factura (DGI) | Pendiente |
| 10 | Despliegue con HTTPS, respaldos y correo real (SPF/DKIM/DMARC) | Pendiente |
| 11 | Alertas de abuso · piloto con empresas reales | Pendiente |
| 12 | Cobro en línea (sin guardar nunca datos de tarjetas) | Pendiente |
| 13 | Funciones del plan Profesional (grupos, CSV, tendencias, reentrenamiento) y del plan Empresa (SSO, SCIM, API, auditoría exportable) | Pendiente |

## 8b. Planes y suscripciones (fase 5)

Qué se construyó y por qué, para que se pueda revisar sin leer el código.

**Qué es cada cosa**

- **Plan**: lo que se ofrece (precio por persona, puestos mínimos, topes, campañas, funciones). Vive en la tabla `Plan`, **no en el código**: cambiar un precio es cambiar una fila.
- **Suscripción**: lo que una empresa concreta tiene contratado (plan, estado, puestos, fechas). Una por empresa.
- **Historial** (`SubscriptionEvent`): cada cambio con su valor anterior y nuevo. Solo se inserta, nunca se edita.

**Los cinco planes iniciales** (dólares por persona al mes, pago anual, sin ITBMS):

| Código | Precio | Puestos mínimos | Tope de puestos | Campañas | A la venta |
|---|---|---|---|---|---|
| `PERSONAL` | 0 | 1 | 1 | ninguna | sí |
| `PRUEBA` | 0 (14 días) | 1 | 10 | 1 | sí (automática al aprobar) |
| `BASICO` | 1.00 (mínimo 25/mes) | 10 | — | 1 al mes | sí |
| `PROFESIONAL` | 1.75 | 10 | — | sin límite | **no** |
| `EMPRESA` | 2.75 | 100 | — | sin límite | **no** |

**Reglas que aplica el servicio de derechos** (`backend/src/billing/entitlements.ts`, puro y probado entero):

1. Primero el **permiso** (quién eres), después el **plan** (qué cubre). Son cosas distintas y se comprueban las dos.
2. **Puestos ocupados** = miembros + invitaciones vivas. Retirar una invitación libera su puesto.
3. **Límite efectivo** = lo contratado + el margen del plan (10 % por defecto), nunca por encima del tope duro del plan. Al llegar al 100 % de lo contratado se **avisa**; al pasarse del margen se **bloquea**.
4. **Campañas**: las del periodo que no se cancelaron. En una prueba el periodo empieza cuando empezó la prueba; en el resto, el día 1 del mes.
5. Una **prueba vencida** o una suscripción suspendida o dada de baja no deja invitar ni lanzar campañas (ver y frenar sí, siempre).
6. Los **topes de la plataforma** (3 campañas abiertas, 3–500 personas, 500 correos al día) mandan: un plan puede apretar más, nunca aflojar.
7. Lo que un plan no concede explícitamente, **se niega**.

**Quién puede qué**

| Acción | Quién |
|---|---|
| Ver empresas, planes e historial | `SUPPORT`, `SECURITY_ADMIN`, `OWNER` (permiso `org:list`) |
| Asignar plan, puestos, estado y fechas | `SECURITY_ADMIN` y `OWNER` (`billing:manage`) **+ confirmar la contraseña**; queda en el historial y en la auditoría |
| Ver el plan de su propia empresa (solo lectura) | `ORG_ADMIN` (`myorg:billing-read`) |

**Lo que todavía NO hace esta fase**: cobrar, emitir facturas, calcular impuestos, cambiar de estado al vencer y avisar por correo del vencimiento. Los estados `GRACE`, `SUSPENDED` y `CANCELLED` están definidos pero sin usar.

## 8c. Ciclo de vida del empleado (fase 6)

En una empresa la gente entra, cambia de puesto, se va unos meses y a veces vuelve. Antes de esta fase solo había dos estados —miembro o nada— y sacar a alguien era **borrar** su pertenencia. Eso tenía tres problemas: se perdía quién había estado en la empresa, los informes de campañas pasadas cambiaban al reorganizar la plantilla, y el único administrador no tenía forma de ceder el cargo sin desmontar la empresa.

**Los tres estados de ahora**

| Estado | Qué significa | Cómo se llega |
|---|---|---|
| Activa | Participa con normalidad y ocupa un puesto del plan | Acepta la invitación, o la reactivan |
| **De baja** | Sin acceso a la empresa y sin ocupar puesto; conserva su rol y su historial | Quien administra la da de baja (con motivo opcional) |
| Fuera | Ya no figura: la pertenencia se borró | Se sale por su cuenta, o la quitan definitivamente |

**Qué pasa exactamente al dar de baja a alguien**

1. Pierde el acceso al apartado de la empresa. Su pantalla se lo dice con la fecha y le explica que su cuenta personal no cambió.
2. **Libera su puesto**: la empresa puede incorporar a otra persona sin ampliar el plan.
3. Deja de recibir simulaciones y lecciones asignadas, y no sale en el informe de capacitación.
4. **Su historial se queda**: lo que hizo en campañas y lecciones sigue siendo suyo, y los informes pasados no se mueven.
5. Se le avisa por correo. La empresa ve la baja en su registro de actividad; la plataforma, en la auditoría.
6. Si vuelve, **reactivar** le devuelve acceso y rol. Eso sí, vuelve a pedirle un puesto al plan: si no quedan, primero hay que ampliarlo.

**Traspasar la administración**

Quien administra elige a otra persona activa y con qué rol se queda (empleado, lector de reportes o gestor de campañas). Las dos cosas ocurren **a la vez**, con la fila de la empresa bloqueada, así que nunca hay un instante sin administrador. Lo puede hacer incluso el único administrador que haya: por eso el traspaso es la única acción que no choca con la regla del "último administrador". A quien recibe el cargo se le avisa por correo y se le recuerda que para administrar hace falta la verificación en dos pasos.

**Lo que esta fase NO hace**: grupos o departamentos, importar personas desde un archivo, cambios de puesto con historial de fechas (de qué día a qué día tuvo cada rol) ni bajas automáticas por inactividad. Y seguir las reglas laborales de cada país es cosa de la empresa, no del servicio.

## 9. Aspectos legales a revisar con una persona experta

Esto no es asesoría legal; es la lista de lo que conviene preguntar:

- Base legal para tratar los resultados de las simulaciones de empleados en tu país.
- Si el aviso es suficiente o se necesita un contrato o consentimiento firmado por la empresa.
- Qué pueden ver los empleadores sobre empleados individuales y durante cuánto tiempo se conservan los datos.
- Responsabilidad si una empresa usa el servicio para fines distintos al entrenamiento.
