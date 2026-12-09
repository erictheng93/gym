# Backend test audit (gym/backend, hr-service, hr-business-logic)

Date of run: 2026-12-09 (machine clock). Tags: VERIFIED = I ran it or read the cited lines. INFERRED = deduced from code/grep, not executed.
Scratch evidence: /private/tmp/claude-501/s/467711425742/scratchpad/backend-tests/ (cov.log, cov2/, vitest.json, fake.log, weak.txt, covtable.txt).

## 1. Run results

DB isolation (VERIFIED): backend has no `.env` (only `.env.example`); `tests/setup.ts` is just `import 'dotenv/config'`; the only DB URL fallback is `src/db/index.ts:5` and `drizzle.config.ts:10` (both default to the dev DB `gym_nexus`, used only if `DATABASE_URL` is unset). No test hardcodes a URL (grep of tests/ and src/ for `15432|gym_nexus|DATABASE_URL`). I always set `DATABASE_URL=...gym_nexus_test_audit` inline. Dev DB `gym_nexus` was never connected to by me.

| Step | Command (cwd) | Result |
|---|---|---|
| Create DB | `docker exec backend-database-1 psql -U gym_nexus -d postgres -c "CREATE DATABASE gym_nexus_test_audit"` | OK |
| Schema | `bun run db:push < /dev/null` (backend) | applied; second push prints `No changes detected` (same assertion as CI) |
| Typecheck | `bun run typecheck` | exit 0, 7.1 s |
| Typecheck tests | `bun run typecheck:tests` | exit 0, 4.5 s |
| Full suite + coverage | `bun run test:coverage -- --run ...` (vitest 4.1.12) | 77 files passed, 1598 tests passed, 0 failed, 0 skipped, 0 todo; 78.2 s |
| Full suite again | `bunx vitest run --coverage --reporter=dot` | 77/77 files, 1598/1598 tests, 108.8 s (identical, no flake in 2 runs) |
| hr-business-logic | `bunx tsc --noEmit` + `bunx vitest run` (backend/packages/hr-business-logic) | tsc 0 errors; 3 files, 49 tests passed, 135 ms |
| hr-service | DB `hr_audit_test`; `bun run migrate:up` (6 migrations OK); `bunx tsc --noEmit`; `bunx vitest run` with `DATABASE_URL`+`HR_TEST_DATABASE_URL` set | 4 files, 20 tests passed, 0 skipped |
| hr-service without the env var | `env -u HR_TEST_DATABASE_URL -u DATABASE_URL bunx vitest run` | 15 passed, **5 skipped** (the 5 `it.skipIf(!HR_TEST_DATABASE_URL)` tests) |

Not run (deliberately): `bun run build` for hr-business-logic/hr-service (CI step) because it writes `dist/` inside the repo (read-only rule); used `tsc --noEmit` instead. `bun run lint`, the bootstrap-SQL diff and legacy-upgrade replay steps of CI `backend` job were not run (not part of the test suite).
Side effect to know: vitest wrote `backend/coverage/` (git-ignored); I deleted it. DBs left behind: `gym_nexus_test_audit`, `hr_audit_test`.

CI mirror (VERIFIED, .github/workflows/ci.yml): job `backend` = lint, typecheck, typecheck:tests, db:push twice, `bunx vitest run`. CI does NOT collect coverage and has no threshold. Job `hr-service` = hr-business-logic build+vitest, then hr-service build/migrate/vitest with `HR_TEST_DATABASE_URL` set (so the 5 gated tests do run in CI). vitest config (backend/vitest.config.ts): `include: tests/**/*.test.ts`, `fileParallelism: false`, no excludes; `.skip/.only/.todo` count in backend/tests = 0 (grep).

## 2. Failures

None in the real-clock run: 1598/1598 passed twice.

