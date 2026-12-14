# R8 audit: PR #220 fixes + #204/#207/#215 at 342e6a3

Verdict: ACCEPT. No S1 or S2 defects found. Four S3/S4 observations below. All tests green (109 files, 1919 tests).
Method: ref exported with git archive, own DB gym_r8_fixes, API on port 8362 (first with RELAX_RATE_LIMITS, restarted without it for the throttling tests, and with Chrome for PDFs).

## 1. Request body cap (REPRODUCED)
- Login (unauthenticated) 3 MB JSON -> 413; 1 MB -> 401 (processed). Authenticated POST /api/members 3 MB -> 413, 1 MB -> 400 (validation, i.e. passed the cap).
- Chunked (no Content-Length) 3 MB -> 413, 1 MB -> 401. Lying Content-Length (claims 1 MB, sends 50 MB) -> 400 from the Node parser, connection dropped. Honest 50 MiB Content-Length -> 413 at once.
- /api/files (backend/src/app.ts:134-135): 20 MB and exactly 50 MiB multipart reach the handler (500 only because R2 is not configured here: "[Files] R2 not configured"); 51 MiB, 60 MB, and 60 MB chunked -> 413. Unauthenticated 40 MB -> 401. /api/files/ (trailing slash) or sub-paths get the 2 MiB cap (stricter, harmless).
- Largest legitimate body: POST /api/contracts/:id/signature with two 512 KB PNGs = 1,398,188 bytes (0.67 of the cap). Accepted (200); one byte over 512 KB -> 400 by the route's own check. The only other bodies read are payment webhooks (small text) and /api/files. Frontend only uploads via SignaturePad and /api/files.
- Memory: 20 concurrent 50 MiB bodies to /api/auth/login, three modes. Content-Length honest: 20x 413, RSS peak 895 MB = baseline (dev tsx process was already 770-895 MB resident). Chunked: 20x 413, peak 869 vs base 771 (run twice; second run +0). Lying CL: 20x 400, +14 MB. Bounded; no growth in proportion to 1000 MB sent.

