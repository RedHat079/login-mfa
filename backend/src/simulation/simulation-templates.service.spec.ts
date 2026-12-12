import { SimulationTemplatesService } from './simulation-templates.service.js';
import { TEMPLATES } from './templates/catalog.js';
import type { SimTemplate } from './templates/types.js';

describe('SimulationTemplatesService.onModuleInit (el servidor no arranca con plantillas inválidas)', () => {
  const svc = new SimulationTemplatesService(null as never, null as never);

  it('con el catálogo real no lanza nada', () => {
    expect(() => svc.onModuleInit()).not.toThrow();
  });

  it('con una plantilla que menciona una marca real, lanza y dice cuál y por qué', () => {
    const bad: SimTemplate = { ...TEMPLATES[0], id: 'mala', paragraphs: [...TEMPLATES[0].paragraphs.slice(0, 2), 'Tu cuenta de PayPal caduca.'] };
    (TEMPLATES as SimTemplate[]).push(bad);
    try {
      expect(() => svc.onModuleInit()).toThrow(/mala.*brand|\[brand\].*mala/s);
    } finally {
      (TEMPLATES as SimTemplate[]).pop();
    }
    expect(() => svc.onModuleInit()).not.toThrow();
  });
});
