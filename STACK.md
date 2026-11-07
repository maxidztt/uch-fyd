# Stack tecnológico e inicio local

## Stack

| Parte | Tecnología |
|---|---|
| Web | React 19, Vite 7, TypeScript |
| APIs de Identidad, Catálogo y Comercio | Node.js 24 LTS, Fastify 5, TypeScript |
| Analítica con IA | Python, FastAPI, scikit-learn |
| Datos | PostgreSQL 18, con esquemas por servicio |
| Mensajería | RabbitMQ 4 |
| Correo local | Mailpit 1.32 |
| Trazabilidad | OpenTelemetry y Jaeger 2.22 |
| Auditoría blockchain | Solidity, Hardhat local; Sepolia para la demo final |
| Entorno local | mise, npm workspaces y Docker Compose |

El detalle de responsabilidades y decisiones está en [`docs/decisiones-mvp.md`](docs/decisiones-mvp.md).

## Preparar el entorno por primera vez

Desde la raíz del proyecto:

```bash
mise trust
mise install
cp -n .env.example .env
mise exec -- npm install
```

Prepará el entorno Python de Analítica e IA una vez:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r services/ai-analytics/requirements.txt
```

Node 24 queda fijado en `.mise.toml`. `mise trust` autoriza mise a leer la configuración del proyecto; `mise install` instala la versión indicada. Si la terminal ya tiene mise activado, se pueden ejecutar los comandos npm directamente.

El proyecto permite scripts de instalación solo para las versiones de `argon2` y `esbuild` que necesita la app. Si ya habías instalado antes de agregar esta aprobación, corré una vez `mise exec -- npm rebuild argon2 esbuild`. No uses `npm audit fix --force` sin revisar primero el detalle: puede instalar versiones principales fuera de los rangos declarados.

## Levantar dependencias locales

```bash
docker compose up -d --wait
docker compose ps
```

Servicios locales:

| Servicio | Dirección |
|---|---|
| PostgreSQL | `localhost:5432` |
| RabbitMQ Management | <http://localhost:15672> |
| Mailpit UI | <http://localhost:8025> |
| Jaeger UI | <http://localhost:16686> |
| Jaeger OTLP/gRPC | `localhost:4317` |
| Jaeger OTLP/HTTP | `localhost:4318` |

Las credenciales de `.env.example` son únicamente para desarrollo local. No usar esos valores en la nube.

## Inicio diario simplificado

Después de la configuración inicial y las migraciones, podés levantar el backend completo y su infraestructura en un solo comando:

Después de fijar Hardhat 2.29.1 para resolver el audit, sincronizá dependencias y lockfile una vez:

```bash
mise exec -- npm install
```

No hace falta repetir este paso en los siguientes inicios.

```bash
mise exec -- npm run dev:backend
```

El comando también inicia la red Hardhat, compila y despliega el contrato de auditoría y levanta su consumidor.

En otra terminal, levantá la web:

```bash
mise exec -- npm run dev:web
```

Si preferís levantar todo junto en una sola terminal:

```bash
mise exec -- npm run dev:local
```

Estos comandos esperan a que las dependencias y los servicios estén listos. `Ctrl+C` detiene las aplicaciones; los contenedores quedan activos y se pueden apagar con `docker compose stop`.

## Inicializar Identidad (primera parte funcional)

Aplicá el esquema inicial una sola vez:

```bash
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < db/migrations/001_initial_schema.sql
```

Aplicá también las migraciones `002_inventory_adjustments.sql` y `003_analytics_order_demand.sql`, en ese orden. La tercera registra la demanda de pedidos confirmados y descarta los pedidos cancelados del pronóstico.

Generá claves JWT solo para desarrollo, creá el primer administrador y arrancá Identidad:

```bash
./docs/scripts/generate-dev-jwt-keys.sh
./docs/scripts/bootstrap-admin.sh
mise exec -- npm run dev:identity
```

En otra terminal, verificá que la API responde:

```bash
curl http://localhost:3001/health/ready
```

Rutas de Identidad: `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `GET /api/v1/admin/users` y `POST /api/v1/admin/users/:userId/activate`.

Ruta de Comercio (admin, solo lectura): `GET /api/v1/admin/orders?limit=` (1..200, por defecto 100) devuelve los pedidos con artículos y, por evento, el estado del correo y del anclaje blockchain.

