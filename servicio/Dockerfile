# Carta (API, MCP y PWA). Corre como el usuario node (uid 1000), dueño de /data y /cache.

FROM node:22-trixie-slim AS build
# better-sqlite3 trae sus binarios, pero npm pasa por node-gyp, que necesita Python (y compila si no hay binario).
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
COPY web ./web
RUN npm run build && npm prune --omit=dev

FROM node:22-trixie-slim
ENV NODE_ENV=production \
    MAIL_DATA_DIR=/data \
    MAIL_CACHE_DIR=/cache \
    MAIL_HTTP_HOST=0.0.0.0 \
    MAIL_HTTP_PORT=8080 \
    MAIL_TRACKING_HOST=0.0.0.0 \
    MAIL_TRACKING_PORT=8081
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/web/dist ./web/dist
COPY package.json ./
# Un volumen de Docker nuevo hereda el dueño de la carpeta: sin esto sería de root y el servicio no podría escribir.
RUN mkdir -p /data /cache && chown node:node /data /cache
USER node
EXPOSE 8080 8081
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/cli.js", "serve"]
