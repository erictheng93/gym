UPDATE employee_refs SET supervisor_id = NULL WHERE supervisor_id = id;
UPDATE employee_refs SET pending_supervisor_external_id = NULL WHERE pending_supervisor_external_id = external_id;

ALTER TABLE employee_refs ADD CONSTRAINT employee_refs_no_self_supervisor
  CHECK (supervisor_id <> id AND pending_supervisor_external_id <> external_id);
