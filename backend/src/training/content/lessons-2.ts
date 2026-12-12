import type { Lesson } from './types.js';

export const fakeSites: Lesson = {
  id: 'fake-sites',
  version: 1,
  title: 'Enlaces y páginas falsas',
  summary: 'Por qué el candado no basta y cómo entrar a un sitio con seguridad.',
  minutes: 6,
  sections: [
    {
      title: 'Una página falsa se ve igual que la verdadera',
      body: [
        'Copiar el aspecto de una página es muy fácil. La página falsa te pide tu usuario y contraseña, los guarda para el atacante y a veces te reenvía a la verdadera para que no sospeches.',
      ],
    },
    {
      title: 'El candado no significa "es seguro"',
      body: [
        'El candado (HTTPS) solo indica que la conexión va cifrada hacia ese sitio. Las páginas falsas también pueden tenerlo. No dice quién es el sitio, y eso es lo que importa.',
        'Lo que debes comprobar es el dominio: lo que aparece justo antes de la primera barra en la barra de direcciones.',
      ],
    },
    {
      title: 'Cómo entrar con seguridad',
      body: ['Hábitos que te protegen casi siempre:'],
      points: [
        'Escribe la dirección tú mismo o usa un marcador que guardaste. No entres a servicios importantes desde un enlace de un mensaje.',
        'Usa un gestor de contraseñas: solo rellenará tus datos en el sitio verdadero. Si no los rellena, desconfía.',
        'Activa la verificación en dos pasos en todas las cuentas importantes.',
        'Si algo te pide iniciar sesión de nuevo sin motivo, cierra y entra por tu cuenta.',
      ],
    },
    {
      title: 'Códigos QR y acortadores',
      body: [
        'Un QR o un enlace acortado esconde el destino. Antes de seguirlo, mira la dirección que muestra tu teléfono y no lo hagas si el QR está pegado sobre otro o llegó de alguien desconocido.',
      ],
    },
  ],
  quiz: [
    {
      id: 'fs-1',
      text: 'Una página muestra el candado de HTTPS. ¿Qué garantiza eso?',
      options: ['Que la página es de la empresa que dice ser', 'Que la conexión va cifrada, pero no quién es el sitio', 'Que no tiene virus', 'Que es legal'],
      correct: 1,
      explanation: 'El candado cifra la conexión, no certifica la honestidad del sitio. Las páginas falsas también lo usan.',
    },
    {
      id: 'fs-2',
      text: '¿Qué hace un gestor de contraseñas que te ayuda a detectar páginas falsas?',
      options: ['Bloquea todos los correos sospechosos', 'Solo rellena tus datos en el sitio verdadero', 'Cambia tu contraseña cada hora', 'Cierra las pestañas peligrosas'],
      correct: 1,
      explanation: 'Si el gestor no ofrece rellenar tus datos en una página que parece tu banco, probablemente no es tu banco.',
    },
    {
      id: 'fs-3',
      text: 'Un mensaje dice que debes iniciar sesión para ver un documento compartido. ¿Cuál es la forma más segura?',
      options: ['Hacer clic y entrar rápido', 'Reenviar el enlace a un colega', 'Responder con mi contraseña para que lo vean', 'Abrir el servicio por mi cuenta (marcador o escribiendo la dirección) y buscar el documento allí'],
      correct: 3,
      explanation: 'Entrar por tu propio camino elimina el riesgo de una página falsa. Si el documento existe, lo verás en tu cuenta.',
    },
    {
      id: 'fs-4',
      text: 'Encuentras un código QR pegado encima de otro en un parquímetro. ¿Qué haces?',
      options: ['Lo escaneo: es práctico', 'Lo escaneo pero sin dar datos', 'Lo ignoro y uso otro método de pago', 'Le saco una foto y la subo a redes'],
      correct: 2,
      explanation: 'Los QR pegados encima de otros son un fraude conocido. Si hay dudas, usa otro método o la aplicación oficial.',
    },
  ],
};

