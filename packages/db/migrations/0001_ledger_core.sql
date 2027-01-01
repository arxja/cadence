CREATE TABLE IF NOT EXISTS ledger_accounts (
    id uuid DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    code varchar(64) NOT NULL,
    name varchar(255) NOT NULL,
    type varchar(32) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT ledger_accounts_id_tenant_uq UNIQUE (id, tenant_id)
);

CREATE INDEX IF NOT EXISTS ledger_accounts_tenant_code_idx ON ledger_accounts (tenant_id, code);

CREATE TABLE IF NOT EXISTS ledger_transactions (
    id uuid DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    memo text,
    effective_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT ledger_transactions_id_tenant_uq UNIQUE (id, tenant_id)
);

CREATE INDEX IF NOT EXISTS ledger_transactions_tenant_idx ON ledger_transactions (tenant_id);

CREATE TABLE IF NOT EXISTS ledger_entries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    transaction_id uuid NOT NULL,
    account_id uuid NOT NULL,
    direction varchar(16) NOT NULL CHECK (direction IN ('debit', 'credit')),
    amount bigint NOT NULL,
    FOREIGN KEY (tenant_id, transaction_id) REFERENCES ledger_transactions(tenant_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id, account_id) REFERENCES ledger_accounts(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS ledger_entries_tenant_idx ON ledger_entries (tenant_id);
CREATE INDEX IF NOT EXISTS ledger_entries_transaction_idx ON ledger_entries (transaction_id);
CREATE INDEX IF NOT EXISTS ledger_entries_account_idx ON ledger_entries (account_id);

ALTER TABLE ledger_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_entries FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_ledger_accounts ON ledger_accounts
    USING (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE POLICY tenant_isolation_ledger_transactions ON ledger_transactions
    USING (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE POLICY tenant_isolation_ledger_entries ON ledger_entries
    USING (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Append-only trigger function for entries and transactions
CREATE OR REPLACE FUNCTION forbid_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Ledger entries and transactions are append-only. UPDATE and DELETE are prohibited.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS forbid_ledger_entries_mutation ON ledger_entries;
CREATE TRIGGER forbid_ledger_entries_mutation
    BEFORE UPDATE OR DELETE ON ledger_entries
    FOR EACH ROW
    EXECUTE FUNCTION forbid_mutation();

DROP TRIGGER IF EXISTS forbid_ledger_transactions_mutation ON ledger_transactions;
CREATE TRIGGER forbid_ledger_transactions_mutation
    BEFORE UPDATE OR DELETE ON ledger_transactions
    FOR EACH ROW
    EXECUTE FUNCTION forbid_mutation();

-- Transaction balance check (deferred constraint trigger)
CREATE OR REPLACE FUNCTION track_touched_transaction()
RETURNS TRIGGER AS $$
BEGIN
    CREATE TEMP TABLE IF NOT EXISTS _tx_to_check (
        transaction_id uuid PRIMARY KEY
    ) ON COMMIT DROP;
    
    INSERT INTO _tx_to_check (transaction_id) 
    VALUES (NEW.transaction_id) 
    ON CONFLICT (transaction_id) DO NOTHING;
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS tr_track_touched_transaction ON ledger_entries;
CREATE TRIGGER tr_track_touched_transaction
    AFTER INSERT ON ledger_entries
    FOR EACH ROW
    EXECUTE FUNCTION track_touched_transaction();

CREATE OR REPLACE FUNCTION check_ledger_balance()
RETURNS TRIGGER AS $$
DECLARE
    unbalanced_id uuid;
BEGIN
    IF to_regclass('_tx_to_check') IS NOT NULL THEN
        SELECT t.transaction_id INTO unbalanced_id
        FROM _tx_to_check t
        JOIN ledger_entries e ON e.transaction_id = t.transaction_id
        GROUP BY t.transaction_id
        HAVING SUM(CASE WHEN e.direction = 'debit' THEN e.amount ELSE -e.amount END) <> 0
        LIMIT 1;

        IF unbalanced_id IS NOT NULL THEN
            RAISE EXCEPTION 'Unbalanced transaction %: sum of debits must equal sum of credits', unbalanced_id;
        END IF;

        DELETE FROM _tx_to_check;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS check_ledger_balance_constraint ON ledger_entries;
CREATE CONSTRAINT TRIGGER check_ledger_balance_constraint
    AFTER INSERT ON ledger_entries
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    EXECUTE FUNCTION check_ledger_balance();
