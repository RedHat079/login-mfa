// Contenido de la capacitación. Vive en el código (no en la base de datos): se revisa como cualquier cambio,
// y las respuestas correctas nunca están en una tabla que se pueda filtrar ni salen en la lección que ve la persona.

export type LessonSection = {
  title: string;
  /** Párrafos de texto plano (la interfaz los muestra escapados: no hay HTML). */
  body: string[];
  /** Lista de puntos clave, opcional. */
  points?: string[];
};

export type QuizQuestion = {
  /** Estable: no se reutiliza para otra pregunta aunque cambie el texto. */
  id: string;
  text: string;
  options: string[];
  /** Posición de la opción correcta. SOLO se usa en el servidor, al corregir. */
  correct: number;
  /** Se muestra después de responder, acierte o falle: aquí está el aprendizaje. */
  explanation: string;
};

export type Lesson = {
  /** Identificador estable en la URL y en la base de datos. */
  id: string;
  /** Sube cuando el contenido cambia de forma importante: quien la aprobó antes debe repetirla. */
  version: number;
  title: string;
  summary: string;
  minutes: number;
  sections: LessonSection[];
  quiz: QuizQuestion[];
};

/** Porcentaje mínimo de aciertos para aprobar. */
export const PASS_SCORE = 80;
