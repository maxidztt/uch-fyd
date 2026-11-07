# Web (Vite): build estático servido con nginx. Contexto de build: raíz del repo.
# Las URLs de las APIs se fijan en build time: definilas como variables VITE_* del servicio.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY services/identity/package.json services/identity/package.json
COPY services/catalog/package.json services/catalog/package.json
COPY services/commerce/package.json services/commerce/package.json
COPY services/notifications/package.json services/notifications/package.json
COPY services/blockchain-audit/package.json services/blockchain-audit/package.json
RUN npm ci --workspace=@uchfyd/web --include-workspace-root
COPY tsconfig.json ./
COPY apps/web ./apps/web

ARG VITE_IDENTITY_API_URL
ARG VITE_CATALOG_API_URL
ARG VITE_COMMERCE_API_URL
ARG VITE_ANALYTICS_API_URL
RUN npm run build --workspace=@uchfyd/web

FROM nginx:1.27-alpine
# nginx reemplaza ${PORT} en la plantilla al arrancar (Railway define PORT).
COPY docker/web.nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