La API de Identidad cubre registro pendiente de activación, login, renovación/cierre de sesión y activación por administrador.

Con Identidad corriendo, abrí otra terminal e iniciá la web:

```bash
mise exec -- npm run dev:web
```

Abrí <http://localhost:5173>. La interfaz permite registrarse e ingresar; el administrador activa cuentas, crea artículos, ajusta existencias y consulta pedidos. El cliente consulta el catálogo, arma pedidos con varios artículos y puede cancelarlos mientras estén confirmados.

## Catálogo e inventario

Con los servicios detenidos, aplicá la segunda migración una sola vez (la primera ya fue aplicada al configurar Identidad):

```bash
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < db/migrations/002_inventory_adjustments.sql
```

Si agregaste estas dependencias después del primer `npm install`, actualizalas:

```bash
mise exec -- npm install
```

Dejá Identidad activa en su terminal. En otras terminales, arrancá Catálogo y Comercio:

```bash
mise exec -- npm run dev:catalog
```

```bash
mise exec -- npm run dev:commerce
```

Si la web ya estaba activa, Vite toma los cambios automáticamente. Si no, arrancala con `mise exec -- npm run dev:web`. Verificá las APIs con `curl http://localhost:3002/health/ready` y `curl http://localhost:3003/health/ready`; ambas deben responder `"status":"ready"`. Después, recargá <http://localhost:5173>.

En el panel de administración, creá un artículo y definí su stock inicial; la interfaz guarda primero el artículo en Catálogo y luego registra el ajuste de inventario en Comercio. En una sesión de cliente vas a poder ver el catálogo publicado y las existencias.

## Pedidos

No requiere una migración adicional: las tablas de pedidos, detalle y outbox ya están en la migración 001. Con Identidad, Catálogo, Comercio y la web activos, agregá productos al pedido desde una sesión de cliente y confirmalo. Comercio valida y bloquea el inventario, congela precio y descripción, descuenta existencias y guarda el pedido junto con el evento outbox en una transacción. La clave `Idempotency-Key` evita duplicar un pedido si se reintenta la misma confirmación.

El cliente puede cancelar sus pedidos confirmados; el administrador puede consultar y cancelar todos. La cancelación repone el stock y agrega el evento `orders.cancelled` al outbox.

## RabbitMQ y notificaciones

No requiere otra migración. En una terminal, iniciá primero el consumidor para que declare el exchange y las colas durables; después, en otra, iniciá el publicador:

```bash
mise exec -- npm run dev:notifications
```

```bash
mise exec -- npm run dev:outbox
```

El publicador reclama eventos pendientes de PostgreSQL, los publica persistentemente a `orders.events` y marca cada uno publicado solo tras la confirmación de RabbitMQ. Si falla, conserva el evento y programa reintentos. Notificaciones consume confirmaciones/cancelaciones, evita reenviar eventos ya marcados como enviados y manda un correo a Mailpit. Tras cinco fallos, el evento queda en `notifications.failed`.

Creá un pedido nuevo o cancelá uno confirmado para ver el correo en <http://localhost:8025>. Los eventos que quedaron pendientes desde pedidos anteriores también se procesan al iniciar el publicador. La cola de notificaciones debe declararse antes de drenar la outbox.

## Trazabilidad en Jaeger

No requiere una migración. Cada sesión de navegador conserva un `client_session_id`; cada solicitud inicia un `trace_id` nuevo y lo envía a la API. Identidad, Catálogo y Comercio registran spans HTTP en formato OTLP; los spans del publicador y de Notificaciones continúan el mismo trace mediante `traceparent` en RabbitMQ. Los errores de la web incluyen el identificador de seguimiento.

Con Jaeger levantado, abrí <http://localhost:16686>, elegí el servicio (por ejemplo, `commerce`) y buscá trazas recientes. Al confirmar o cancelar un pedido, la pantalla también muestra su `trace_id`; podés pegarlo en la búsqueda de Jaeger para encontrar el recorrido que llega a Notificaciones. El endpoint OTLP local predeterminado es `http://localhost:4318/v1/traces`; se configura con `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`. Para desactivar el envío local, usá `OTEL_TRACES_ENABLED=false`.

Para detener los contenedores sin borrar los datos locales:

```bash
docker compose stop
```
