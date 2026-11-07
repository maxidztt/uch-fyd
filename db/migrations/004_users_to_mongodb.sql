-- Los usuarios y los refresh tokens pasan a vivir en MongoDB (servicio identity).
-- Al ser otra base, PostgreSQL ya no puede tener claves foráneas hacia identity.users:
-- las columnas de usuario (uuid) se conservan, pero la integridad la garantiza la aplicación.
-- Los pedidos guardan snapshot de nombre y correo, así que no se pierde información.
-- Idempotente: se puede ejecutar sobre una base que ya la tenía aplicada.
BEGIN;

-- Quita toda FK que apunte a identity.users (orders.user_id, orders.cancelled_by,
-- inventory_adjustments.actor_user_id y cualquier otra), sin depender del nombre.
DO $$
DECLARE
    fk record;
BEGIN
    IF to_regclass('identity.users') IS NOT NULL THEN
        FOR fk IN
            SELECT c.conrelid::regclass AS table_name, c.conname
            FROM pg_constraint c
            WHERE c.contype = 'f'
              AND c.confrelid = 'identity.users'::regclass
        LOOP
            EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.table_name, fk.conname);
        END LOOP;
    END IF;
END $$;

-- Las tablas de identity ya no existen en PostgreSQL.
DROP TABLE IF EXISTS identity.refresh_tokens;
DROP TABLE IF EXISTS identity.users;
DROP SCHEMA IF EXISTS identity;

COMMIT;