## 2. PT overlap (REPRODUCED)
- Early check-in (QR scan 30 min before a 23:00 lesson) -> COMPLETED, count deducted. A group booking over it: 400 "此課程與已預約的教練課時間重疊". Control, same PT set to CANCELLED: booking 201. So COMPLETED blocks until the lesson end.
- Coach with group class 10:00-11:00: PT at 10:00 and 10:30 -> 409 SLOT_TAKEN "教練在此時段有團課"; 09:30 -> 409 (coach's own PT at 09:00 occupies it); 09:00 and 11:00 (touching edges) -> 201; after the class is CANCELLED, 10:00 -> 201.
- Reverse (group class scheduled over an existing PT booking): NOT TESTABLE through the API. No route or cron at this ref creates class_sessions (only backend/src/db/seed-demo.ts inserts them; POST /api/classes/schedules only stores a schedule row). So no conflict check is needed or missing today; whoever adds session generation will need one (CODE-READ).
- Concurrency: 12 parallel coach bookings of one slot by 2 members -> exactly 1x 201, 11x 409. 12 mixed overlapping offsets -> 2x 201 (12:00 and 13:00, non-overlapping), 10x 409. 6 parallel member bookings of one slot -> 1x 201.

## 3. PT no-show charging (REPRODUCED, cron run through closeOverduePtSessions)
deductNoShow off: no charge (ACTIVE and EXPIRED). On: ACTIVE covering -> -1 (10->9) with 1 CLASS_USED log; same with the cron run twice -> still 9, 1 log; EXPIRED with end_date >= lesson date and lesson before today -> -1. No charge, NO_SHOW + audit "attendance_review": EXPIRED with end_date < lesson; CANCELLED; PAUSED; TRANSFERRED; start_date after lesson; remaining 0 (stays 0); EXPIRED with lesson today. Balance never negative. Matches decision 54.

## 4. Transfer with PT (REPRODUCED)
- Started, unmarked BOOKED lesson -> 409 "合約尚有已開課但未點名的預約…"; contract stays ACTIVE.
- Contract with 3 and with 4 future BOOKED PT: transfer 201; every PT -> CANCELLED (cancelledBy STAFF, reason 合約已轉讓); exactly 1 member + 1 coach pt_cancelled notification per session (no duplicates); recipient has 0 PT rows; original keeps remaining (4 / 13), recipient contract gets the same remaining (credits were only reserved, so releasing is automatic); the COMPLETED lesson is untouched. Second transfer -> 400. 4 concurrent transfers to 2 recipients -> 1x 201, 3x 400. A transfer racing 3 PT bookings (4 contracts): transfer won every time, no BOOKED PT left on a TRANSFERRED contract (race only lightly exercised, transfer always started first).
- S4: any older unmarked BOOKED PT (tested: 4 days old) also blocks the transfer with the same 409 until the 10-minute cron closes it (backend/src/routes/contracts.ts, ptBooked.some(started)); group bookings only block for today. Self-heals within about 2 h after lesson end.

## 5. Multi-account login throttling (REPRODUCED, production budgets: IP 30/min, email 15/min per source and 20/15 min global, per-credential 20/15 min; source lock 5 failures)
Staff and member behave identically. Credential budget is keyed by credential id, shared by slug / no-slug and aliases.
| situation (email in gym A and B, no tenantSlug) | result |
|---|---|
| no throttle, correct A / correct B / wrong | signs into A / signs into B / generic 401 |
| no throttle, same password in both | 409 MULTIPLE_ACCOUNTS (needs the password of both) |
| A throttled, correct A password, B differs | 429 |
| A throttled, correct B password | 200 into B |
| A throttled, same password in both | 200 into B, no warning |
| A throttled, wrong for all | 429 (not 401) |
| A and B throttled, anything | 429 |
| A throttled, request with slug A | 429 (email limiter, generic message) |
- (a) Lock a victim out of A: yes, 20 failing requests (two minutes) from any source exhaust A's credential budget; 429 for the rest of 15 min. Not introduced by #220 (resolvedLoginLimit and the 20/15 min email limiter predate it); S3 pre-existing.
- (b) Learn that an email is in more than one gym: not without the passwords of both (409 needs both verified). Side effect, S4 pre-existing: after exhausting A (slug A x20) a no-slug wrong-password request returns 429 where a non-existent email returns 401, so existence of a credential is observable at a cost of ~21 requests/probe.
- (c) Bypass by alternating: no. Alternating none/slugA/slugB triples the email-limiter keys but the per-credential cap (20/15 min) and the source lock still apply; throttled accounts are skipped unchecked, so no extra guesses. Rotating source IPs resets only the 5-failure source lock (pre-existing).
- (d) Wrong gym unnoticed: yes, S3 and the PR's known trade-off. Reproduced with the same password in both gyms: A throttled -> signed into B. Needs a client that sends no tenantSlug; admin-web, coach-app and member-app send config.public.tenantSlug when configured, which removes the case. Response tells the client: staff data.user.tenantId (and user.id); member data.branch.{id,name} and data.member.memberCode. Nothing says that another account was skipped.
- Locked-account timing (10 samples x 2 rounds, medians): all outcomes are the same 401 and the same body. Source-LOCKED wrong or correct password 13.8 / 11.8 ms; unlocked wrong password 16.2 / 16.8 ms; non-existent email 10.9 / 12.4 ms. The locked account is not faster than a non-existent email by a margin larger than noise, but unlocked-existing is 3-5 ms slower than both. S4 pre-existing (extra DB write on the existing-account path), measurable only with statistics. A correct password during a source lock correctly fails.

## 6. PDF (#215, REPRODUCED, real Chrome)
6 concurrent requests (3 contract, 3 receipt): all 200, %PDF, 157-282 KB, 0.6-1.3 s (serialized, MAX_CONCURRENT_PDF_PAGES=1). Chrome child process present after the burst, gone after 35 s idle, and a later request (also 2 requests) 200 again with a fresh Chrome. Not checked: the exact 30 s boundary race, other OS.

## 7. Start-up checks (CODE-READ ONLY)
backend/src/app.ts:337-343: only when NODE_ENV === 'production' and before serve(), it runs missingSchemaColumns() (every column of every Drizzle table must exist in information_schema, public schema) then missingAuditTriggers() (enabled "audit_change" trigger bound to public.audit_row_change() on each table in AUDITED_TABLES, plus "audit_immutable" on audit_logs); either failure throws at top level, so the API never listens. Columns are checked first. No environment variable skips either check; the only way is running with NODE_ENV other than production (that is the intended dev mode). Limits: column names only (no types, nullability, indexes, constraints); the trigger check does not verify the trigger events (an INSERT-only trigger passes) and tgenabled = 'O' rejects disabled/replica triggers (good). backend/src/db/first-admin.ts: inside one transaction after `lock table users in share row exclusive mode` it refuses if `select id from users limit 1` returns anything, with no filter on is_active or role; users has no deleted_at column, so inactive accounts count and there is no soft-delete to miss. It does not look at tenants, employees, members. Slug collision fails on the unique index.

## 8. Regression (REPRODUCED)
`bun run test` with DATABASE_URL on gym_r8_fixes: 109 files passed, 1919 tests passed, 0 failures, 93 s.

## Questions
- Decision 54 says any "valid" contract covering the date can be charged. Code charges a no-show on ACTIVE and past-EXPIRED only (PAUSED is refused, a lesson attended on a paused contract is still charged). Intended?
- Should the client be told when a throttled gym account was skipped (instead of a silent sign-in to the other gym)?

## Not checked
Browser/UI; real R2 storage (uploads past the cap fail with 500 here); payment webhook bodies with real providers; production-mode start-up (read only); cross-process rate-limit state (single process); load above 6 PDFs; Windows/Linux Chrome; transfer racing a PT booking beyond 4 tries; fully valid PNG rendering of the 512 KB signature in the PDF.

## Cleanup
Server (node 1077, tsx wrapper 1061) killed and verified gone; nothing listening on 8362; gym_r8_fixes dropped (0 rows in pg_database). Other databases and containers untouched. No credentials or tokens appear in this report.
