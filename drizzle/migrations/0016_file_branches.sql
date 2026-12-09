BEGIN;
ALTER TABLE files ADD COLUMN IF NOT EXISTS branch_id uuid CONSTRAINT files_branch_id_branches_id_fk REFERENCES branches(id);
-- Only a linked contract proves the historical branch. Other legacy files stay HQ-only.
UPDATE files f SET branch_id = source.branch_id
FROM (
  SELECT tenant_id, file_id, min(branch_id::text)::uuid AS branch_id
  FROM contracts CROSS JOIN LATERAL (VALUES (digital_signature), (contract_pdf)) linked(file_id)
  WHERE file_id IS NOT NULL
  GROUP BY tenant_id, file_id HAVING count(DISTINCT branch_id) = 1 AND count(branch_id) = count(*)
) source
WHERE f.id = source.file_id AND f.tenant_id = source.tenant_id AND f.branch_id IS NULL;
COMMIT;
