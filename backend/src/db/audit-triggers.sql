CREATE OR REPLACE FUNCTION public.audit_context_uuid(value text) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE WHEN pg_catalog.pg_input_is_valid(value, 'uuid') THEN value::uuid END;
$$;

CREATE OR REPLACE FUNCTION public.audit_row_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  raw_context text := nullif(current_setting('app.audit', true), '');
  ctx jsonb := CASE WHEN pg_input_is_valid(raw_context, 'jsonb') THEN raw_context::jsonb END;
  before_row jsonb := to_jsonb(OLD);
  after_row jsonb := to_jsonb(NEW);
  identity_row jsonb := coalesce(after_row, before_row);
  redact text[] := string_to_array(TG_ARGV[0], ',');
  ignored text[] := string_to_array(TG_ARGV[1], ',');
  hidden text[];
  scope_row jsonb := identity_row;
  hop text;
  owner_tenant uuid := (identity_row->>'tenant_id')::uuid;
  owner_branch uuid := (identity_row->>'branch_id')::uuid;
  actor text := CASE WHEN ctx->>'actorType' IN ('staff', 'member', 'coach', 'system', 'anonymous')
                     THEN ctx->>'actorType' ELSE 'direct_db' END;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT jsonb_object_agg(key, before_row->key), jsonb_object_agg(key, value)
      INTO before_row, after_row
      FROM jsonb_each(after_row)
      WHERE value IS DISTINCT FROM before_row->key AND key <> ALL(ignored);
    IF after_row IS NULL THEN RETURN NULL; END IF;
  END IF;

  IF TG_TABLE_NAME = 'tenants' THEN owner_tenant := (identity_row->>'id')::uuid; END IF;
  IF TG_TABLE_NAME = 'branches' THEN owner_branch := (identity_row->>'id')::uuid; END IF;
  IF TG_ARGV[2] <> '' THEN
    FOREACH hop IN ARRAY string_to_array(TG_ARGV[2], '>') LOOP
      EXIT WHEN scope_row IS NULL OR (owner_tenant IS NOT NULL AND owner_branch IS NOT NULL);
      CONTINUE WHEN scope_row->>split_part(hop, ':', 1) IS NULL;
      EXECUTE format('SELECT to_jsonb(p) FROM public.%I p WHERE p.id = $1', split_part(hop, ':', 2))
        INTO scope_row USING (scope_row->>split_part(hop, ':', 1))::uuid;
      owner_tenant := coalesce(owner_tenant, (scope_row->>'tenant_id')::uuid);
      owner_branch := coalesce(owner_branch, (scope_row->>'branch_id')::uuid);
    END LOOP;
  END IF;
  IF owner_tenant IS NULL AND owner_branch IS NOT NULL AND TG_TABLE_NAME <> 'branches' THEN
    SELECT tenant_id INTO owner_tenant FROM public.branches WHERE id = owner_branch;
  END IF;

  SELECT array_agg(k) INTO hidden FROM unnest(redact) k
    WHERE coalesce(after_row, before_row) ? k
      AND (TG_OP = 'UPDATE' OR nullif(coalesce(after_row, before_row)->>k, '') IS NOT NULL);
  INSERT INTO public.audit_logs (
    created_at, action, resource_type, resource_id, old_values, new_values,
    operation_id, reverts_operation_id, actor_type, severity, tenant_id, branch_id,
    user_id, employee_id, ip_address, user_agent, request_method, request_path, metadata
  ) VALUES (
    clock_timestamp(), CASE TG_OP WHEN 'INSERT' THEN 'create' WHEN 'UPDATE' THEN 'update' ELSE 'delete' END,
    TG_TABLE_NAME, (identity_row->>'id')::uuid, before_row - redact, after_row - redact,
    coalesce(public.audit_context_uuid(ctx->>'operationId'), md5(txid_current()::text)::uuid),
    public.audit_context_uuid(ctx->>'revertsOperationId'), actor,
    CASE WHEN TG_OP='TRUNCATE' THEN 'critical' WHEN actor='direct_db' THEN 'warning' ELSE 'info' END,
    coalesce(owner_tenant, public.audit_context_uuid(ctx->>'tenantId')), owner_branch, public.audit_context_uuid(ctx->>'userId'), public.audit_context_uuid(ctx->>'employeeId'),
    CASE WHEN pg_input_is_valid(ctx->>'ip', 'inet') THEN (ctx->>'ip')::inet END,
    ctx->>'userAgent', left(ctx->>'method',10), ctx->>'path',
    (CASE WHEN jsonb_typeof(ctx->'metadata') = 'object' THEN ctx->'metadata' ELSE '{}'::jsonb END) || jsonb_strip_nulls(jsonb_build_object('redacted', hidden))
      || CASE WHEN actor = 'direct_db' THEN jsonb_build_object('db_user', session_user) ELSE '{}'::jsonb END
      || CASE WHEN TG_OP = 'TRUNCATE' THEN '{"truncate":true}'::jsonb ELSE '{}'::jsonb END
  );
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is immutable';
END;
$$;
CREATE OR REPLACE TRIGGER audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON public.audit_logs FOR EACH STATEMENT EXECUTE FUNCTION public.reject_audit_mutation();

