ALTER TABLE salary_records
  ADD COLUMN IF NOT EXISTS commission_percent numeric(5,2),
  ADD COLUMN IF NOT EXISTS commission_start_date date,
  ADD COLUMN IF NOT EXISTS manual_fields text[];
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS commission_employee_id uuid,
  ADD COLUMN IF NOT EXISTS commission_period varchar(7),
  ADD COLUMN IF NOT EXISTS commission_clawback jsonb;

-- Decision 86: a one-off backfill, not a person's change, so no audit row per payment. The audit
-- trigger is off only inside this statement, whose lock on payments holds every other write back.
DO $$
DECLARE
  audited boolean;
  receipts bigint;
  refunds bigint;
  refund record;
BEGIN
  SELECT tgenabled <> 'D' INTO audited FROM pg_trigger WHERE tgrelid = 'public.payments'::regclass AND tgname = 'audit_change';
  IF audited THEN ALTER TABLE public.payments DISABLE TRIGGER audit_change; END IF;

  -- The first change after the payment completed records the seller at that moment, including an explicit
  -- null. A gateway payment is created PENDING and completes later, which is when capture_commission attributes it.
  UPDATE payments p SET
    commission_employee_id = (coalesce((
      SELECT old_values FROM audit_logs
      WHERE resource_type='contracts' AND resource_id=p.contract_id
        AND created_at > coalesce((SELECT max(d.created_at) FROM audit_logs d WHERE d.resource_type='payments'
          AND d.resource_id=p.id AND d.action='update' AND d.new_values->>'status'='COMPLETED'), p.created_at)
        AND old_values ? 'sales_person_id'
      ORDER BY created_at LIMIT 1
    ), jsonb_build_object('sales_person_id', c.sales_person_id))->>'sales_person_id')::uuid,
    commission_period = to_char(p.payment_date AT TIME ZONE 'Asia/Taipei','YYYY-MM')
  FROM contracts c WHERE c.id=p.contract_id AND c.tenant_id=p.tenant_id
    AND p.type='INCOME' AND p.status='COMPLETED' AND p.commission_period IS NULL;
  GET DIAGNOSTICS receipts = ROW_COUNT;

  -- Decision 83, as capture_commission does: in date order, each refund consumes what is left of the
  -- contract's receipts newest first; each part is clawed back from whoever got that receipt's commission.
  refunds := 0;
  FOR refund IN SELECT id, contract_id, tenant_id, amount, payment_date FROM payments
    WHERE type='REFUND' AND status='COMPLETED' AND commission_clawback IS NULL
    ORDER BY payment_date, created_at, id
  LOOP
    UPDATE payments SET commission_clawback = coalesce((
      SELECT jsonb_agg(jsonb_build_object('income_id', id, 'employee_id', commission_employee_id,
          'amount', least(remaining, abs(refund.amount) - newer), 'income_date', payment_date,
          'period', CASE WHEN commission_employee_id IS NOT NULL
            THEN to_char(refund.payment_date AT TIME ZONE 'Asia/Taipei','YYYY-MM') END)
        ORDER BY commission_employee_id, payment_date)
      FROM (SELECT *, coalesce(sum(remaining) OVER (ORDER BY payment_date DESC, created_at DESC, id DESC
          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS newer
        FROM (SELECT i.id, i.commission_employee_id, i.payment_date, i.created_at, i.amount - coalesce((
            SELECT sum((x->>'amount')::numeric) FROM payments f, jsonb_array_elements(f.commission_clawback) x
            WHERE f.contract_id=refund.contract_id AND f.tenant_id=refund.tenant_id AND f.type='REFUND'
              AND f.status='COMPLETED' AND x->>'income_id'=i.id::text), 0) AS remaining
          FROM payments i WHERE i.contract_id=refund.contract_id AND i.tenant_id=refund.tenant_id
            AND i.type='INCOME' AND i.status='COMPLETED' AND i.payment_date <= refund.payment_date) open_receipts
        WHERE remaining > 0) ordered
      WHERE newer < abs(refund.amount)), '[]')
    WHERE id = refund.id;
    refunds := refunds + 1;
  END LOOP;

  IF audited THEN ALTER TABLE public.payments ENABLE TRIGGER audit_change; END IF;
  RAISE NOTICE '0039 backfill at %: % receipts and % refunds attributed (record in the deployment log)', now(), receipts, refunds;
END $$;

CREATE INDEX IF NOT EXISTS idx_payments_commission ON payments(commission_employee_id, commission_period);
