# Deploy en Railway

Proyecto `courageous-ambition`, entorno `production`. Todo se construye desde la **raíz del repo** (no uses "Root Directory"): cada servicio apunta a un Dockerfile de `docker/` mediante variables.

## Cómo buildea cada servicio

| Dockerfile | Se usa en |
|---|---|
| `docker/node.Dockerfile` | identity, catalog, commerce, notifications, blockchain-audit, outbox |
| `docker/web.Dockerfile` | web (build de Vite servido con nginx) |
| `docker/ai-analytics.Dockerfile` | ai-analytics (FastAPI + uvicorn) |

El Dockerfile de Node instala solo el workspace indicado en `WORKSPACE` y arranca con `npm run $START_SCRIPT --workspace=$WORKSPACE` (scripts `start`, sin `watch`). Las APIs escuchan en `PORT` (si definís `IDENTITY_PORT`, `CATALOG_PORT` o `COMMERCE_PORT`, tienen prioridad; en Railway no las definas).

## Servicios

Para cada servicio: Settings > Source > dejá **Root Directory vacío**, y cargá las variables de la tabla (incluidas `RAILWAY_DOCKERFILE_PATH`, `WORKSPACE`, `START_SCRIPT`). Healthcheck path en las APIs: `/health/live`. Los workers no tienen HTTP: sin healthcheck.

| Servicio | `RAILWAY_DOCKERFILE_PATH` | `WORKSPACE` | `START_SCRIPT` | Dominio público |
|---|---|---|---|---|
| identity (`@uchfyd/identity`) | `docker/node.Dockerfile` | `@uchfyd/identity` | `start` | si |
| catalog | `docker/node.Dockerfile` | `@uchfyd/catalog` | `start` | si |
| commerce | `docker/node.Dockerfile` | `@uchfyd/commerce` | `start` | si |
| outbox (servicio nuevo, mismo repo) | `docker/node.Dockerfile` | `@uchfyd/commerce` | `start:outbox` | no |
| notifications | `docker/node.Dockerfile` | `@uchfyd/notifications` | `start` | no |
| blockchain-audit | `docker/node.Dockerfile` | `@uchfyd/blockchain-audit` | `start` | no |
| ai-analytics (servicio nuevo) | `docker/ai-analytics.Dockerfile` | no aplica | no aplica | si |
| web | `docker/web.Dockerfile` | no aplica | no aplica | si |

Los servicios importados que hoy tengan "Root Directory" o un build/start command propio: borrá esas configuraciones. Los nombres de servicio de abajo (`Postgres`, `RabbitMQ`, `web`, etc.) deben coincidir con los de tu proyecto; ajustá las referencias si difieren.

## Variables por servicio

Convenciones: `${{Postgres.DATABASE_URL}}` es la URL **interna** (usala en los servicios). `JWT_PUBLIC_KEY` y `JWT_PRIVATE_KEY` son PEM; pegalos en una sola línea con `\n` literales (ver "Pasos manuales").

| Variable | identity | catalog | commerce | outbox | notifications | blockchain-audit | ai-analytics | web |
|---|---|---|---|---|---|---|---|---|
| `DATABASE_URL` = `${{Postgres.DATABASE_URL}}` | | x | x | x | x | x | x | |
| `MONGODB_URL` = `${{MongoDB.MONGO_URL}}` (ver nota) | x | | | | | | | |
| `RABBITMQ_URL` = `${{RabbitMQ.RABBITMQ_URL}}` (ver nota) | | | | x | x | x | x | |
| `WEB_ORIGIN` = `https://${{web.RAILWAY_PUBLIC_DOMAIN}}` | x | x | x | | | | x | |
| `JWT_PRIVATE_KEY` | x | | | | | | | |
| `JWT_PUBLIC_KEY` | x | x | x | | | | x | |
| `JWT_ISSUER` = `uch-fyd-identity` | x | x | x | | | | x | |
| `ACCESS_TOKEN_TTL_SECONDS` = `900` | x | | | | | | | |
| `OTEL_TRACES_ENABLED` = `false` | x | x | x | x | x | x | | |
| `RESEND_API_KEY` (correo por API HTTP; recomendado en plan Hobby) | | | | | x | | | |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` (solo plan Pro) | | | | | x | | | |
| `NOTIFICATION_FROM_EMAIL`, `NOTIFICATION_FROM_NAME` | | | | | x | | | |
| `BLOCKCHAIN_RPC_URL` (RPC de Sepolia) | | | | | | x | | |
| `BLOCKCHAIN_CONTRACT_ADDRESS` | | | | | | x | | |
| `BLOCKCHAIN_PRIVATE_KEY` | | | | | | x | | |
| `AI_DEMO_SYNTHETIC_DATA` = `true` o `false` | | | | | | | x | |
| `VITE_IDENTITY_API_URL` = `https://${{identity.RAILWAY_PUBLIC_DOMAIN}}` | | | | | | | | x |
| `VITE_CATALOG_API_URL` = `https://${{catalog.RAILWAY_PUBLIC_DOMAIN}}` | | | | | | | | x |
| `VITE_COMMERCE_API_URL` = `https://${{commerce.RAILWAY_PUBLIC_DOMAIN}}` | | | | | | | | x |
| `VITE_ANALYTICS_API_URL` = `https://${{ai-analytics.RAILWAY_PUBLIC_DOMAIN}}` | | | | | | | | x |

