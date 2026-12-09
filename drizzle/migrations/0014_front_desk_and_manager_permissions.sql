-- Upgrade only the original built-in policies. Tenant edits and individual overrides take precedence.
UPDATE job_titles
SET permissions_config = permissions_config || '{
  "contracts":{"create":true,"read":true}, "branches":{"read":true}, "plans":{"read":true},
  "employees":{"read":true}, "classes":{"read":true}, "bookings":{"create":true,"read":true,"update":true}
}'::jsonb
WHERE code = 'FRONT' AND permissions_config = '{
  "members":{"create":true,"read":true,"update":true}, "contracts":{"read":true},
  "payments":{"create":true,"read":true}, "checkin":{"create":true,"read":true,"update":true}
}'::jsonb;

UPDATE job_titles
SET permissions_config = permissions_config || '{"classes":{"read":true},"bookings":{"create":true,"read":true,"update":true}}'::jsonb
WHERE code = 'MGR' AND permissions_config = '{
  "members":{"create":true,"read":true,"update":true}, "contracts":{"create":true,"read":true,"update":true},
  "payments":{"create":true,"read":true,"update":true}, "plans":{"read":true}, "employees":{"create":true,"read":true,"update":true},
  "branches":{"read":true,"update":true}, "checkin":{"create":true,"read":true,"update":true},
  "hr":{"create":true,"read":true,"update":true}, "reports":{"read":true}
}'::jsonb;

UPDATE job_titles
SET permissions_config = permissions_config || '{"classes":{"read":true},"bookings":{"create":true,"read":true,"update":true}}'::jsonb
WHERE code = 'AMGR' AND permissions_config = '{
  "members":{"create":true,"read":true,"update":true}, "contracts":{"create":true,"read":true,"update":true},
  "payments":{"create":true,"read":true}, "plans":{"read":true}, "employees":{"read":true}, "branches":{"read":true},
  "checkin":{"create":true,"read":true,"update":true}, "hr":{"read":true}, "reports":{"read":true}
}'::jsonb;
