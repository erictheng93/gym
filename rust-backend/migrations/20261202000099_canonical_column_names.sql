-- Run ahead of 000100 so its IF NOT EXISTS skips the stored-column rewrite.
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'contract_logs'::regclass AND attname = 'date_created' AND NOT attisdropped) THEN
        ALTER TABLE contract_logs RENAME COLUMN created_at TO date_created;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'coupons'::regclass AND attname = 'usage_limit_per_member' AND NOT attisdropped) THEN
        ALTER TABLE coupons RENAME COLUMN usage_per_member TO usage_limit_per_member;
    ELSIF EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'contract_logs'::regclass AND attname = 'date_created' AND attgenerated = 's') THEN
        -- Existing standalone rows retain their materialized timestamps. New writes
        -- can supply the shared column directly or use its timestamp default.
        ALTER TABLE contract_logs ALTER COLUMN date_created DROP EXPRESSION;
        ALTER TABLE contract_logs ALTER COLUMN date_created SET DEFAULT now();
        -- Standalone databases that already ran 000100 have a nullable coupon alias.
        UPDATE coupons SET usage_limit_per_member = usage_per_member WHERE usage_limit_per_member IS NULL;
        ALTER TABLE coupons ALTER COLUMN usage_limit_per_member SET DEFAULT 1;
    END IF;
END $$;
