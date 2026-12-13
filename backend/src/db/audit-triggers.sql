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

-- All settlement paths (cash, refunds and asynchronous gateway confirmations).
CREATE OR REPLACE FUNCTION public.capture_commission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status='COMPLETED' AND (TG_OP='INSERT' OR OLD.status <> 'COMPLETED') THEN
    SELECT sales_person_id INTO NEW.commission_employee_id FROM public.contracts
      WHERE id=NEW.contract_id AND tenant_id=NEW.tenant_id FOR SHARE;
    NEW.commission_period := to_char(NEW.payment_date AT TIME ZONE 'Asia/Taipei','YYYY-MM');
    WHILE EXISTS (SELECT 1 FROM public.salary_records WHERE employee_id=NEW.commission_employee_id
      AND tenant_id=NEW.tenant_id AND period=NEW.commission_period AND status IN ('APPROVED','PAID')) LOOP
      NEW.commission_period := to_char((NEW.commission_period || '-01')::date + interval '1 month','YYYY-MM');
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER capture_commission BEFORE INSERT OR UPDATE OF status ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.capture_commission();
