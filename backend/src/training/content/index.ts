import { attachmentsAndQr, fakeSites, ifYouClicked, messagesAndCalls } from './lessons-2.js';
import { emailCheck, phishingBasics } from './lessons-1.js';
import type { Lesson } from './types.js';

export { PASS_SCORE } from './types.js';
export type { Lesson, LessonSection, QuizQuestion } from './types.js';

/** El temario, en el orden en que se recomienda estudiarlo. */
export const LESSONS: readonly Lesson[] = [phishingBasics, emailCheck, fakeSites, messagesAndCalls, attachmentsAndQr, ifYouClicked];

export const findLesson = (id: string): Lesson | undefined => LESSONS.find((l) => l.id === id);
