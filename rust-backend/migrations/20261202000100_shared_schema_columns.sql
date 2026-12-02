-- The shared API uses date_created; standalone Rust databases store created_at.
alter table contract_logs add column if not exists date_created timestamptz
    generated always as (created_at) stored;

alter table coupons add column if not exists usage_limit_per_member integer;
