DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'credit_notes_amount_positive'
          AND conrelid = 'credit_notes'::regclass
    ) THEN
        ALTER TABLE credit_notes
            ADD CONSTRAINT credit_notes_amount_positive CHECK (amount > 0);
    END IF;
END
$$;