Notas:

- **Referencias**: usá el nombre exacto del servicio en Railway (si se llama `@uchfyd/identity`, la referencia es `${{@uchfyd/identity.RAILWAY_PUBLIC_DOMAIN}}`; renombrarlos a nombres cortos simplifica todo).
- **Dominios públicos, no privados**: la web corre en el navegador del usuario, así que `VITE_*` y `WEB_ORIGIN` usan `RAILWAY_PUBLIC_DOMAIN` (con `https://`). `RAILWAY_PRIVATE_DOMAIN` solo sirve entre servicios del proyecto; hoy ningún servicio llama a otro por HTTP, así que no hace falta. Postgres y RabbitMQ se acceden por sus URLs internas.
- **`VITE_*` se leen en build time**: si cambian, hay que redeployar la web.
- **MongoDB**: identity guarda usuarios y refresh tokens en MongoDB (requisito R-02) y ya no usa `DATABASE_URL`. Si la URL no trae base, usa `uchfyd_identity`. Los índices (email único, token único y TTL) se crean solos al arrancar. Si tu servicio de MongoDB no se llama `MongoDB`, ajustá la referencia.
- **RabbitMQ**: el código lee `RABBITMQ_URL` completa. Según la plantilla de RabbitMQ que uses en Railway, la variable puede llamarse distinto (`RABBITMQ_URL`, `RABBITMQ_PRIVATE_URL`, etc.); mirá las variables del servicio y ajustá la referencia. Formato esperado: `amqp://usuario:clave@host:5672`.
- **Tracing**: `OTEL_TRACES_ENABLED=false` lo apaga. Si no lo definís, intenta exportar a localhost, falla en silencio (un warning cada 30 s) y no afecta a la operación.
- **Correo**: con `RESEND_API_KEY` se envía por la API HTTP de Resend (funciona en Hobby). Sin dominio verificado en Resend, el remitente debe ser `onboarding@resend.dev` y solo entrega a tu propio correo de la cuenta. Si no, con `SMTP_HOST` definido se envía por SMTP; sin él se usa Mailpit (solo dev). Ojo: Railway bloquea SMTP saliente (puertos 25/465/587) en los planes Free, Trial y Hobby; funciona en Pro. En un plan menor, el correo de pedidos fallará (los reintentos del worker quedan en la cola de fallos).
- **Blockchain**: sin `BLOCKCHAIN_CONTRACT_ADDRESS` válida el worker queda esperando sin consumir eventos (no rompe).
- **Rate limit de identity** usa la IP del request; detrás del proxy de Railway todas las IP son la del proxy. No se tocó (queda como mejora).

## Orden de deploy

1. Crear **Postgres**, **MongoDB** y **RabbitMQ** en el proyecto.
2. Correr las migraciones (siguiente sección).
3. Generar secretos y claves (siguiente sección) y cargarlos.
4. Desplegar el contrato en Sepolia y cargar `BLOCKCHAIN_CONTRACT_ADDRESS` (o hacerlo después: el worker espera).
5. Desplegar **identity**, **catalog**, **commerce**, **ai-analytics** (generan sus dominios públicos).
6. Con los dominios ya generados, cargar los `VITE_*` y `WEB_ORIGIN`; desplegar **web**. Si `WEB_ORIGIN` se cargó después de las APIs, redeployá las APIs.
7. Desplegar los workers: **outbox**, **notifications**, **blockchain-audit**.
8. Crear el admin inicial (abajo) y probar login desde la web.

Como `WEB_ORIGIN` y los `VITE_*` se referencian mutuamente, el primer deploy de APIs y web es circular: generá primero los dominios (Settings > Networking > Generate Domain) y recién después hacé los deploys.

## Migraciones

Las migraciones son solo de PostgreSQL; identity (MongoDB) no usa migraciones. `scripts/migrate.sh` aplica `db/migrations/001..003` en orden y registra lo aplicado en `public.schema_migrations`, así que se puede volver a correr sin repetir. Usa `psql` si está instalado; si no, un contenedor `postgres:18-alpine` (docker o podman). Necesita la URL **pública** de Postgres (desde tu máquina no resuelve la interna): variable `DATABASE_PUBLIC_URL` del servicio Postgres.

