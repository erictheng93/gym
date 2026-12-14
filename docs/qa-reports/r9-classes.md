# r9-classes audit (uncommitted group-class work). Verdict: DEFECTS-FOUND (no S1)
See final message summary; evidence below.
F1 S2 REPRODUCED: coach day off (coach_time_off) ignored by single add and by batch generation (classes.ts availableInstructor ~L399-413). Session created on 2026-12-19 and 2027-01-14 although coach marked off. Change-coach shares the same function.
F2 S2 REPRODUCED: changing a coach sends no notification to old/new coach or members (0 notifications created); cancelling notifies members (booked and waitlisted) but not the coach. booking.ts cancelClassSession inserts only member notifications.
F3 S3 REPRODUCED: batch generation is all-or-nothing: one PT/class conflict (PT 2027-01-12 18:00) returns 409 for the whole run, 0 created; message names only the first conflict. Not skipped-and-reported.
F4 S3 REPRODUCED+CODE-READ: decision 17 "manual flagged for audit": bookings has no attendance_method column (only pt_sessions has); coach manual roll call and QR scan both just set ATTENDED. Only a generic audit_logs 'update' row exists.
F5 S3 REPRODUCED: tests cover little: removing the PT/class conflict check, or the scanning-member ACTIVE check, leaves all 16 tests passing; only the dedupe guard (if (existing) continue) is caught.
F6 S3 CODE-READ: no API to edit/deactivate a weekly schedule (only POST /schedules); I deactivated by SQL and generation honoured it, but old sessions stay.
F7 S3 REPRODUCED: coach can manually mark SUSPENDED/INACTIVE members attended (QR path refuses them with 403).
F8 S3 REPRODUCED: member made EXPIRED by contract cancel (no refund) keeps CONFIRMED future bookings (not cancelled, still occupy capacity); QR scan refused 403, new booking refused.
F9 S4 CODE-READ: single add without instructorId on a class with no instructor creates a coachless session.
CI/migration CODE-READ: 0036 is replayed only on gym_bootstrap (built from init.sql, columns already exist, ADD COLUMN IF NOT EXISTS is a no-op), so a migration that fails on an old schema is not caught; the new supervisor_id step covers 0033 only. I ran 0036 twice on a copy with the columns dropped: OK. init.sql vs schema.ts: creator_user_id/creator_employee_id uuid, nullable, no default, no FK in both: match.
Tests: group-sessions + classes: 2 files, 16 tests passed on empty db. backend typecheck and lint clean. frontend typecheck exit 0 (3 apps).
