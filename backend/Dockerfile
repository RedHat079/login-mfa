# ---------- Etapa 1: compilar ----------
FROM node:24-alpine AS build
WORKDIR /app
# Primero solo lo necesario para instalar: Docker cachea esta capa
# y no reinstala dependencias si solo cambia el código.
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci
COPY . .
RUN npm run build

# ---------- Etapa 2: imagen final (solo lo necesario para ejecutar) ----------
FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
# Quita las dependencias de desarrollo (CLI, tests, TypeScript...).
RUN npm prune --omit=dev --ignore-scripts
COPY --from=build /app/dist ./dist
# No correr como root dentro del contenedor.
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
