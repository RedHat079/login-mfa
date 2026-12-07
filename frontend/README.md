# frontend

Interfaz en Angular 22 (standalone, signals, sin zone.js), servida por nginx con CSP estricta.
Documentación, arquitectura y decisiones de seguridad: ver el [README principal](../README.md).

```bash
npm install
npm start                    # http://localhost:4200 (proxy /api → http://localhost:3000)
npx ng test --watch=false    # unitarios
```
