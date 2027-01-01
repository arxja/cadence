DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM webhook_inbox WHERE tenant_id IS NULL) THEN
        RAISE EXCEPTION 'Resolve tenant ownership of existing webhook_inbox rows with null tenant_id before migrating';
    END IF;
END
$$;
--> statement-breakpoint
ALTER TABLE webhook_inbox ALTER COLUMN tenant_id SET NOT NULL;
