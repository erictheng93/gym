-- A member may have moved branches since expressing interest.
UPDATE leads AS l
SET member_id = m.id
FROM branches AS b
JOIN members AS m ON m.tenant_id = b.tenant_id
WHERE l.branch_id = b.id
  AND l.source = 'MEMBER_APP'
  AND l.member_id IS NULL
  AND m.normalized_phone IS NOT NULL
  AND m.phone = l.phone;
