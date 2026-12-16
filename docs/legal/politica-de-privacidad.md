# Política de privacidad

**Versión 1.0 · vigente desde [FECHA DE PUBLICACIÓN]**

> Plantilla preparada para la República de Panamá (Ley 81 de 2019 sobre Protección de Datos Personales y Decreto Ejecutivo 285 de 2021). Completa los datos entre [CORCHETES] y haz que la revise un abogado panameño antes de publicarla (ver `LEEME.md`).

## 1. Quién es responsable de tus datos

| Dato | Quién decide para qué se usa |
|---|---|
| Tu **cuenta** (correo, nombre, contraseña, seguridad del acceso) | **La Plataforma**: [RAZÓN SOCIAL], [RUC], [DIRECCIÓN], Panamá. Contacto de privacidad: [CORREO DE PRIVACIDAD] |
| Tu **participación en una organización** (capacitación, simulaciones y resultados) | **Tu organización** es la responsable del tratamiento. La Plataforma actúa por encargo suyo, como **custodio de la base de datos** |

Si eres empleado y tienes preguntas sobre cómo tu empleador usa los resultados, pregúntale primero a tu organización. Para ejercer tus derechos sobre la cuenta, nos puedes escribir a nosotros.

## 2. Qué datos tratamos y para qué

| Datos | Para qué | Base |
|---|---|---|
| Correo, nombre, contraseña (guardada solo como hash **argon2id**, nunca en claro) | Crear y mantener tu cuenta | Ejecución del servicio |
| Secreto del MFA (**cifrado**) y códigos de recuperación (solo hash) | Verificación en dos pasos | Ejecución del servicio y seguridad |
| Sesiones, **dirección IP** y **navegador** (user-agent), dispositivos conocidos (solo hash del identificador) | Mantener tu sesión, avisarte de accesos desde un navegador nuevo, detectar fraude | Seguridad / interés legítimo |
| Registro de seguridad: inicios de sesión, cambios de contraseña, uso de permisos, acciones de administración | Detectar abusos, investigar incidentes, rendir cuentas | Seguridad / interés legítimo y obligación de diligencia |
| Pertenencia a una organización, rol, aceptación del aviso | Prestar el servicio a tu organización | Contrato de tu organización y tu consentimiento al aviso |
| Progreso en lecciones (intentos, puntaje, fecha) | Capacitación | Contrato / consentimiento al aviso |
| Simulaciones: si se te envió el correo, si **hiciste clic**, si lo **reportaste** y cuándo | Medir y mejorar la formación | Consentimiento al aviso de tu organización |
| Correos transaccionales (verificación, recuperación, avisos de seguridad, invitaciones y simulacros) | Prestar el servicio | Ejecución del servicio |

**Lo que NO hacemos:**
- No guardamos lo que escribas en una página de simulacro (ni contraseñas ni nada).
- No medimos aperturas de correo ni usamos píxeles de seguimiento.
- No vendemos tus datos ni los usamos para publicidad.
- No tomamos decisiones automatizadas con efectos legales sobre ti.

No pedimos datos sensibles en el sentido de la Ley 81 (salud, religión, origen racial, etc.).

## 3. Cuándo se te envían simulaciones

Solo si perteneces a una organización, **aceptaste su aviso** y tu correo es de un dominio verificado por ella. Los envíos tienen un descanso mínimo entre sí, y se vuelve a comprobar todo justo antes de enviar. Si sales de la organización o dejas de cumplir las condiciones, dejas de recibirlos.

## 4. Quién ve tus resultados

- Por defecto, tu organización ve **solo totales**, sin nombres, y no se muestran cifras de grupos de **menos de 3 personas**.
- Si tu organización activa la visibilidad **con nombres**, se te pide **aceptar de nuevo el aviso** antes de seguir.
- Cada consulta de resultados por un administrador **queda registrada**.
- El equipo de la Plataforma **no ve resultados individuales** de las organizaciones. Solo accede a datos de cuentas cuando es necesario para soporte o seguridad, y ese acceso queda registrado.

