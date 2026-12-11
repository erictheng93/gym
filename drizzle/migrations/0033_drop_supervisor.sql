-- Decision 32: the supervisor chain is retired; reviews follow role and branch (decision 30). The FK drops with the column.
ALTER TABLE employees DROP COLUMN IF EXISTS supervisor_id;
