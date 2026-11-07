#!/usr/bin/env bash
# Carga artículos de demo en el catálogo (catalog.products + commerce.inventory).
# NO es una migración: son datos de ejemplo. Es idempotente: por código no duplica
# artículos ni pisa el stock que ya se haya modificado.
# Usa psql local si existe; si no, un contenedor postgres:18-alpine (docker o podman).
#
# Uso:
#   DATABASE_URL='postgresql://...' ./scripts/seed-catalog.sh
set -euo pipefail

: "${DATABASE_URL:?Definí DATABASE_URL}"

if command -v psql >/dev/null 2>&1; then
  run_psql() { psql "$DATABASE_URL" -v ON_ERROR_STOP=1 "$@"; }
else
  engine="$(command -v docker || command -v podman || true)"
  [ -n "$engine" ] || { echo "Hace falta psql, docker o podman." >&2; exit 1; }
  run_psql() {
    "$engine" run --rm -i -e DATABASE_URL \
      postgres:18-alpine sh -c 'psql "$DATABASE_URL" -v ON_ERROR_STOP=1 "$@"' sh "$@"
  }
fi
export DATABASE_URL

# gen_random_uuid() es nativo desde PostgreSQL 13.
# No se registra ajuste de stock: commerce.inventory_adjustments exige un usuario
# (actor_user_id NOT NULL) y los usuarios viven en MongoDB; el stock inicial es parte del seed.
run_psql -q -f - <<'SQL'
BEGIN;

CREATE TEMP TABLE seed_products (code text, name text, description text, unit_price numeric(12, 2), units integer) ON COMMIT DROP;

INSERT INTO seed_products (code, name, description, unit_price, units) VALUES
  ('YRB-001', 'Yerba mate 1 kg',            'Yerba mate con palo, paquete de 1 kg.',             4850.00, 120),
  ('AZU-001', 'Azúcar 1 kg',                'Azúcar blanca refinada, paquete de 1 kg.',          1290.00, 200),
  ('ARR-001', 'Arroz largo fino 1 kg',      'Arroz largo fino tipo 00000.',                      1750.00,  85),
  ('FID-001', 'Fideos tirabuzón 500 g',     'Fideos secos de trigo candeal.',                    1180.00, 150),
  ('ACE-001', 'Aceite de girasol 900 ml',   'Aceite de girasol botella 900 ml.',                 3290.00,  60),
  ('CAF-001', 'Café molido 250 g',          'Café tostado y molido, paquete de 250 g.',          5400.00,  40),
  ('GAL-001', 'Galletitas de agua x3',      'Pack de tres paquetes de galletitas de agua.',      2100.00,  75),
  ('LEC-001', 'Leche entera 1 L',           'Leche entera larga vida, sachet de 1 litro.',       1450.00,   4),
  ('DUL-001', 'Dulce de leche 400 g',       'Dulce de leche clásico, pote de 400 g.',            3150.00,  25),
  ('MER-001', 'Mermelada de durazno 454 g', 'Mermelada de durazno, frasco de 454 g.',            2780.00,   0);

-- Alta de artículos: si el código ya existe no se toca (no pisa cambios hechos después).
INSERT INTO catalog.products (id, code, name, description, unit_price)
SELECT gen_random_uuid(), code, name, description, unit_price FROM seed_products
ON CONFLICT (code) DO NOTHING;

-- Stock inicial solo para artículos que todavía no tienen fila de inventario.
INSERT INTO commerce.inventory (product_id, available_units)
SELECT p.id, s.units
FROM seed_products s
JOIN catalog.products p ON p.code = s.code
ON CONFLICT (product_id) DO NOTHING;

COMMIT;
SQL
echo "Catálogo de demo cargado."
