// Plantillas de correos de simulación de phishing. Viven en el código (como las lecciones): las escribe la plataforma,
// son iguales para todas las empresas, y pasan por reglas automáticas (rules.ts) antes de poder usarse.

export const CATEGORIES = ['credentials', 'document', 'delivery', 'payment', 'authority', 'it-alert'] as const;
export type TemplateCategory = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL: Record<TemplateCategory, string> = {
  credentials: 'Credenciales',
  document: 'Documento compartido',
  delivery: 'Paquetería',
  payment: 'Pagos y facturas',
  authority: 'Suplantación de autoridad',
  'it-alert': 'Alerta de soporte técnico',
};

/** Dónde se puede ver la señal de alarma dentro del correo. */
export const FLAG_PLACES = ['sender', 'subject', 'body', 'link'] as const;
export type FlagPlace = (typeof FLAG_PLACES)[number];

export type TemplateFlag = { where: FlagPlace; text: string };

export type SimTemplate = {
  /** Estable: no se reutiliza para otra plantilla. */
  id: string;
  /** Sube cuando el contenido cambia de fondo. */
  version: number;
  title: string;
  category: TemplateCategory;
  /** 1 = fácil de detectar, 3 = difícil. */
  difficulty: 1 | 2 | 3;
  /** Nombre que se muestra como remitente. Genérico: un área, nunca una persona ni una marca real. */
  sender: string;
  /** Puede usar {{name}} y {{org}}. */
  subject: string;
  /** Párrafos de texto plano. Pueden usar {{name}} y {{org}}; NUNCA enlaces escritos a mano. */
  paragraphs: string[];
  /** Texto del botón o enlace. El destino lo pone el servidor al enviar. */
  linkLabel: string;
  /** Qué debería haber hecho sospechar. Es lo que aprende la persona al descubrir que era un simulacro. */
  flags: TemplateFlag[];
};

/** Lo único que una plantilla puede sustituir. Cualquier otro {{algo}} es un error. */
export const ALLOWED_PLACEHOLDERS = ['name', 'org'] as const;