Time-bomb found (simulated clock, VERIFIED by experiment): I preloaded a JS `Date` shifted to 2027-04-15 (`NODE_OPTIONS=--import .../fakedate.mjs`, DB `now()` unaffected) and re-ran the full suite: `Tests 19 failed | 1579 passed`. 13 failures are a genuine date bomb, the other 6 are probably artifacts of mixing a fake JS clock with real DB `now()` (UNVERIFIED which):
- Genuine (13): tests/contracts-transfer-renew-signature-real-db.test.ts. Default fixture `endDate: '2027-03-31'` (line 106-107, 206-207, 436, 464, 481, 513). The route refuses transfer when `original.endDate < today` (src/routes/contracts.ts:1044) and renew starts "today" for an expired contract (contracts.ts:1254). Every transfer test (lines 186, 232, 281, 336, 361, 378-396, 405, 417) and the 3 renew tests (435, 463, 471) fail once the real date passes 2027-03-31, i.e. in about 16 weeks.
- Probably artifacts (6): tests/member-reviews.test.ts (4, 24h edit window vs DB clock), tests/member-app-endpoints.test.ts:388 (cancel own booking), tests/war-room.test.ts:350 (contract-analytics). Treat as unconfirmed.
- Same family, not failing yet: tests/contracts-lifecycle-real-db.test.ts:54-55 defaults `endDate: '2026-12-31'` (22 days after run date); it passed under the 2027-04-15 clock, so no route depends on it; harmless but misleading. tests/contracts.test.ts:450-453, 721 and cross-tenant-404 use literal 2026-12-xx dates for rejection cases only (still reject regardless of date).

## 3. Coverage (v8, vitest 4.1.12, run 2; all src files are in the report)

Total: Stmts 74.14 / Branch 61.40 / Funcs 67.15 / Lines 75.56 (VERIFIED, cov2/coverage-summary.json).

Lines % per file (routes, services, middleware, cron, auth):

| File | L% | File | L% |
|---|---|---|---|
| cron/billing.ts | 100 (mock-only, see s6) | routes/hr-payroll.ts | 86.8 |
| cron/analytics.ts | 94.1 | routes/hr-performance.ts | 81.7 |
| cron/rfm.ts | 89.9 | routes/hr-requests.ts | 98.3 |
| cron/index.ts | 73.0 (uncovered 66-84 = `initCronJobs`/hourly cleanup) | routes/payments.ts | 80.0 (GET /export 322-401 untested) |
| **cron/contract-expiry.ts** | **56.7** (83-125 = 7/3/1-day notifications) | routes/payment-webhooks.ts | 100 (branch 95) |
| middleware/auth.ts | 92.1 | routes/member-auth.ts | 97.5 |
| middleware/member-auth.ts, coach-auth.ts, tenant-context.ts, api-logger.ts | 100 | routes/member-otp.ts | 99.0 |
| middleware/rate-limiter.ts | 95.7 | routes/member-oauth.ts | **64.8** |
| middleware/client-ip.ts | 95.8 | routes/member-check-in.ts | **77.8** |
| **middleware/csrf.ts** | **18.2** (dead code, see s6) | routes/member-* others | 93-100 |
| auth/lucia.ts | 100 | routes/coach-* | 90.9-100 |
| routes/contracts.ts | 90.0 | routes/check-ins.ts | 92.1 |
| routes/bookings.ts | 96.5 | routes/members.ts | 90.1 |
| routes/auth.ts | 90.2 | routes/users.ts | 92.7 |
| routes/war-room.ts | 93.0 | routes/reports.ts | 76.3 |
| routes/shift-schedules.ts | 88.9 | routes/leads.ts | 61.9 |
| routes/coupons.ts | 68.8 | routes/dashboard.ts | 45.3 |
| routes/tenant.ts | 49.4 | routes/admin-tenants.ts | 51.8 |
| routes/campaigns.ts | 31.9 | routes/files.ts | 29.0 |
| routes/notifications.ts | 15.1 | routes/issue-reports.ts | 20.0 |
| routes/branding.ts | 18.6 | routes/health.ts | 37.5 |
| routes/pdf.ts | 70.0 | | |
| services/payment.ts | 99.4 | services/booking.ts | 96.6 |
| services/checkin-qr.ts | 84.6 | services/member-jwt.ts / coach-jwt.ts | 100 |
| services/otp.ts | 96.9 | services/idempotency.ts, device-sessions.ts, contract-payment.ts | 100 |
| services/export.ts | 93.7 | services/auth-cache.ts | 87.0 |
| services/files.ts | 69.1 | services/pdf.ts | 52.2 |
| services/campaign-roi.ts | 56.9 | services/email.ts | 60.0 |
| **services/sms.ts** | **14.3** | **services/push.ts** | **8.7** |
| **services/line.ts** | **0** (no importer except the barrel `services/index.ts`, which nothing imports; grep) | | |