```bash
DATABASE_URL='postgresql://...proxy.rlwy.net:PORT/railway' ./scripts/migrate.sh
```

En fish: `env DATABASE_URL='...' ./scripts/migrate.sh`. Es para una base nueva; si ya aplicaste las migraciones a mano en ese entorno, el script fallaría en la 001.

## Pasos manuales que quedan

1. **Claves JWT** (el sistema usa RS256 con par de claves, no un `JWT_SECRET`). Generá un par nuevo para producción, sin guardarlo en el repo:
   ```bash
   openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out /tmp/jwt-private.pem
   openssl rsa -in /tmp/jwt-private.pem -pubout -out /tmp/jwt-public.pem
   awk 'NF {printf "%s\\n", $0}' /tmp/jwt-private.pem   # valor de JWT_PRIVATE_KEY
   awk 'NF {printf "%s\\n", $0}' /tmp/jwt-public.pem    # valor de JWT_PUBLIC_KEY
   ```
   Cargá el valor privado solo en identity y el público en identity, catalog, commerce y ai-analytics. Borrá los `.pem` temporales al terminar.
2. **Cuenta y wallet de Sepolia**: creá una wallet exclusiva para esto, cargala con ETH de Sepolia (faucet) y guardá su clave en `BLOCKCHAIN_PRIVATE_KEY` (solo en blockchain-audit y como variable de tu shell para el deploy del contrato). Necesitás un RPC de Sepolia (Alchemy, Infura u otro) para `BLOCKCHAIN_RPC_URL`.
3. **Contrato en Sepolia**, desde tu máquina:
   ```bash
   mise exec -- npm run contract:compile
   BLOCKCHAIN_RPC_URL='https://...' BLOCKCHAIN_PRIVATE_KEY='0x...' mise exec -- npm run contract:deploy:local
   ```
   (el script se llama `:local` pero usa el RPC y la clave de las variables). Copiá la dirección que imprime a `BLOCKCHAIN_CONTRACT_ADDRESS`.
4. **SMTP**: elegí un proveedor (con plan de Railway que permita SMTP saliente) y cargá `SMTP_HOST`, `SMTP_PORT` (587 o 465), `SMTP_USER`, `SMTP_PASSWORD`, `NOTIFICATION_FROM_EMAIL` (debe ser un remitente verificado).
5. **Admin inicial** (con la URL pública de MongoDB, variable `MONGO_PUBLIC_URL` del servicio MongoDB):
   ```bash
   MONGODB_URL='...' BOOTSTRAP_ADMIN_NAME='Tu Nombre' BOOTSTRAP_ADMIN_EMAIL='vos@dominio.com' BOOTSTRAP_ADMIN_PASSWORD='clave-de-12+-caracteres' mise exec -- npm run bootstrap:admin
   ```
6. Dominios públicos en identity, catalog, commerce, ai-analytics y web.
7. Opcional: `AI_DEMO_SYNTHETIC_DATA=false` cuando haya 28 días de ventas reales.

## Notas del despliegue real

- **Start command vacío:** los servicios importados desde GitHub traían un `startCommand` (`npm run dev ...`) que pisa al Dockerfile. Hay que dejarlo en string vacío (con `null` por API no se limpia).
- **Redeploy:** `railway service redeploy` reutiliza la configuración anterior; para tomar cambios de build conviene un deploy nuevo (o un push a `main`, que redeploya solo).
- **Plan Hobby:** bloquea SMTP saliente, por eso el correo sale por la API HTTP de Resend (`RESEND_API_KEY`). Sin dominio verificado solo entrega al correo de la cuenta de Resend.
- **RabbitMQ:** los servicios usan la URL interna (`${{RabbitMQ.RABBITMQ_PRIVATE_URL}}`). El servicio "RabbitMQ Web UI" es opcional (solo para mirar colas); si se deja, quitarle el dominio público al terminar.
- **MongoDB:** servicio de la plantilla oficial; identity usa `MONGODB_URL=${{MongoDB.MONGO_URL}}` (URL interna).
- **Blockchain:** contrato `EventAnchor` desplegado en Sepolia (chainId 11155111) con `npm run contract:deploy:local` pasando `BLOCKCHAIN_RPC_URL` y `BLOCKCHAIN_PRIVATE_KEY`. La dirección va en `BLOCKCHAIN_CONTRACT_ADDRESS` de blockchain-audit.
- **Acceso a las bases desde afuera:** se hace con un proxy TCP temporal (`railway tcp-proxy create --port <puerto> -s <servicio>`) y se borra al terminar (`railway tcp-proxy delete <id> -s <servicio> --yes`).
