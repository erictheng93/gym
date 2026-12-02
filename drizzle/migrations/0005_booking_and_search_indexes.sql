-- Run with autocommit so PostgreSQL can build these on a live database.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_contracts_status_end ON contracts (status, end_date);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_contracts_member_status_end ON contracts (member_id, status, end_date);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_check_ins_member_branch_time ON check_ins (member_id, branch_id, check_in_time);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_subscriptions_status_period_end ON subscriptions (status, current_period_end);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_bookings_contract_status ON bookings (contract_id, booking_status);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_members_fullname_trgm ON members USING gin (full_name gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_members_membercode_trgm ON members USING gin (member_code gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_members_phone_trgm ON members USING gin (phone gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_members_email_trgm ON members USING gin (email gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_contracts_contractno_trgm ON contracts USING gin (contract_no gin_trgm_ops);
