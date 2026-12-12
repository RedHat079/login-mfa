# ---------- Etapa 1: compilar ----------
FROM node:25-alpine AS build
WORKDIR /app
# Primero solo lo necesario para instalar: Docker cachea esta capa
# y no reinstala dependencias si solo cambia el código.
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
# La caché de npm se conserva entre builds y se reintenta si la red falla.
RUN --mount=type=cache,target=/root/.npm \
    npm ci --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-timeout=600000
COPY . .
RUN npm run build

# ---------- Etapa 2: quitar dependencias de desarrollo (CLI, tests, TypeScript...) ----------
# Se hace en una etapa aparte: en Docker cada capa SUMA, así que podar dentro de la
# imagen final no la achica. Aquí se poda y a la final solo se copia el resultado.
FROM build AS prod-deps
RUN npm prune --omit=dev --ignore-scripts

# ---------- Etapa 3: imagen final (solo lo necesario para ejecutar) ----------
FROM node:25-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app/package.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# No correr como root dentro del contenedor.
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
