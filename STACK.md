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
cp .env.example .env
mise exec -- npm install
```

Node 24 queda fijado en `.mise.toml`. `mise trust` autoriza mise a leer la configuración del proyecto; `mise install` instala la versión indicada. Si la terminal ya tiene mise activado, se pueden ejecutar los comandos npm directamente.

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

## Ejecutar la aplicación

La primera etapa deja lista la infraestructura local. Los comandos `npm run dev:*` quedan disponibles a medida que se implemente cada servicio y su punto de entrada. El flujo completo será web + APIs + workers; todavía no se debe considerar la aplicación lista para uso hasta completar esas partes.

Para detener los contenedores sin borrar los datos locales:

```bash
docker compose stop
```
