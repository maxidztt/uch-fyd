BEGIN;

CREATE TABLE commerce.inventory_adjustments (
    id uuid PRIMARY KEY,
    product_id uuid NOT NULL REFERENCES catalog.products (id) ON DELETE RESTRICT,
    actor_user_id uuid NOT NULL REFERENCES identity.users (id) ON DELETE RESTRICT,
    previous_units integer NOT NULL CHECK (previous_units >= 0),
    new_units integer NOT NULL CHECK (new_units >= 0),
    reason text NOT NULL,
    trace_id char(32),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX inventory_adjustments_product_created_idx
    ON commerce.inventory_adjustments (product_id, created_at DESC);

COMMIT;
