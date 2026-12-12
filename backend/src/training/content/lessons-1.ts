import type { Lesson } from './types.js';

export const phishingBasics: Lesson = {
  id: 'phishing-basics',
  version: 1,
  title: 'Qué es el phishing y por qué funciona',
  summary: 'Cómo engañan los mensajes falsos y qué emociones buscan provocar.',
  minutes: 6,
  sections: [
    {
      title: 'Un engaño que apunta a personas, no a máquinas',
      body: [
        'El phishing es un mensaje falso (correo, SMS, chat o llamada) que se hace pasar por alguien de confianza para que hagas algo: entregar una contraseña, abrir un archivo, pagar una factura o compartir un código.',
        'Funciona porque no ataca la tecnología, ataca la prisa y la confianza. Un buen filtro de correo detiene muchos intentos, pero no todos: la última barrera eres tú.',
      ],
    },
    {
      title: 'Las emociones que explotan',
      body: ['Casi todos los mensajes fraudulentos intentan que actúes antes de pensar. Desconfía cuando sientas:'],
      points: [
        'Urgencia: "tu cuenta se cerrará en 24 horas", "actúa ahora".',
        'Miedo: "detectamos una actividad sospechosa", "tienes una multa".',
        'Autoridad: un supuesto jefe, el banco, el área de sistemas o la policía.',
        'Curiosidad o ganancia: un premio, un reembolso, "mira esta foto tuya".',
        'Ayuda: un colega que pide un favor rápido.',
      ],
    },
    {
      title: 'Qué quieren de ti',
      body: ['Detrás de un mensaje así casi siempre hay una de estas peticiones:'],
      points: [
        'Que escribas tu contraseña en una página falsa.',
        'Que abras un archivo adjunto que instala software malicioso.',
        'Que hagas un pago o una transferencia a una cuenta nueva.',
        'Que compartas un código que te llegó (el de tu app autenticadora, el de un SMS).',
        'Que respondas con datos personales para usarlos en otro engaño.',
      ],
    },
    {
      title: 'La regla de oro',
      body: [
        'Si un mensaje te mete prisa y te pide algo, pausa. Verifica por otro camino que tú mismo elijas: abre la página escribiendo su dirección, llama al número que ya tenías, pregunta a la persona por otro chat. Nunca uses los enlaces ni los teléfonos del propio mensaje sospechoso.',
      ],
    },
  ],
  quiz: [
    {
      id: 'pb-1',
      text: '¿Por qué funciona tanto el phishing?',
      options: ['Porque las contraseñas son muy cortas', 'Porque los correos llevan virus invisibles', 'Porque aprovecha la prisa y la confianza de las personas', 'Porque nadie usa antivirus'],
      correct: 2,
      explanation: 'El phishing ataca a la persona: provoca urgencia, miedo o confianza para que actúes sin pensar. Por eso ayuda más pausar que cualquier herramienta.',
    },
    {
      id: 'pb-2',
      text: 'Recibes un mensaje: "Tu cuenta se bloqueará en 2 horas si no confirmas tus datos". ¿Qué señal de alerta tiene?',
      options: ['Está escrito en español', 'Crea urgencia para que no pienses', 'Menciona una cuenta', 'Llegó por la mañana'],
      correct: 1,
      explanation: 'La urgencia artificial es la señal más común. Una empresa seria no te obliga a decidir en minutos y por un enlace.',
    },
    {
      id: 'pb-3',
      text: 'Un mensaje que parece del banco te pide actuar. ¿Cuál es la forma más segura de comprobarlo?',
      options: ['Hacer clic en el enlace del mensaje para ver si abre', 'Responder al mensaje preguntando si es real', 'Reenviarlo a un compañero para que lo abra', 'Escribir tú mismo la dirección del banco o llamar al número de tu tarjeta'],
      correct: 3,
      explanation: 'Verifica siempre por un camino que tú elijas, no por los datos que trae el mensaje: el enlace, el teléfono o la respuesta podrían llevar al atacante.',
    },
    {
      id: 'pb-4',
      text: '¿Cuál de estas cosas NO suele pedirte un mensaje de phishing?',
      options: ['Que escribas tu contraseña en una página', 'Que dejes de usar internet para siempre', 'Que compartas un código que te llegó', 'Que abras un adjunto'],
      correct: 1,
      explanation: 'Los atacantes buscan contraseñas, códigos, archivos abiertos o pagos. Nunca piden nada que no les sirva para entrar o cobrar.',
    },
  ],
};

