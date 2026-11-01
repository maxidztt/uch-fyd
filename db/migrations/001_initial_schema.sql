BEGIN;

CREATE SCHEMA identity;
CREATE SCHEMA catalog;
CREATE SCHEMA commerce;
CREATE SCHEMA notifications;
CREATE SCHEMA analytics;
CREATE SCHEMA audit;

CREATE TABLE identity.users (
    id uuid PRIMARY KEY,
    display_name text NOT NULL,
    email text NOT NULL,
    password_hash text NOT NULL,
    role text NOT NULL DEFAULT 'CUSTOMER'
        CHECK (role IN ('CUSTOMER', 'ADMIN')),
    status text NOT NULL DEFAULT 'PENDING_ACTIVATION'
        CHECK (status IN ('PENDING_ACTIVATION', 'ACTIVE', 'DISABLED')),
    created_at timestamptz NOT NULL DEFAULT now(),
    activated_at timestamptz
);

CREATE UNIQUE INDEX users_email_lower_idx ON identity.users (lower(email));

CREATE TABLE identity.refresh_tokens (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES identity.users (id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX refresh_tokens_user_id_idx ON identity.refresh_tokens (user_id);

CREATE TABLE catalog.products (
    id uuid PRIMARY KEY,
    code text NOT NULL UNIQUE,
    name text NOT NULL,
    description text NOT NULL DEFAULT '',
    unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE commerce.inventory (
    product_id uuid PRIMARY KEY REFERENCES catalog.products (id) ON DELETE RESTRICT,
    available_units integer NOT NULL DEFAULT 0 CHECK (available_units >= 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE commerce.orders (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES identity.users (id) ON DELETE RESTRICT,
    customer_name_snapshot text NOT NULL,
    customer_email_snapshot text NOT NULL,
    status text NOT NULL CHECK (status IN ('CONFIRMED', 'CANCELLED')),
    total_amount numeric(12, 2) NOT NULL CHECK (total_amount >= 0),
    currency char(3) NOT NULL DEFAULT 'ARS',
    idempotency_key text NOT NULL,
    client_session_id uuid,
    trace_id char(32),
    created_at timestamptz NOT NULL DEFAULT now(),
    cancelled_at timestamptz,
    cancelled_by uuid REFERENCES identity.users (id) ON DELETE RESTRICT,
    UNIQUE (user_id, idempotency_key)
);

CREATE INDEX orders_user_created_idx ON commerce.orders (user_id, created_at DESC);
CREATE INDEX orders_status_created_idx ON commerce.orders (status, created_at DESC);

CREATE TABLE commerce.order_items (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES commerce.orders (id) ON DELETE RESTRICT,
    product_id uuid NOT NULL REFERENCES catalog.products (id) ON DELETE RESTRICT,
    product_code_snapshot text NOT NULL,
    product_name_snapshot text NOT NULL,
    quantity integer NOT NULL CHECK (quantity > 0),
    unit_price_snapshot numeric(12, 2) NOT NULL CHECK (unit_price_snapshot >= 0),
    line_total numeric(12, 2) NOT NULL CHECK (line_total >= 0),
    UNIQUE (order_id, product_id)
);

CREATE INDEX order_items_product_idx ON commerce.order_items (product_id);

CREATE TABLE commerce.outbox_events (
    id uuid PRIMARY KEY,
    aggregate_id uuid NOT NULL,
    event_type text NOT NULL,
    routing_key text NOT NULL,
    payload jsonb NOT NULL,
    trace_id char(32),
    client_session_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX outbox_pending_idx
    ON commerce.outbox_events (next_attempt_at, created_at)
    WHERE published_at IS NULL;

CREATE TABLE notifications.deliveries (
    event_id uuid PRIMARY KEY,
    recipient_email text NOT NULL,
    status text NOT NULL CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    provider_message_id text,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz
);

CREATE TABLE analytics.processed_events (
    event_id uuid PRIMARY KEY,
    processed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE analytics.daily_demand (
    product_id uuid NOT NULL REFERENCES catalog.products (id) ON DELETE RESTRICT,
    demand_date date NOT NULL,
    net_units integer NOT NULL CHECK (net_units >= 0),
    PRIMARY KEY (product_id, demand_date)
);

CREATE TABLE analytics.demand_forecasts (
    product_id uuid NOT NULL REFERENCES catalog.products (id) ON DELETE RESTRICT,
    forecast_date date NOT NULL,
    expected_units numeric(10, 2) NOT NULL CHECK (expected_units >= 0),
    model_version text NOT NULL,
    generated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (product_id, forecast_date, model_version)
);

CREATE TABLE audit.processed_events (
    event_id uuid PRIMARY KEY,
    processed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit.blockchain_anchors (
    event_id uuid PRIMARY KEY,
    event_type text NOT NULL,
    event_hash char(64) NOT NULL,
    chain_id bigint NOT NULL,
    transaction_hash text,
    status text NOT NULL CHECK (status IN ('PENDING', 'ANCHORED', 'FAILED')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    anchored_at timestamptz
);

COMMIT;
