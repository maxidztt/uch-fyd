# Imagen común para los servicios Node (identity, catalog, commerce, notifications,
# blockchain-audit y el publicador outbox). Contexto de build: raíz del repo.
#
# Variables del servicio en Railway:
#   WORKSPACE     = workspace npm a instalar y ejecutar (ej. @uchfyd/identity)
#   START_SCRIPT  = script npm a ejecutar (por defecto "start"; el outbox usa "start:outbox")
FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

# Primero solo los manifiestos, para aprovechar la caché de capas de Docker.
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY services/identity/package.json services/identity/package.json
COPY services/catalog/package.json services/catalog/package.json
COPY services/commerce/package.json services/commerce/package.json
COPY services/notifications/package.json services/notifications/package.json
COPY services/blockchain-audit/package.json services/blockchain-audit/package.json

# Se instala solo el workspace pedido (más la raíz, que trae tsx). Se mantienen
# las devDependencies porque los servicios corren con tsx, sin paso de compilación.
ARG WORKSPACE
RUN test -n "$WORKSPACE" || (echo "Definí la variable WORKSPACE (ej. @uchfyd/identity)" && exit 1)
RUN NODE_ENV=development npm ci --workspace="$WORKSPACE" --include-workspace-root

COPY packages ./packages
COPY services ./services

ENV WORKSPACE=$WORKSPACE
ENV START_SCRIPT=start
CMD ["sh", "-c", "exec npm run \"$START_SCRIPT\" --workspace=\"$WORKSPACE\""]