export const emailCheck: Lesson = {
  id: 'email-check',
  version: 1,
  title: 'Cómo revisar un correo sospechoso',
  summary: 'Remitente, enlaces, tono y adjuntos: qué mirar en 30 segundos.',
  minutes: 7,
  sections: [
    {
      title: 'Empieza por el remitente',
      body: [
        'El nombre que ves ("Soporte Técnico") lo puede escribir cualquiera. Lo que cuenta es la dirección completa. Revísala con calma:',
      ],
      points: [
        'Dominios casi iguales: "empresa-seguridad.com" no es "empresa.com"; "rnicrosoft" usa una r y una n en lugar de una m.',
        'Un dominio gratuito (gmail, outlook) para algo que debería venir de una empresa.',
        'Una dirección distinta a la de "Responder a" cuando respondes.',
        'Un correo "interno" de un jefe que llega desde una dirección externa.',
      ],
    },
    {
      title: 'Los enlaces',
      body: [
        'Antes de hacer clic, acerca el cursor al enlace (sin pulsar) y mira la dirección real que aparece abajo. En el móvil, mantén pulsado para verla.',
        'El texto de un enlace puede decir una cosa y llevar a otra. Fíjate en lo que hay justo antes de la primera barra: en "https://banco.seguridad-cuenta.com/login" el sitio real es seguridad-cuenta.com, no banco.',
      ],
    },
    {
      title: 'El tono y el contenido',
      body: ['Hay señales que se repiten:'],
      points: [
        'Saludos genéricos ("Estimado cliente") en un mensaje que dice conocerte.',
        'Faltas de ortografía raras, traducciones extrañas o un diseño que no coincide con la empresa.',
        'Peticiones que se salen de lo normal: cambiar una cuenta de pago, comprar tarjetas de regalo, saltarse un proceso.',
        'Que te pidan guardar el secreto o no consultarlo con nadie.',
      ],
    },
    {
      title: 'Los adjuntos',
      body: [
        'No abras adjuntos que no esperabas, aunque vengan de alguien conocido: su cuenta pudo estar comprometida. Desconfía de archivos comprimidos, de documentos que piden "habilitar contenido" o "activar macros" y de facturas que no reconoces.',
        'Ante la duda, no lo abras y avisa a quien gestione la seguridad.',
      ],
    },
  ],
  quiz: [
    {
      id: 'ec-1',
      text: 'El remitente muestra "Soporte IT" pero la dirección es soporte@tuempresa-ayuda.net. ¿Qué haces?',
      options: ['Confío: el nombre es "Soporte IT"', 'Respondo para confirmar', 'Abro el adjunto en un equipo viejo', 'Desconfío: el nombre se puede escribir libremente y el dominio no es el de mi empresa'],
      correct: 3,
      explanation: 'El nombre visible no prueba nada. Compara siempre el dominio con el verdadero de tu empresa.',
    },
    {
      id: 'ec-2',
      text: 'En el enlace https://banco.seguridad-cuenta.com/login, ¿a qué sitio perteneces realmente?',
      options: ['seguridad-cuenta.com', 'banco.com', 'login.com', 'No se puede saber'],
      correct: 0,
      explanation: 'Manda el dominio que está justo antes de la primera barra. Lo que va a su izquierda (banco.) es solo un subdominio que controla el dueño de seguridad-cuenta.com.',
    },
    {
      id: 'ec-3',
      text: '¿Cómo ves a dónde lleva realmente un enlace sin abrirlo?',
      options: ['Acercando el cursor (o manteniéndolo pulsado en el móvil)', 'Pulsándolo rápido y cerrando la pestaña', 'Imprimiendo el correo', 'No hay forma'],
      correct: 0,
      explanation: 'Al pasar el cursor, el navegador o el cliente de correo muestra la dirección real. Si no coincide con el texto, es una señal clara.',
    },
    {
      id: 'ec-4',
      text: 'Un colega te manda una factura que no esperabas y te pide "habilitar el contenido" del documento. ¿Qué haces?',
      options: ['La abro: es un colega', 'La abro pero sin habilitar nada', 'La reenvío a todo el equipo', 'No la abro y le pregunto por otro medio si la envió'],
      correct: 3,
      explanation: 'La cuenta de tu colega pudo estar comprometida. Verifica por otro canal y avisa a seguridad antes de abrir nada.',
    },
    {
      id: 'ec-5',
      text: '¿Cuál de estas es una señal de alerta?',
      options: ['Que el correo me llame por mi nombre', 'Que tenga el logotipo de la empresa', 'Que me pida cambiar una cuenta de pago y no decírselo a nadie', 'Que llegue en horario laboral'],
      correct: 2,
      explanation: 'Pedir un cambio de pago con secretismo es el fraude típico de "suplantación de jefe o proveedor". El logotipo se copia en segundos.',
    },
  ],
};
