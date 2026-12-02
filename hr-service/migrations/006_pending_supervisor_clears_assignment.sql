UPDATE employee_refs employee SET supervisor_id = supervisor.id, pending_supervisor_external_id = NULL
FROM employee_refs supervisor
WHERE employee.pending_supervisor_external_id = supervisor.external_id;

UPDATE employee_refs SET supervisor_id = NULL
WHERE pending_supervisor_external_id IS NOT NULL AND supervisor_id IS NOT NULL;

ALTER TABLE employee_refs ADD CONSTRAINT employee_refs_pending_supervisor_unassigned
  CHECK (pending_supervisor_external_id IS NULL OR supervisor_id IS NULL);
