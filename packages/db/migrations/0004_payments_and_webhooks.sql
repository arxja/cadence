ALTER TABLE idempotency_keys
    ADD COLUMN IF NOT EXISTS request_hash varchar(64) NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS status_code integer,
    ADD COLUMN IF NOT EXISTS expires_at timestamp with time zone NOT NULL DEFAULT (now() + interval '24 hours');

CREATE INDEX IF NOT EXISTS idempotency_keys_expires_idx ON idempotency_keys(expires_at);

ALTER TABLE webhook_inbox
    ADD COLUMN IF NOT EXISTS event_type varchar(128),
    ADD COLUMN IF NOT EXISTS payload jsonb,
    ADD COLUMN IF NOT EXISTS occurred_at timestamp with time zone,
    ADD COLUMN IF NOT EXISTS processed_at timestamp with time zone,
    ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS next_retry_at timestamp with time zone,
    ADD COLUMN IF NOT EXISTS last_error text;

CREATE TABLE IF NOT EXISTS payments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    invoice_id uuid NOT NULL,
    idempotency_key varchar(255) NOT NULL,
    provider_charge_id varchar(255),
    amount bigint NOT NULL CHECK (amount > 0),
    currency varchar(3) NOT NULL,
    status varchar(32) NOT NULL CHECK (status IN ('pending', 'unknown', 'succeeded', 'failed', 'refunded')),
    provider_payload jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT payments_id_tenant_uq UNIQUE (id, tenant_id),
    CONSTRAINT payments_tenant_idem_uq UNIQUE (tenant_id, idempotency_key),
    CONSTRAINT payments_tenant_provider_charge_uq UNIQUE (tenant_id, provider_charge_id),
    FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices(tenant_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS payments_active_invoice_uq ON payments (tenant_id, invoice_id) WHERE status IN ('pending', 'unknown', 'succeeded');
CREATE INDEX IF NOT EXISTS payments_tenant_idx ON payments(tenant_id);

CREATE TABLE IF NOT EXISTS payment_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    payment_id uuid,
    invoice_id uuid NOT NULL,
    event_id varchar(255) NOT NULL,
    event_type varchar(64) NOT NULL CHECK (event_type IN ('charge.pending', 'charge.succeeded', 'charge.failed', 'refund.succeeded')),
    provider_charge_id varchar(255),
    amount bigint NOT NULL CHECK (amount >= 0),
    currency varchar(3) NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT payment_events_event_id_uq UNIQUE (event_id),
    FOREIGN KEY (tenant_id, payment_id) REFERENCES payments(tenant_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS payment_events_tenant_idx ON payment_events(tenant_id);
CREATE INDEX IF NOT EXISTS payment_events_payment_idx ON payment_events(payment_id);

CREATE TABLE IF NOT EXISTS payment_refunds (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    payment_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    provider_refund_id varchar(255),
    source_event_id varchar(255) NOT NULL,
    amount bigint NOT NULL CHECK (amount > 0),
    currency varchar(3) NOT NULL,
    ledger_transaction_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT payment_refunds_tenant_event_uq UNIQUE (tenant_id, source_event_id),
    FOREIGN KEY (tenant_id, payment_id) REFERENCES payments(tenant_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS payment_refunds_tenant_idx ON payment_refunds(tenant_id);

CREATE TABLE IF NOT EXISTS reconciliation_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    status varchar(32) NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
    events_scanned integer NOT NULL DEFAULT 0,
    payments_reconciled integer NOT NULL DEFAULT 0,
    summary jsonb,
    started_at timestamp with time zone NOT NULL,
    completed_at timestamp with time zone
);

CREATE INDEX IF NOT EXISTS reconciliation_runs_tenant_idx ON reconciliation_runs(tenant_id);

-- Enable RLS and force RLS
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_events FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_refunds FORCE ROW LEVEL SECURITY;
ALTER TABLE reconciliation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE reconciliation_runs FORCE ROW LEVEL SECURITY;

-- RLS Policies
CREATE POLICY tenant_isolation_payments ON payments
    USING (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
    With CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE POLICY tenant_isolation_payment_events ON payment_events
    USING (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
    With CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE POLICY tenant_isolation_payment_refunds ON payment_refunds
    USING (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
    With CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE POLICY tenant_isolation_reconciliation_runs ON reconciliation_runs
    USING (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
    With CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON payments TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON payment_events TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON payment_refunds TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON reconciliation_runs TO app_user;
