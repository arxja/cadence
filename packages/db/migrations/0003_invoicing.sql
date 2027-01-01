CREATE TABLE IF NOT EXISTS invoices (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    customer_id uuid NOT NULL,
    subscription_id uuid,
    status varchar(32) NOT NULL DEFAULT 'draft',
    currency varchar(3) NOT NULL,
    amount_due bigint NOT NULL DEFAULT 0,
    amount_paid bigint NOT NULL DEFAULT 0,
    due_date timestamp with time zone,
    period_start timestamp with time zone,
    period_end timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT invoices_id_tenant_uq UNIQUE (id, tenant_id),
    FOREIGN KEY (tenant_id, customer_id) REFERENCES customers(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS invoices_tenant_idx ON invoices(tenant_id);
CREATE INDEX IF NOT EXISTS invoices_customer_idx ON invoices(customer_id);

CREATE TABLE IF NOT EXISTS invoice_line_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    invoice_id uuid NOT NULL,
    description text NOT NULL,
    unit_amount bigint NOT NULL,
    quantity bigint NOT NULL,
    amount bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS invoice_line_items_tenant_idx ON invoice_line_items(tenant_id);
CREATE INDEX IF NOT EXISTS invoice_line_items_invoice_idx ON invoice_line_items(invoice_id);

CREATE TABLE IF NOT EXISTS credit_notes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    invoice_id uuid NOT NULL,
    amount bigint NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS credit_notes_tenant_idx ON credit_notes(tenant_id);
CREATE INDEX IF NOT EXISTS credit_notes_invoice_idx ON credit_notes(invoice_id);

-- Enable RLS and force RLS
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
ALTER TABLE invoice_line_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_line_items FORCE ROW LEVEL SECURITY;
ALTER TABLE credit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_notes FORCE ROW LEVEL SECURITY;

-- RLS Policies
CREATE POLICY tenant_isolation_invoices ON invoices
    USING (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE POLICY tenant_isolation_invoice_line_items ON invoice_line_items
    USING (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE POLICY tenant_isolation_credit_notes ON credit_notes
    USING (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON invoices TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_line_items TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON credit_notes TO app_user;

-- Invoice immutability trigger
CREATE OR REPLACE FUNCTION check_invoice_immutability()
RETURNS TRIGGER AS $$
BEGIN
    IF OLD.status <> 'draft' THEN
        IF NEW.id <> OLD.id 
           OR NEW.tenant_id <> OLD.tenant_id 
           OR NEW.customer_id <> OLD.customer_id 
           OR NEW.currency <> OLD.currency 
           OR NEW.amount_due <> OLD.amount_due 
           OR NEW.due_date IS DISTINCT FROM OLD.due_date 
           OR NEW.period_start IS DISTINCT FROM OLD.period_start 
           OR NEW.period_end IS DISTINCT FROM OLD.period_end 
           OR NEW.subscription_id IS DISTINCT FROM OLD.subscription_id 
        THEN
            RAISE EXCEPTION 'Finalized invoice is immutable; fields (totals, currency, dates, customer, subscription) cannot be modified.';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS tr_invoice_immutability ON invoices;
CREATE TRIGGER tr_invoice_immutability
    BEFORE UPDATE ON invoices
    FOR EACH ROW
    EXECUTE FUNCTION check_invoice_immutability();

-- Line items immutability trigger
CREATE OR REPLACE FUNCTION check_invoice_line_items_immutability()
RETURNS TRIGGER AS $$
DECLARE
    parent_status text;
BEGIN
    SELECT status INTO parent_status FROM invoices WHERE id = COALESCE(NEW.invoice_id, OLD.invoice_id);
    IF parent_status IS NOT NULL AND parent_status <> 'draft' THEN
        RAISE EXCEPTION 'Cannot modify or insert line items of a finalized invoice.';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS tr_invoice_line_items_immutability ON invoice_line_items;
CREATE TRIGGER tr_invoice_line_items_immutability
    BEFORE INSERT OR UPDATE OR DELETE ON invoice_line_items
    FOR EACH ROW
    EXECUTE FUNCTION check_invoice_line_items_immutability();

-- Credit notes append-only trigger
CREATE OR REPLACE FUNCTION forbid_credit_notes_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Credit notes are append-only. UPDATE and DELETE are prohibited.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS tr_credit_notes_mutation ON credit_notes;
CREATE TRIGGER tr_credit_notes_mutation
    BEFORE UPDATE OR DELETE ON credit_notes
    FOR EACH ROW
    EXECUTE FUNCTION forbid_credit_notes_mutation();
