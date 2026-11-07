# Iniciar el sistema en local

Usá una de estas dos formas para trabajar. La preparación inicial y las migraciones deben estar hechas previamente.

Después de actualizar las dependencias de blockchain y fijar Zod en una versión corregida, sincronizá dependencias y lockfile con `mise exec -- npm install` en la raíz del proyecto.

La primera vez, prepará el entorno de IA. Con PostgreSQL levantado y los servicios de aplicación detenidos, aplicá la migración nueva:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r services/ai-analytics/requirements.txt
docker compose up -d --wait
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < db/migrations/003_analytics_order_demand.sql
```

El launcher local activa datos sintéticos de demo por defecto si la variable no está definida. Podés controlarlo en `.env` con `AI_DEMO_SYNTHETIC_DATA=true` o desactivarlo con `false`. `.env.example` es solo una plantilla: copiá ese archivo a `.env` si querés aplicar también el resto de la configuración. Las sugerencias sintéticas se etiquetan como tales hasta contar con 28 días reales de ventas.

## Opción recomendada: dos terminales

En la primera terminal, iniciá la infraestructura y todos los servicios backend:

```bash
mise exec -- npm run dev:backend
```

Este comando levanta PostgreSQL, MongoDB (usuarios de Identidad), RabbitMQ, Mailpit, Jaeger, la red Hardhat, compila y despliega el contrato, e inicia Identidad, Catálogo, Comercio, Analítica e IA, Notificaciones, Auditoría blockchain y el publicador outbox. Espera a que los servicios estén listos.

Antes de iniciar, revisa que los puertos de las aplicaciones estén libres. Si alguno está ocupado por un proceso anterior, informa el nombre del servicio y el puerto y se detiene antes de dejar el stack a medias. Detené la terminal anterior con `Ctrl+C` antes de iniciar otra instancia; no arranques los servicios individuales en paralelo.

En una segunda terminal, iniciá la interfaz web:

```bash
mise exec -- npm run dev:web
```

Abrí <http://localhost:5173>.

## Opción de una terminal

Para iniciar backend, infraestructura y web juntos, usá este comando en lugar de los dos anteriores:

```bash
mise exec -- npm run dev:local
```

## Detener el sistema

Presioná `Ctrl+C` en la terminal que inicia las aplicaciones. Los contenedores y los datos de desarrollo quedan activos. Para detener también los contenedores, ejecutá:

```bash
docker compose stop
```

No ejecutes `dev:local` junto con `dev:backend` o `dev:web`: iniciarías servicios duplicados que compiten por los mismos puertos.
