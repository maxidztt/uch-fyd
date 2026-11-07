BEGIN;

CREATE TABLE IF NOT EXISTS analytics.order_demand (
    order_id uuid NOT NULL REFERENCES commerce.orders (id) ON DELETE RESTRICT,
    product_id uuid NOT NULL REFERENCES catalog.products (id) ON DELETE RESTRICT,
    demand_date date NOT NULL,
    units integer NOT NULL CHECK (units > 0),
    cancelled boolean NOT NULL DEFAULT false,
    PRIMARY KEY (order_id, product_id)
);

CREATE INDEX IF NOT EXISTS analytics_order_demand_product_date_idx
    ON analytics.order_demand (product_id, demand_date);

COMMIT;