## 5. Con quién compartimos datos

Solo con proveedores que nos ayudan a prestar el servicio y que están obligados a protegerlos:

- Alojamiento y base de datos: [PROVEEDOR, PAÍS]
- Envío de correo: [PROVEEDOR, PAÍS]
- [OTROS, si los hay]

También si una autoridad competente lo exige conforme a la ley. Si algún proveedor está fuera de Panamá, la **transferencia internacional** se hace a países o entidades con un nivel de protección adecuado o con las garantías contractuales que exige la Ley 81.

## 6. Cookies

Usamos solo cookies **necesarias**: la de sesión (se borra al cerrar el navegador), la de protección contra ataques CSRF y la que recuerda tu dispositivo (hasta **180 días**) para avisarte si alguien entra desde un navegador desconocido. No usamos cookies de publicidad ni de analítica de terceros.

## 7. Cuánto tiempo guardamos los datos

| Datos | Plazo |
|---|---|
| Cuenta, progreso y pertenencia | Mientras tengas la cuenta; se borran al eliminarla |
| Resultados de simulaciones | Hasta que elimines tu cuenta o salgas de la organización y esta lo pida; máximo **[24] meses** desde la campaña |
| Sesiones | Se borran al caducar o cerrar sesión |
| Dispositivos conocidos | Hasta 180 días sin uso |
| Contadores de intentos fallidos | Se borran a los pocos minutos de vencer el bloqueo (15 min) |
| Enlaces de verificación y recuperación | Caducan (24 h y 30 min) y se limpian periódicamente |
| Registro de seguridad | **[24] meses**; al eliminar tu cuenta se conserva sin vínculo a tus datos personales, solo con un identificador anónimo, por seguridad y rendición de cuentas |
| Obligaciones legales o contables | El tiempo que la ley exija |

## 8. Tus derechos

Conforme a la Ley 81 de 2019 tienes derecho de **acceso, rectificación, cancelación, oposición y portabilidad**, y puedes **revocar tu consentimiento** cuando el tratamiento se base en él.

Dentro de la aplicación puedes:
- **Descargar una copia de tus datos** (Ajustes → Descargar mis datos), incluidas tus simulaciones.
- **Eliminar tu cuenta** (Ajustes), lo que borra tus datos personales.
- Ver y cerrar tus **sesiones y dispositivos**.

Para cualquier otra solicitud, escribe a [CORREO DE PRIVACIDAD] indicando qué derecho quieres ejercer. Responderemos dentro de los plazos legales. Si piensas que no hemos atendido bien tu solicitud, puedes presentar una **reclamación ante la Autoridad Nacional de Transparencia y Acceso a la Información (ANTAI)**.

Si el tratamiento lo hace tu organización, también puedes dirigirte a ella.

## 9. Seguridad

Protegemos los datos con: contraseñas con hash argon2id, verificación en dos pasos (obligatoria para quienes administran y opcional para el resto, con recordatorios por correo), secretos cifrados (AES-256-GCM), tokens guardados solo como hash, conexión cifrada (HTTPS) [CONFIRMAR al desplegar], base de datos con privilegios mínimos, registro de seguridad que no se puede modificar desde la aplicación, límites de intentos y doble aprobación en acciones críticas. Ningún sistema es infalible. Si ocurre una **brecha de seguridad** que afecte tus datos, te lo comunicaremos sin demora indebida y lo notificaremos a la autoridad en los términos de la ley.

## 10. Menores de edad

El servicio es para **mayores de 18 años**. No recopilamos datos de menores de forma intencionada; si detectamos una cuenta de un menor, la cerraremos.

## 11. Cambios en esta política

Si cambiamos algo importante (por ejemplo, para qué usamos los datos o con quién los compartimos), te avisaremos por correo o en la aplicación con antelación razonable. La versión vigente siempre estará en [URL].

## 12. Contacto

[CORREO DE PRIVACIDAD] · [DIRECCIÓN] · Panamá
