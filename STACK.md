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

## Inicializar Identidad (primera parte funcional)

Aplicá el esquema inicial una sola vez:

```bash
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < db/migrations/001_initial_schema.sql
```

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

La API de Identidad cubre registro pendiente de activación, login, renovación/cierre de sesión y activación por administrador. Los comandos de Catálogo, Pedidos, Notificaciones, IA y Blockchain se agregarán en sus respectivas partes; todavía no están listos para uso.

Para detener los contenedores sin borrar los datos locales:

```bash
docker compose stop
```