export const messagesAndCalls: Lesson = {
  id: 'messages-and-calls',
  version: 1,
  title: 'SMS, mensajería y llamadas: el phishing fuera del correo',
  summary: 'Cómo reconocer fraudes por móvil y por qué nunca se comparte un código.',
  minutes: 6,
  sections: [
    {
      title: 'Otros canales, el mismo engaño',
      body: [
        'Los atacantes usan el canal en el que más confías: SMS, WhatsApp, redes sociales o una llamada. Un mensaje corto, con un enlace y mucha prisa, suele ser un intento de fraude.',
        'Las llamadas pueden parecer legítimas: el número se puede falsificar y las voces, imitar.',
      ],
    },
    {
      title: 'Los códigos son tuyos y de nadie más',
      body: [
        'Nadie legítimo te pedirá nunca el código de verificación que te llega por SMS ni el de tu app autenticadora: ni el banco, ni soporte técnico, ni tu jefe. Quien lo pide está intentando entrar a tu cuenta en ese mismo momento.',
      ],
    },
    {
      title: 'La fatiga de aprobaciones',
      body: [
        'Si te llegan varias notificaciones de "¿Eres tú quien inicia sesión?" que no provocaste, alguien conoce tu contraseña e intenta cansarte para que apruebes una. Rechaza todas, cambia tu contraseña y avisa a seguridad.',
      ],
    },
    {
      title: 'Qué hacer ante una llamada o un chat urgente',
      body: [],
      points: [
        'Cuelga y vuelve a llamar tú al número oficial que ya conocías.',
        'Desconfía de quien pide mantener el secreto o actuar en minutos.',
        'Si "un directivo" te escribe por un chat nuevo pidiendo un favor o una compra, confírmalo por otro medio.',
        'No instales aplicaciones ni compartas tu pantalla a petición de quien te llamó.',
      ],
    },
  ],
  quiz: [
    {
      id: 'mc-1',
      text: 'Alguien que dice ser del banco te pide el código que te acaba de llegar por SMS. ¿Qué haces?',
      options: ['Se lo doy: es del banco', 'Se lo doy solo si me da su nombre', 'Se lo doy si me suena la voz', 'Cuelgo y no lo comparto nunca'],
      correct: 3,
      explanation: 'Ningún servicio legítimo pide ese código. Quien lo solicita está entrando a tu cuenta en ese momento.',
    },
    {
      id: 'mc-2',
      text: 'Te llegan 6 notificaciones seguidas pidiendo aprobar un inicio de sesión que no hiciste. ¿Qué haces?',
      options: ['Las rechazo, cambio mi contraseña y aviso a seguridad', 'Apruebo una para que paren', 'Las ignoro', 'Reinicio el teléfono'],
      correct: 0,
      explanation: 'El atacante ya tiene tu contraseña y busca cansarte. Rechazar, cambiar la contraseña y avisar corta el intento.',
    },
    {
      id: 'mc-3',
      text: 'Un número desconocido te llama diciendo ser de "Soporte" y te pide instalar una aplicación para ayudarte. ¿Qué haces?',
      options: ['Cuelgo y llamo al soporte oficial por su número conocido', 'La instalo si habla con seguridad', 'Le pido que me la envíe por correo', 'Comparto la pantalla pero sin teclear'],
      correct: 0,
      explanation: 'Las aplicaciones de acceso remoto dan control total. Verifica llamando tú mismo a un número oficial.',
    },
    {
      id: 'mc-4',
      text: 'Un contacto nuevo por chat, con la foto de tu director, te pide comprar tarjetas de regalo y mantenerlo en secreto. ¿Qué es lo más probable?',
      options: ['Que el director tiene una urgencia', 'Un fraude de suplantación', 'Una prueba de rendimiento', 'Un error de la aplicación'],
      correct: 1,
      explanation: 'La combinación de autoridad, urgencia, secreto y tarjetas de regalo es el patrón clásico del fraude de suplantación.',
    },
  ],
};

export const attachmentsAndQr: Lesson = {
  id: 'attachments',
  version: 1,
  title: 'Archivos adjuntos y descargas',
  summary: 'Qué archivos son peligrosos y cómo decidir si abrirlos.',
  minutes: 5,
  sections: [
    {
      title: 'Un archivo puede ejecutar código',
      body: [
        'Abrir un archivo no es inocente: algunos instalan programas, otros contienen "macros" (pequeños programas dentro de un documento) y otros llevan enlaces a páginas falsas. Un virus puede venir en un documento que parece una factura.',
      ],
    },
    {
      title: 'Señales de un adjunto peligroso',
      body: [],
      points: [
        'Llegó sin que lo esperaras, o con un asunto genérico ("Factura", "Pedido", "Aviso importante").',
        'Es un archivo comprimido (ZIP, RAR) o con doble extensión, como "factura.pdf.exe".',
        'Un documento de Office que pide "habilitar contenido" o "activar macros".',
        'Un PDF que te pide iniciar sesión para verlo.',
      ],
    },
    {
      title: 'Cómo actuar',
      body: ['Antes de abrir cualquier archivo inesperado:'],
      points: [
        'Pregunta al remitente por otro medio si lo envió.',
        'No habilites macros ni contenido a menos que un responsable de tu organización lo confirme.',
        'Descarga solo desde sitios oficiales; los "programas gratis" suelen traer sorpresas.',
        'Si ya lo abriste y algo raro pasó, desconecta el equipo de la red y avisa de inmediato.',
      ],
    },
  ],
  quiz: [
    {
      id: 'at-1',
      text: '¿Cuál de estos archivos es más sospechoso?',
      options: ['factura.pdf.exe', 'informe-trimestral.pdf enviado por tu jefe, que lo mencionó en la reunión', 'Una imagen que tú mismo pediste', 'Un documento de tu equipo en la carpeta compartida'],
      correct: 0,
      explanation: 'Una doble extensión es un truco clásico: el archivo real es un programa (.exe) que finge ser un PDF.',
    },
    {
      id: 'at-2',
      text: 'Abres un documento de Word y te pide "Habilitar contenido" para ver el texto. ¿Qué haces?',
      options: ['Habilito: es normal', 'Habilito pero sin conexión a internet', 'Lo reenvío a un compañero', 'No habilito y pregunto a seguridad o al remitente'],
      correct: 3,
      explanation: 'Habilitar contenido ejecuta las macros, que es la vía habitual para instalar software malicioso.',
    },
    {
      id: 'at-3',
      text: 'Un cliente te envía un ZIP que no esperabas. ¿Qué haces?',
      options: ['Lo abro: es un cliente', 'Lo descomprimo y miro con cuidado', 'Lo borro y no digo nada', 'Le pregunto por otro medio si lo envió antes de abrirlo'],
      correct: 3,
      explanation: 'Su cuenta pudo estar comprometida. Confirmar por otro canal te protege a ti y le avisa a él.',
    },
  ],
};

