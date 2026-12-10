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

  SELECT array_agg(k) INTO hidden FROM unnest(redact) k
    WHERE coalesce(after_row, before_row) ? k;
  INSERT INTO public.audit_logs (
    action, resource_type, resource_id, old_values, new_values,
    operation_id, reverts_operation_id, actor_type, severity, tenant_id, branch_id,
    user_id, employee_id, ip_address, user_agent, request_method, request_path, metadata
  ) VALUES (
    CASE TG_OP WHEN 'INSERT' THEN 'create' WHEN 'DELETE' THEN 'delete' ELSE 'update' END,
    TG_TABLE_NAME, (identity_row->>'id')::uuid, before_row - redact, after_row - redact,
    coalesce(public.audit_context_uuid(ctx->>'operationId'), md5(txid_current()::text)::uuid),
    public.audit_context_uuid(ctx->>'revertsOperationId'), actor, CASE WHEN actor='direct_db' THEN 'warning' ELSE 'info' END,
    CASE WHEN TG_TABLE_NAME='tenants' THEN (identity_row->>'id')::uuid
         ELSE coalesce((identity_row->>'tenant_id')::uuid, public.audit_context_uuid(ctx->>'tenantId')) END,
    (identity_row->>'branch_id')::uuid, public.audit_context_uuid(ctx->>'userId'), public.audit_context_uuid(ctx->>'employeeId'),
    CASE WHEN pg_input_is_valid(ctx->>'ip', 'inet') THEN (ctx->>'ip')::inet END,
    ctx->>'userAgent', left(ctx->>'method',10), ctx->>'path',
    (CASE WHEN jsonb_typeof(ctx->'metadata') = 'object' THEN ctx->'metadata' ELSE '{}'::jsonb END) || jsonb_strip_nulls(jsonb_build_object('redacted', hidden))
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
