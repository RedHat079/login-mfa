import type { MailMessage } from './mail.service.js';

// Plantillas de correo: texto plano + HTML mínimo (sin imágenes ni scripts ni rastreadores).
// Todo dato que escribió un usuario (nombre, navegador...) se escapa antes de ir al HTML.

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Los asuntos son fijos (sin datos del usuario): no hay forma de inyectar cabeceras ni de falsificar un asunto. */
function build(to: string, subject: string, lines: string[], link?: { label: string; url: string }): MailMessage {
  const text = [...lines, ...(link ? ['', `${link.label}: ${link.url}`] : []), '', '— Simulacro 507'].join('\n');
  const html =
    `<div style="font-family:sans-serif;max-width:32rem">` +
    lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('') +
    (link ? `<p><a href="${escapeHtml(link.url)}">${escapeHtml(link.label)}</a></p>` : '') +
    `<p style="color:#666">— Simulacro 507</p></div>`;
  return { to, subject, text, html };
}

export const templates = {
  verifyEmail: (to: string, name: string, url: string) =>
    build(to, 'Confirma tu correo', [
      `Hola, ${name}.`,
      'Para activar tu cuenta, confirma que este correo es tuyo. El enlace vale 24 horas y solo se puede usar una vez.',
      'Si no creaste una cuenta, ignora este mensaje: no pasará nada.',
    ], { label: 'Confirmar mi correo', url }),

  passwordReset: (to: string, name: string, url: string) =>
    build(to, 'Restablece tu contraseña', [
      `Hola, ${name}.`,
      'Alguien pidió restablecer la contraseña de tu cuenta. El enlace vale 30 minutos y solo se puede usar una vez.',
      'Si tienes activa la verificación en dos pasos, necesitarás además un código de tu app (o uno de recuperación).',
      'Si no fuiste tú, ignora este mensaje: tu contraseña no cambia mientras no se use el enlace.',
    ], { label: 'Restablecer mi contraseña', url }),

  accountAlreadyExists: (to: string, name: string, loginUrl: string) =>
    build(to, 'Alguien intentó registrarse con tu correo', [
      `Hola, ${name}.`,
      'Alguien intentó crear una cuenta con este correo, pero ya tienes una.',
      'Si fuiste tú, simplemente inicia sesión. Si no, puedes ignorar este mensaje: tu cuenta no ha cambiado.',
    ], { label: 'Iniciar sesión', url: loginUrl }),

  newDeviceLogin: (to: string, name: string, when: Date, ip: string | undefined, device: string | undefined, viaRecovery: boolean) =>
    build(to, 'Nuevo inicio de sesión en tu cuenta', [
      `Hola, ${name}.`,
      `Se inició sesión en tu cuenta desde un navegador que no habíamos visto antes${viaRecovery ? ', usando un código de recuperación' : ''}.`,
      `Fecha: ${when.toISOString().replace('T', ' ').slice(0, 19)} UTC · IP: ${ip ?? 'desconocida'} · Dispositivo: ${device ?? 'desconocido'}`,
      'Si fuiste tú, no tienes que hacer nada. Si no lo reconoces, alguien conoce tu contraseña y tu código: inicia sesión, cambia tu contraseña y cierra las demás sesiones desde Ajustes → Seguridad.',
    ]),

  orgInvitation: (to: string, orgName: string, roleLabel: string, appUrl: string) =>
    build(to, 'Te invitaron a una organización', [
      `${orgName} te invitó a unirte como ${roleLabel} a su programa de entrenamiento contra el phishing.`,
      'Inicia sesión con este mismo correo y verás la invitación en "Mi organización". Antes de aceptar podrás leer exactamente qué se registra. La invitación vale 7 días.',
      'Si no esperabas este mensaje, ignóralo: no pasará nada.',
    ], { label: 'Ver mi invitación', url: `${appUrl}/org` }),

  orgDecision: (to: string, name: string, orgName: string, kind: 'approved' | 'rejected' | 'suspended' | 'reactivated', reason?: string) => {
    const content = {
      approved: ['Tu organización fue aprobada', `${orgName} ya está activa: puedes verificar tus dominios e invitar a tu equipo.`],
      rejected: ['Tu solicitud de organización no fue aprobada', `No aprobamos la solicitud de ${orgName}.`],
      suspended: ['Tu organización fue suspendida', `${orgName} quedó suspendida: sus miembros solo pueden consultar su información y salir de ella.`],
      reactivated: ['Tu organización fue reactivada', `${orgName} volvió a estar activa.`],
    }[kind];
    return build(to, content[0], [`Hola, ${name}.`, content[1], ...(reason ? [`Motivo: ${reason}`] : [])]);
  },

  mfaReminder: (to: string, name: string, url: string) =>
    build(to, 'Protege tu cuenta con la verificación en dos pasos', [
      `Hola, ${name}.`,
      'Tu cuenta solo está protegida con la contraseña. Si alguien la adivina o la roba, puede entrar.',
      'Activar la verificación en dos pasos toma un par de minutos: entra, ve a "Seguridad de la cuenta" y escanea el código con una app como Google Authenticator o Aegis.',
      'Es opcional. Te lo recordaremos de vez en cuando mientras no esté activa.',
    ], { label: 'Activar la verificación en dos pasos', url }),

  accountDeleted: (to: string, name: string) =>
    build(to, 'Tu cuenta fue eliminada', [
      `Hola, ${name}.`,
      'Tu cuenta y tus datos personales se han eliminado, como pediste. Este es el último correo que recibirás de nosotros.',
      'Si NO fuiste tú, alguien tenía tu contraseña y tu código de verificación: cambia la contraseña de tu correo y revisa tus otras cuentas. Puedes volver a registrarte cuando quieras.',
    ]),

  orgRemoved: (to: string, name: string, orgName: string) =>
    build(to, 'Ya no perteneces a una organización', [
      `Hola, ${name}.`,
      `Un administrador de ${orgName} te quitó de la organización. Ya no recibirás sus simulaciones ni lecciones.`,
      'Si crees que fue un error, habla con esa organización. Tu cuenta no ha cambiado.',
    ]),

  orgArchived: (to: string, name: string, orgName: string) =>
    build(to, 'Tu acceso a una organización está desactivado', [
      `Hola, ${name}.`,
      `Un administrador de ${orgName} te dio de baja. No recibirás más simulaciones ni lecciones de esa organización y, por ahora, no puedes entrar a su apartado.`,
      'Tu cuenta personal no ha cambiado y tu historial se conserva: si te reactivan, lo recuperas tal cual. Si crees que fue un error, habla con esa organización.',
    ]),

  orgReactivated: (to: string, name: string, orgName: string) =>
    build(to, 'Tu acceso a una organización se reactivó', [
      `Hola, ${name}.`,
      `Un administrador de ${orgName} te dio de alta otra vez. Vuelves a tener acceso a su apartado, con el mismo rol y tu historial anterior.`,
      'Si no esperabas esto, habla con esa organización.',
    ]),

  orgAdminTransferred: (to: string, name: string, orgName: string) =>
    build(to, 'Ahora administras una organización', [
      `Hola, ${name}.`,
      `Quien administraba ${orgName} te traspasó la administración. Desde ahora puedes invitar personas, ver el plan contratado y gestionar las campañas.`,
      'Para administrar se exige la verificación en dos pasos: si aún no la tienes activa, la app te la pedirá al entrar.',
    ]),

  securityNotice: (to: string, name: string, what: string, when: Date, ip: string | undefined, device: string | undefined) =>
    build(to, 'Cambio de seguridad en tu cuenta', [
      `Hola, ${name}.`,
      `${what}.`,
      `Fecha: ${when.toISOString().replace('T', ' ').slice(0, 19)} UTC · IP: ${ip ?? 'desconocida'} · Dispositivo: ${device ?? 'desconocido'}`,
      'Si fuiste tú, no tienes que hacer nada. Si no reconoces este cambio, inicia sesión, cambia tu contraseña y cierra las demás sesiones desde Ajustes → Seguridad.',
    ]),
};
