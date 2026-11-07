#!/usr/bin/env bash
# Aplica db/migrations/*.sql, en orden, contra la base indicada en DATABASE_URL.
# Lleva el registro en public.schema_migrations para no repetir migraciones ya aplicadas.
# Usa psql local si existe; si no, un contenedor postgres:18-alpine (docker o podman).
#
# Uso (con la URL PÚBLICA de Railway, no la interna):
#   DATABASE_URL='postgresql://...' ./scripts/migrate.sh
set -euo pipefail

: "${DATABASE_URL:?Definí DATABASE_URL (la URL pública de Postgres en Railway)}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if command -v psql >/dev/null 2>&1; then
  run_psql() { psql "$DATABASE_URL" -v ON_ERROR_STOP=1 "$@"; }
else
  engine="$(command -v docker || command -v podman || true)"
  [ -n "$engine" ] || { echo "Hace falta psql, docker o podman." >&2; exit 1; }
  # DATABASE_URL se pasa por entorno para que no quede en la lista de procesos.
  run_psql() {
    "$engine" run --rm -i -e DATABASE_URL \
      postgres:18-alpine sh -c 'psql "$DATABASE_URL" -v ON_ERROR_STOP=1 "$@"' sh "$@"
  }
fi
export DATABASE_URL

run_psql -q -c "CREATE TABLE IF NOT EXISTS public.schema_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"

for file in "$root"/db/migrations/*.sql; do
  name="$(basename "$file")"
  applied="$(run_psql -tA -c "SELECT 1 FROM public.schema_migrations WHERE filename = '$name'")"
  if [ -n "$applied" ]; then
    echo "Ya aplicada: $name"
    continue
  fi
  echo "Aplicando: $name"
  # Cada migración ya trae su propio BEGIN/COMMIT; el registro se anota después.
  run_psql -q -f - < "$file"
  run_psql -q -c "INSERT INTO public.schema_migrations (filename) VALUES ('$name')"
done
echo "Migraciones al día."
