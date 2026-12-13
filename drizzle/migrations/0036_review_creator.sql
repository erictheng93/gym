ALTER TABLE performance_reviews ADD COLUMN IF NOT EXISTS creator_user_id uuid,
  ADD COLUMN IF NOT EXISTS creator_employee_id uuid;

UPDATE performance_reviews r SET creator_user_id = a.user_id,
  creator_employee_id = coalesce(a.employee_id, (a.new_values->>'reviewer_id')::uuid)
FROM audit_logs a
WHERE a.resource_type = 'performance_reviews' AND a.action = 'create'
  AND a.resource_id = r.id AND r.creator_user_id IS NULL AND a.user_id IS NOT NULL;
