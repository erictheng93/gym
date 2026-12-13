ALTER TABLE salary_records ADD COLUMN IF NOT EXISTS commission_percent numeric(5,2);
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS commission_employee_id uuid,
  ADD COLUMN IF NOT EXISTS commission_period varchar(7);

-- The first subsequent change records the seller at entry, including an explicit null.
UPDATE payments p SET
  commission_employee_id = (coalesce((
    SELECT old_values FROM audit_logs
    WHERE resource_type='contracts' AND resource_id=p.contract_id
      AND created_at > p.created_at AND old_values ? 'sales_person_id'
    ORDER BY created_at LIMIT 1
  ), jsonb_build_object('sales_person_id', c.sales_person_id))->>'sales_person_id')::uuid,
  commission_period = to_char(p.payment_date AT TIME ZONE 'Asia/Taipei','YYYY-MM')
FROM contracts c WHERE c.id=p.contract_id AND c.tenant_id=p.tenant_id
  AND p.status='COMPLETED' AND p.commission_period IS NULL;

CREATE INDEX IF NOT EXISTS idx_payments_commission ON payments(commission_employee_id, commission_period);