Uncovered ranges that matter: member-check-in.ts 138-151 (QR_EXPIRED, INVALID_QR), 195-219 (MEMBER_INACTIVE, BRANCH_NOT_FOUND, NO_ACTIVE_CONTRACT), **246-299 (COUNT_BASED NO_REMAINING_COUNTS, decrement, 201 success)**; member-oauth.ts 54-77, 426-522 (token exchange/provider branches), 634-648, 708-761 (unlink); contracts.ts 322-391 (the `/export` body, signature edge cases); admin-tenants.ts 225-342.

## 4. Route/service-to-test map

How derived: for each route file, mount prefix from src/app.ts, then grep of that prefix in tests/*.test.ts, plus coverage and reading. "Real" = real Postgres through `app.request` (no `vi.mock` of `src/db`). Only 6 test files mock the DB module (billing-cron, rfm-analytics-cron, payment-service, payment-webhook-routes, payment-routes, dashboard-sms-coverage per `vi.mock` grep); every other file hits the real DB. No test uses a real HTTP socket; all use Hono `app.request`.

### Admin (staff, Lucia)
| Route file | Tests | Kind |
|---|---|---|
| auth | auth, staff-auth-extended, role-permissions, permission-escalation | real |
| users, employees, job-titles, branches | users, employees, job-titles, branches, role-permissions, cross-tenant-404 | real |
| members, membership-plans | members, membership-plans, cross-tenant-404 | real |
| contracts | contracts, contracts-lifecycle-real-db, contracts-transfer-renew-signature-real-db, cross-tenant-404 | real |
| contract-logs | contract-logs | real |
| bookings, classes, check-ins | bookings, classes, check-ins, checkin-qr, cross-tenant-404 | real |
| payments | payments-real-db (real), payment-routes (mocked DB) | both |
| payment-webhooks | payments-real-db (real, Stripe only), payment-webhook-routes (mocked DB+gateway verify) | both |
| coupons, leads, campaigns | coupons, leads-convert, patch-keeps-unsent-fields, redesign-data | real; campaigns/leads/coupons thin (32/62/69% lines) |
| dashboard, reports, war-room (3 admin mounts) | dashboard, dashboard-sms-coverage (mocked), reports, war-room, revenue-targets | real |
| files, pdf | tenant-isolation-files-pdf-checkins, contracts-transfer-... (signature) | real, thin (29%/70%) |
| tenant, admin-tenants | tenant-routes, admin-tenants, tenant-suspension | real, 49%/52% |
| **notifications (staff)** | none (only `/api/member/notifications` is tested) | **no test** (15%) |
| **issue-reports** | none (member-issues covers the member side only) | **no test** (20%) |
| **branding (public)** | none | **no test** (19%) |
| **health** | none (CI curls `/health` in the docker job only) | **no test** (37%) |

### HR
| Route file | Tests | Kind |
|---|---|---|
| attendances, shift-schedules (+employee_shifts), hr-payroll, hr-performance, hr-requests | hr-attendance-shifts, hr-perf-coupon-gaps, hr-requests, hr-tenant-scope | real; payroll branch 56%, performance branch 56% |
| hr-service (separate service) | 4 files / 20 tests: sync.ts, EmployeeRepository, leave-concurrency, ownership (mocks repos + business logic) | real DB for 5, mocked for ownership; AttendanceController, ShiftRepository, auth middleware, errorHandler have no test file (INFERRED from file list) |
| hr-business-logic | calculations only (leaveBalance, lateMinutes, workHours) | pure unit; `services/AttendanceService.ts`, `LeaveApprovalService.ts`, `validators/` have no test (INFERRED from find) |

### Member (X-Member-Token)
| Route file | Tests | Kind |
|---|---|---|
| member-auth, member-otp, member-oauth | member-auth-routes, member-email-login-scope, member-email-case, member-login-rate-limit, member-otp-routes, member-otp-sms, member-complete-profile, member-oauth-state, member-jwt, middleware-auth | real; OAuth 65% (provider exchange, unlink untested) |
| member-profile, member-goals, member-measurements, member-workouts, member-fitness, member-reviews, member-notifications, member-issues, member-push, member-payments, member-contracts, member-classes, member-bookings | one file each (member-*.test.ts, member-app-endpoints, redesign-data) | real; member-push mocks the push service (push.ts 9%) |
| member-check-in | check-ins, checkin-qr, member-contracts-checkins, tenant-suspension | real; `/qr` self check-in success path uncovered |

### Coach (X-Coach-Token)
coach-auth (coach-auth, coach-jwt), coach-classes (+coach-profile, coach-schedule via coach-classes), coach-students, coach-lesson-plans, coach-teaching-materials: one file each, all real DB, 91-100% lines. Strongest area per line coverage.

### Shared/services
| Service | Tests | Kind |
|---|---|---|
| payment.ts | payment-service (88 tests): DB module mocked, `fetch` mocked, HMAC verification real | mixed; see s6 (createPayment/processRefund have no route caller) |
| booking.ts, checkin-qr.ts, otp.ts, idempotency.ts, device-sessions.ts, member-jwt.ts, coach-jwt.ts, export.ts | via routes + dedicated unit files | real |
| email.ts, sms.ts, push.ts, pdf.ts, files.ts, campaign-roi.ts | spies/mocks at the service boundary only (member-otp-sms spies `smsService`) | provider HTTP code untested |
| line.ts | none | dead code |
| cron/* | cron-real-db (real: runAsLeader, rfm, contract expiry, analytics), billing-cron (mocked), rfm-analytics-cron (mocked) | see s5 |

## 5. Critical-rule verification

| Rule | Covering test (file:line) | Catches a regression? | Gap |
|---|---|---|---|
| DRAFT->ACTIVE, needs signature, only from DRAFT | contracts.test.ts:280, 318, 340; contracts-lifecycle-real-db.test.ts:300 (activate vs concurrent cancel) | Yes. Real DB, asserts persisted status. | none material |
| ACTIVE->PAUSED extends end_date by pause length; keeps originalEndDate | contracts.test.ts:363 (exact +7 days, originalEndDate); :449-468 (4 invalid ranges, DB unchanged); lifecycle:310 (concurrent extend) | Yes | Only DRAFT is tried as "non-ACTIVE" at :471; no PAUSED->pause, EXPIRED/CANCELLED->pause case |
| PAUSED->ACTIVE resume | contracts.test.ts:526; lifecycle:322 (one RESUME log) | Yes | non-PAUSED reject only ACTIVE (:584) |
| Early resume shortens extension | transfer-file:517 (10 -> 3 days), :532, :540 (accumulates), :552, :560 | Yes, exact dates asserted | time bomb after 2027-03-31 is not affecting these (relative offsets) |
| Cancel (refund bounded, atomic) | lifecycle:115, 138, 170, 186 (rollback), 203 (CANCELLED/EXPIRED refused), 213 | Yes, incl. transaction rollback | TRANSFERRED->cancel not tested |
| Extend | lifecycle:239, 261, 269 | Yes | none |
| Transfer (TRANSFERRED original, new contract, logs, fee, bookings cancelled/waitlist promoted, role gate, rollback) | transfer-file:186, 232, 281, 336, 361, 370, 378-396, 398, 405, 417 | Yes, strongest tests in the repo | **13 of these fail after 2027-03-31** (s2) |
| Renew (price, start date, DRAFT, 409 duplicate, inactive plan) | transfer-file:435, 463, 471, 480, 488, 494 | Yes | same date bomb for 435/463/471 |
| ->EXPIRED by cron, member status only drops when no other ACTIVE/PAUSED contract | cron-real-db.test.ts:103 (Taiwan day boundary, one EXPIRE log, idempotent re-run), :~120 `it.each` second-contract/BANNED | Yes | 7/3/1-day expiry notifications + email + dedup (contract-expiry.ts:83-125) never executed; `emailService.sendContractExpiry` never asserted |
| COUNT_BASED decrement at staff check-in | check-ins.test.ts:226 (10->9, same-day repeat no second deduction), :238 (concurrent), :250 (last credit vs booking), :268, :298 (TIME_BASED untouched), :317 (0 left rejected), :305, :326 | Yes | none for staff path |
| COUNT_BASED decrement at **member self check-in** `POST /api/member/check-in/qr` | only check-ins.test.ts:238-248 as a loser in a race (`[200,200,201]` accepts any winner) | **No.** Lines member-check-in.ts:246-299 (no-credits 400, decrement, 201) are never executed in either coverage run. | P0 |
| Check-in QR validity (signed token: tamper, swap member, expired, other tenant, replay, retry after refusal) | checkin-qr.test.ts:148, 159, 172, 179, 191, 201, 208, 219, 230; secret hardening :251-269 | Yes, strong | The unsigned self-service `/qr` route (`{m, t}` client-supplied timestamp, member-check-in.ts:134-151) has no QR_EXPIRED / INVALID_QR test |
| Webhook signature (Stripe/ECPay/LINE Pay) | payment-service.test.ts:214-310 (Stripe incl. 300s replay window, rotation), :334-405 (ECPay MAC, tampered amount), :414-443 (LINE Pay) all real HMAC | Yes | route-level tests mock `verify*` (payment-webhook-routes.test.ts:12-20), but real-db :383 goes through the full app |
| Webhook idempotency | payments-real-db.test.ts:188 (3 concurrent + replay + different txn id, one payment, paidAmount once); payment-webhook-routes.test.ts:1135-1205 (mock) | Yes for Stripe | ECPay and LINE Pay idempotency only in mocked-DB tests (payment-webhook-routes.test.ts:1191); no real-DB ECPay/LINE Pay test |
| Webhook amount verification | payments-real-db.test.ts:218 (4999.99 vs 5000 -> unprocessed, contract untouched), :233 (partial -> PARTIAL, no activation); mocks: payment-webhook-routes.test.ts:591 (ECPay TradeAmt), :752 (LINE Pay), :978/987 (Stripe, missing amount fails closed) | Yes (Stripe real); ECPay/LINE mock-only | currency mismatch not tested (INFERRED) |
| Webhook never reactivates non-DRAFT | payments-real-db.test.ts:208 | Yes | none |
| Booking capacity / waitlist | bookings.test.ts:160 (WAITLIST when full), :214 (last seat, concurrent), :233 (last credit once + release on cancel), :257 (waitlist credit), :346, :496 (cancel promotes next eligible), :924-1111 (override rules) | Yes, real DB with races | none material |
| Attend deduct / refund | bookings.test.ts:642, 733, 847 | Yes | none |
| Tenant isolation (staff) | cross-tenant-404.test.ts:70 (24 probes, same body as random id), :139; per-resource tests (branches.test.ts:262-290, contracts.test.ts:688-735, coupons.test.ts:165-175) | Yes for listed resources | not probed: leads, campaigns, coupons write paths, notifications (untested route), payments POST, reports, HR routes beyond hr-tenant-scope |
| Tenant isolation (member, coach) | member-contracts-checkins.test.ts:104, 137, 173; coach-lesson-plans.test.ts:212-218, 537; member-email-login-scope (tenant-scoped login) | Yes | member-goals/measurements/workouts have 2-4 tenant mentions each (INFERRED thin) |
| Branch (intra-tenant) isolation | none found (grep: `TEST_BRANCH_B` is a tenant-B branch) | n/a | staff are tenant-wide by design? untested either way (INFERRED) |
| Tenant suspension | tenant-suspension.test.ts:34, 51 | Yes | none |
| Staff auth (login, bad creds, logout invalidates, me, change-password, refresh) | auth.test.ts:24-190 (logout then /me 401 at :186-195), staff-auth-extended.test.ts:72-158 | Yes | no route-level test of the 5/15min login limiter (`authRateLimiter`, src/routes/auth.ts:71): limits relax under NODE_ENV=test (rate-limiter.ts:70) and rate-limiter.test.ts uses a synthetic app (:30). Staff lockout untested |
| Member auth (JWT) | member-jwt.test.ts:68-160 (tamper, expiry, wrong secret, coach token), member-auth-routes.test.ts:505 (lockout after 5, even right password), :603 (logout revokes device family), middleware-auth.test.ts (synthetic Hono apps) | Yes | middleware-auth tests are tiny-app tests, fine for contract, no revocation path |
| Coach auth | coach-auth.test.ts:77-440 (login, refresh, reuse revokes family :425, change password, cross-token), coach-jwt.test.ts:120-194 | Yes | none |
| OTP | member-otp-sms.test.ts:121 (never logs code, :143 503, :159 no enumeration), member-complete-profile.test.ts:118-178 (MAX_ATTEMPTS), member-otp-routes.test.ts:218 (IP cap 429) | Yes | wrong code on `/verify` only asserts 400 (member-otp-routes.test.ts:257-283); SMS provider (sms.ts, 14%) never exercised, tests spy on `smsService` |
| OAuth | member-oauth-state.test.ts:64-170 (state: foreign member, wrong provider, reuse, expiry, concurrent callback) | Yes for state/CSRF | provider token exchange, profile-merge, duplicate-email linking, unlink (member-oauth.ts 426-522, 708-761) untested |
| Cron: billing | billing-cron.test.ts:138, 162, 190 | **Weak.** `src/db` and all of `drizzle-orm` are mocked (lines 35, 62); rows come from a positional queue (`dbResults.push`), so the `status='active'`/`lte(currentPeriodEnd, today)` filters, the transaction, and duplicate-invoice protection (`invoiceNumber` uniqueness) are not tested. A wrong WHERE clause would still pass. | P1 |
| Cron: analytics | cron-real-db.test.ts:141 (INCOME snapshot), rfm-analytics-cron.test.ts:124 (SQL shape) | Yes for revenue; second is a SQL-text assertion | idempotent re-run not tested |
| Cron: RFM | cron-real-db.test.ts:92 (real), rfm-analytics-cron.test.ts:55-116 (mocked batching) | Partly (real test only checks it runs and rewrites tags) | segment thresholds only in the mocked test |
| Cron: leader lock | cron-real-db.test.ts:34, 57 | Yes | none |
| Cron: hourly cleanup (sessions, OTP, idempotency) | none (cron/index.ts 66-84) | n/a | untested |

## 6. Weak / stale / suspicious tests

Counts: 1406 `it(` blocks found by regex (1598 reported by vitest after `.each` expansion); 0 with no `expect`; 249 "status-only" tests (single assertion on `res.status`, no body/DB read) per scratch script weak.txt, nearly all rejection cases (401/404/400). Acceptable for guards, but several write-rejection tests do not verify nothing changed.

Stale / unreachable-code tests
- tests/payment-service.test.ts:456-1360 (about 40 of 88 tests: `createPayment`, `getPaymentStatus`, `processRefund`, Stripe/ECPay/LINE Pay checkout creation). No route in src calls `createPayment`/`processRefund`/`getPaymentStatus` (grep: only `services/index.ts` barrel re-exports and `payment-webhooks.ts` using `isGatewayEnabled`). They test code that is unreachable from the API; PENDING checkout rows are inserted directly by tests (payments-real-db.test.ts `createCheckoutPayment`). Either the checkout-initiation route is missing (feature gap) or the code is dead.
- src/middleware/csrf.ts (18% lines) is exported from middleware/index.ts but `csrfProtection`/`extraSecurityHeaders` are not mounted anywhere (grep src: only the string `X-CSRF-Token` in app.ts CORS list at :150; cors.test.ts:45 asserts that header name only). No test, and the protection described in its header is not active. (INFERRED that this is unintended.)
- src/services/line.ts (809 lines, 0%) has no importer other than the unused barrel.

Over-mocked / cannot fail for the right reason
- tests/billing-cron.test.ts:35-79 mocks `src/db/index.js` and `drizzle-orm` wholesale, assertions are `chainFns.values toHaveBeenCalledWith(...)`; 100% line coverage is meaningless here.
- tests/payment-webhook-routes.test.ts (62 tests, 27 mock refs): mocks DB and gateway verification. Lines 281-325 (`payment_intent.succeeded/failed`, unknown event) assert only `status 200` with no effect check, so they would pass if the handler did nothing. The real-DB twin (payments-real-db.test.ts) covers the important paths for Stripe only.
- tests/dashboard-sms-coverage.test.ts: 6 tests, 9 expects, mocks sms service; checks route plumbing only.
- tests/member-push.test.ts mocks push service (push.ts 9%): VAPID/web-push delivery untested.
- tests/rfm-analytics-cron.test.ts:124 asserts the generated SQL shape ("sargable half-open range"), a text assertion not a behaviour assertion.

Tautological / trivially true
- tests/coach-classes.test.ts:178 `expect(week_class_count).toBeGreaterThanOrEqual(0)` is always true for a count.
- tests/member-jwt.test.ts:48 / coach-jwt.test.ts:46 assert the constant `expiresIn` equals 3600/86400 (config echo).
- tests/middleware-auth.test.ts builds throwaway Hono apps around the middleware: good contract tests, but they do not prove the real routes are wrapped (route-level 401s in other files do).

Order/shared-state risks (INFERRED from reading helpers.ts and files)
- Fixed UUID fixtures (`TEST_*_ID` in tests/helpers.ts:9-49) are created/removed per file with `fileParallelism: false`; the suite cannot run in parallel, and member-auth-routes.test.ts:506 explicitly resets counters "left behind by earlier tests". Two consecutive full runs were green, so no observed flake.
- Concurrency tests (check-ins.test.ts:238, bookings.test.ts:214) assert order-independent outcomes (`sort()`), so they are not flaky, but the winner is unspecified (hence the member `/qr` gap above).

Env-gated: only hr-service's 5 `skipIf(!HR_TEST_DATABASE_URL)` tests (leave-concurrency.test.ts:5, EmployeeRepository.test.ts:4, sync.test.ts:56, 78, 95). They run in CI (env set), skip silently locally. No backend test is env-gated; `tests/setup.ts` deliberately has no DB flag.

## 7. Prioritised missing tests

P0 (money / integrity / security)
1. Member self check-in `POST /api/member/check-in/qr` success: COUNT_BASED contract with 3 credits -> 201, `remainingCounts` 2, one check-in row `QR_CODE`; repeat same day -> 200 `alreadyCheckedIn`, still 2; contract with 0 (or all reserved by bookings) -> 400 `NO_REMAINING_COUNTS`, no row. (member-check-in.ts:246-299 uncovered.)
2. Same route validation: `qrPayload.t` older than 30 s and in the future -> 400 `QR_EXPIRED`; `m` != caller's memberCode -> 400 `INVALID_QR`; suspended member -> 403 `MEMBER_INACTIVE`; no active contract -> 400 `NO_ACTIVE_CONTRACT`; unknown branch -> 404; foreign-tenant branch -> 404. Decide whether the unsigned `{m,t}` payload with client-chosen `t` should exist at all (it makes the 30 s check unenforceable).
3. Fix the date bomb: make transfer-file fixtures relative to today (`addDays(today(), 120)`) instead of `'2027-03-31'`; add a guard test that runs with `vi.setSystemTime` far in the future.
4. Real-DB ECPay webhook: signed with real CheckMacValue, TradeAmt < due -> contract untouched; duplicate delivery x3 concurrently -> one effect, response `1|OK`. Same for LINE Pay `/linepay/confirm` (stub only the outbound confirm call).
5. Staff login brute force: with the limiter un-relaxed (production env), 6th `/api/auth/login` from one IP -> 429; and per-account behaviour. (src/routes/auth.ts:71; relaxation at rate-limiter.ts:70 hides it from the suite.)
6. Billing cron on a real DB: active sub with `currentPeriodEnd <= today` produces exactly one invoice `INV-<sub>-<periodStart>`, advances the period; run twice -> still one invoice (unique `invoiceNumber`); cancelled/paused sub and future `currentPeriodEnd` -> no invoice; failure inside the transaction leaves the period unchanged.
7. Staff `notifications` routes (list, read, read-all, delete, unread count): another tenant's notification -> 404, `read-all` only affects own tenant/branch rows. Untested at 15% lines with tenant filtering logic (15 `tenantId` references).

P1
8. Contract-expiry notifications: ACTIVE contracts ending in 7, 3, 1 days each create exactly one `expiring_Nd` notification, member with email gets `emailService.sendContractExpiry` once, second run creates none, contract of another tenant/branch not mixed up.
9. State matrix: for each of PAUSED, EXPIRED, CANCELLED, TRANSFERRED, DRAFT assert `pause`, `extend`, `cancel`, `transfer`, `resume`, `activate` return 400 and leave row and logs unchanged (today only some pairs are covered, e.g. pause only from DRAFT, contracts.test.ts:471).
10. `issue-reports` PATCH: staff role -> 403, manager of another tenant -> 404, valid status change persists. `branding` public GET returns only whitelisted fields for a tenant slug; unknown slug -> 404. `health`/`ready`/`live`: DB down -> `/ready` 503.
11. OAuth: Google/LINE/Apple callback with stubbed provider: new member created in right tenant, existing email links, email already linked to another member -> refusal, unlink last login method refused (member-oauth.ts 426-522, 708-761).
12. `GET /api/payments/export` and `GET /api/contracts/export`: CSV only contains caller tenant rows, formula-injection cells prefixed, invalid date -> 400.
13. Tenant-isolation probes for leads, campaigns, coupons (write paths), reports, payroll/performance by id, file download/delete: extend the `probes` table in cross-tenant-404.test.ts:37.
14. Stripe webhook currency mismatch and `amount_total` correct but contract `totalAmount` changed between checkout creation and webhook.
15. Hourly cleanup (`runHourlyCleanup`): expired sessions and OTPs older than 24 h removed, fresh ones kept.

P2
16. SMS provider adapter (sms.ts 14%): request shape, error mapping, `normalizePhoneNumber`, with a stubbed `fetch`.
17. Push service (push.ts 9%): subscription gone (410) removes the row.
18. hr-service: AttendanceController (late minutes persisted), auth middleware (bad/missing token), errorHandler; hr-business-logic `AttendanceService`, `LeaveApprovalService`, `validators/` (currently only 3 calculation files tested).
19. Delete or wire up dead code with tests: `middleware/csrf.ts`, `services/line.ts`, `createPayment`/`processRefund`/`getPaymentStatus`; if kept, say why. Add a CI coverage threshold (CI currently collects none).
20. Replace status-only rejection tests that mutate (e.g. branches.test.ts:262-290) with a "row unchanged" assertion, or rely on cross-tenant-404.test.ts:139 explicitly.

## 8. Could not do / caveats
- Did not run lint, the bootstrap SQL diff, or the legacy-upgrade replay from the CI `backend` job, nor `bun run build` (writes `dist/`).
- Fake-clock experiment mixes JS clock with real DB `now()`; only the 13 transfer/renew failures are attributed to a real date bomb.
- Route "kind" classification is by grep of mount prefix and `vi.mock('../src/db')`, not exhaustive per endpoint; per-endpoint gaps beyond those cited are INFERRED from coverage only.
- No frontend/E2E tests were examined (out of scope).