export const ifYouClicked: Lesson = {
  id: 'if-you-clicked',
  version: 1,
  title: 'Si ya caíste: qué hacer y cómo reportar',
  summary: 'Los primeros minutos importan. Reportar rápido no es un castigo, es la defensa.',
  minutes: 5,
  sections: [
    {
      title: 'Le puede pasar a cualquiera',
      body: [
        'Los atacantes profesionales engañan también a personas expertas. Lo importante no es no equivocarse nunca, sino avisar rápido: cada minuto cuenta y un aviso a tiempo suele evitar el daño.',
        'Una organización con buena cultura de seguridad agradece los reportes, incluso si fue una falsa alarma.',
      ],
    },
    {
      title: 'Si hiciste clic o abriste un archivo',
      body: [],
      points: [
        'No te quedes callado ni intentes arreglarlo solo: avisa de inmediato a quien gestione la seguridad.',
        'Si no escribiste datos, desconecta el equipo de la red por precaución y espera instrucciones.',
        'No borres el mensaje: sirve como prueba para investigar.',
      ],
    },
    {
      title: 'Si escribiste una contraseña o un código',
      body: [],
      points: [
        'Cambia esa contraseña ya, desde un camino seguro (escribiendo tú la dirección), y en cualquier otro sitio donde la usaras.',
        'Cierra todas las sesiones activas de tu cuenta.',
        'Comprueba que nadie haya añadido reglas de reenvío o dispositivos nuevos.',
        'Avisa para que revisen si hubo accesos.',
      ],
    },
    {
      title: 'Si hiciste un pago',
      body: [
        'Llama de inmediato a tu banco para intentar detener o recuperar la operación: las primeras horas son decisivas. Después informa a tu organización.',
      ],
    },
  ],
  quiz: [
    {
      id: 'ic-1',
      text: 'Hiciste clic en un enlace sospechoso, pero no escribiste nada. ¿Qué haces?',
      options: ['Aviso de inmediato a seguridad y sigo sus instrucciones', 'Nada: no pasó nada', 'Espero a ver si ocurre algo raro', 'Reinicio el equipo y sigo trabajando'],
      correct: 0,
      explanation: 'Algunos enlaces instalan cosas sin pedirte datos. Avisar enseguida permite revisar el equipo antes de que haya daño.',
    },
    {
      id: 'ic-2',
      text: 'Escribiste tu contraseña en una página falsa. ¿Qué es lo primero?',
      options: ['Esperar al fin de semana', 'Borrar el correo', 'Cambiarla ya, desde un camino seguro, y en todos los sitios donde la repitas', 'Cambiar solo una letra'],
      correct: 2,
      explanation: 'La contraseña ya está en manos del atacante. Cambiarla rápido y en todos los sitios donde la repetías corta el acceso.',
    },
    {
      id: 'ic-3',
      text: '¿Por qué conviene reportar aunque no estés seguro de que fue un engaño?',
      options: ['Porque un aviso temprano permite actuar antes de que haya daño y ayuda a proteger a los demás', 'Porque está obligado por ley', 'Para que sancionen a alguien', 'No conviene: es mejor callar'],
      correct: 0,
      explanation: 'Un reporte temprano protege a toda la organización. Callar da ventaja al atacante.',
    },
    {
      id: 'ic-4',
      text: 'Hiciste una transferencia a una cuenta que resultó ser falsa. ¿Cuál es el primer paso?',
      options: ['Llamar de inmediato a tu banco', 'Esperar a que respondan', 'Escribir al estafador para pedirle que devuelva el dinero', 'Hacer otra transferencia'],
      correct: 0,
      explanation: 'Las primeras horas son decisivas para intentar detener la operación. Después, informa a tu organización.',
    },
  ],
};