-- First month from p_period after every approved or paid payroll of p_employee (decisions 81, 83):
-- nothing is posted into or before a closed month. The shared advisory lock makes approval, which
-- takes it exclusively for the month and the earlier months of the window, wait for this transaction (decision 84).
CREATE OR REPLACE FUNCTION public.open_commission_period(p_employee uuid, p_tenant uuid, p_period text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  closed text;
BEGIN
  LOOP
    PERFORM pg_advisory_xact_lock_shared(hashtext('payroll'), hashtext(p_employee::text || p_period));
    SELECT max(period) INTO closed FROM public.salary_records
      WHERE employee_id=p_employee AND tenant_id=p_tenant AND status IN ('APPROVED','PAID');
    EXIT WHEN closed IS NULL OR closed < p_period;
    p_period := to_char((closed || '-01')::date + interval '1 month','YYYY-MM');
  END LOOP;
  RETURN p_period;
END;
$$;

-- All settlement paths (cash, refunds and asynchronous gateway confirmations).
CREATE OR REPLACE FUNCTION public.capture_commission() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  month text := to_char(NEW.payment_date AT TIME ZONE 'Asia/Taipei','YYYY-MM');
  window_first text := to_char((now() AT TIME ZONE 'Asia/Taipei') - interval '2 months', 'YYYY-MM');
  part record;
BEGIN
  IF NEW.status='COMPLETED' AND (TG_OP='INSERT' OR OLD.status <> 'COMPLETED') AND NEW.type='REFUND' THEN
    -- Decision 83: the refund consumes what is left of this contract's receipts, newest first, and each
    -- part is clawed back from whoever got that receipt's commission. Parts without a seller are kept
    -- (employee_id null) so later refunds see the receipt as consumed.
    NEW.commission_employee_id := NULL;
    NEW.commission_period := NULL;
    NEW.commission_clawback := '[]';
    FOR part IN
      SELECT id, commission_employee_id, payment_date, least(remaining, abs(NEW.amount) - newer) AS amount
      FROM (SELECT *, coalesce(sum(remaining) OVER (ORDER BY payment_date DESC, created_at DESC, id DESC
          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS newer
        FROM (SELECT i.id, i.commission_employee_id, i.payment_date, i.created_at, i.amount - coalesce((
            SELECT sum((x->>'amount')::numeric) FROM public.payments f, jsonb_array_elements(f.commission_clawback) x
            WHERE f.contract_id=NEW.contract_id AND f.tenant_id=NEW.tenant_id AND f.type='REFUND' AND f.status='COMPLETED'
              AND f.id <> NEW.id AND x->>'income_id'=i.id::text), 0) AS remaining
          FROM public.payments i WHERE i.contract_id=NEW.contract_id AND i.tenant_id=NEW.tenant_id
            AND i.type='INCOME' AND i.status='COMPLETED' AND i.payment_date <= NEW.payment_date) receipts
        WHERE remaining > 0) ordered
      WHERE newer < abs(NEW.amount)
      ORDER BY commission_employee_id, payment_date
    LOOP
      NEW.commission_clawback := NEW.commission_clawback || jsonb_build_object('income_id', part.id,
        'employee_id', part.commission_employee_id, 'amount', part.amount, 'income_date', part.payment_date,
        'period', CASE WHEN part.commission_employee_id IS NOT NULL
          THEN public.open_commission_period(part.commission_employee_id, NEW.tenant_id, greatest(month, window_first)) END);
    END LOOP;
  ELSIF NEW.status='COMPLETED' AND (TG_OP='INSERT' OR OLD.status <> 'COMPLETED') THEN
    -- A plain read: payment paths lock the contract FOR UPDATE afterwards, a share lock here deadlocks them.
    SELECT sales_person_id INTO NEW.commission_employee_id FROM public.contracts
      WHERE id=NEW.contract_id AND tenant_id=NEW.tenant_id;
    NEW.commission_period := CASE WHEN NEW.commission_employee_id IS NULL THEN month
      ELSE public.open_commission_period(NEW.commission_employee_id, NEW.tenant_id, greatest(month, window_first)) END;
  ELSIF TG_OP='UPDATE' AND OLD.status='COMPLETED' AND NEW.status <> 'COMPLETED' AND OLD.type='REFUND' THEN
    -- A voided refund never happened. Parts already deducted in an approved payroll are given back in the
    -- next open month (returned_period); the others simply drop out of the open payroll.
    NEW.commission_clawback := '[]';
    FOR part IN
      SELECT x, x->>'period' AS period, CASE WHEN x->>'employee_id' IS NOT NULL
        THEN public.open_commission_period((x->>'employee_id')::uuid, NEW.tenant_id, x->>'period') END AS open_period
      FROM jsonb_array_elements(OLD.commission_clawback) x ORDER BY x->>'employee_id', x->>'period'
    LOOP
      IF part.open_period <> part.period THEN
        NEW.commission_clawback := NEW.commission_clawback || (part.x || jsonb_build_object('returned_period', part.open_period, 'returned_at', clock_timestamp()));
      END IF;
    END LOOP;
  ELSIF TG_OP='UPDATE' AND OLD.status='COMPLETED' AND NEW.status <> 'COMPLETED' AND OLD.type='INCOME' THEN
    -- Decision 83: a voided receipt already in an approved payroll is clawed back in the next open
    -- month (the row keeps that month); otherwise it simply drops out of the open payroll.
    month := CASE WHEN OLD.commission_employee_id IS NOT NULL AND OLD.commission_period IS NOT NULL
      THEN public.open_commission_period(OLD.commission_employee_id, NEW.tenant_id, OLD.commission_period) END;
    NEW.commission_period := CASE WHEN month <> OLD.commission_period THEN month END;
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER capture_commission BEFORE INSERT OR UPDATE OF status ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.capture_commission();
