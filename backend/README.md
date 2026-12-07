# backend

API de autenticación en NestJS 12 (ESM) + Prisma 7 + PostgreSQL.
Documentación, arquitectura y decisiones de seguridad: ver el [README principal](../README.md).

```bash
npm install
npx prisma migrate dev   # requiere la base de datos: docker compose up -d db
npm run start:dev        # http://localhost:3000/api
npm test                 # unitarios
npm run test:e2e         # e2e contra PostgreSQL
```
