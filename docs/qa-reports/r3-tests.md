# R3 audit: test suite and CI (Gym Nexus)

Auditor: r3-tests. Code under test: snapshot `scratchpad/snapshot/gym`, run from APFS clones in `scratchpad/r3-tests/gym` (CI replay) and `r3-tests/mut/gym` and `r3-tests/mut2/gym` (mutants). I did not edit any snapshot source file.
Databases: `gym_nexus_r3_tests` and `hr_r3_tests` only (Postgres container `backend-database-1`). Logs: `scratchpad/r3-tests/logs/`. Mutant diffs and output: `logs/mut/<name>.log`. Scripts: `r3-tests/*.sh`.
The `member-app-qa` and `coach-app-qa` copies made by the PWA auditor are excluded from every frontend number. My CI clone has only the 3 real apps. I deleted the two copies from my own mutation clone.

## 1. CI replay (`.github/workflows/ci.yml`): results and verdict per job

| CI step | Result (REPRODUCED unless noted) |
|---|---|
| backend `bun install --frozen-lockfile` (also frontend, hr-service, hr-business-logic) | no lockfile changes |
| backend bootstrap check: `db:bootstrap-sql` diffed with `drizzle/schema/init.sql` | identical (diff exit 0) |
| backend SQL bootstrap + legacy upgrade replay (0000+0003 → preflight must fail → 0004 → 0004–0011 run twice → asserts) | all asserts pass (`logs/be-replay.log`). Two databases are replaced by one (`gym_nexus_r3_tests`), dropped and recreated between phases |
| backend `lint` / `typecheck` / `typecheck:tests` | exit 0 / 0 / 0 |
| `db:push` twice; the second must print "No changes detected" | OK on 4 separate fresh databases |
| backend `bunx vitest run --coverage` | **78 files, 1598/1598 passed.** Coverage 76.95 / 65.65 / 70.47 / 78.79 against thresholds 74 / 61 / 67 / 75 |
| frontend `lint` | exit 0 (the B1 lint error is fixed) |
| frontend `nuxi typecheck` ×3 | 0 `error TS` in each app. Each log shows a harmless `vue-router/volar/sfc-route-blocks` plugin-resolve warning |
| frontend `bunx vitest run --coverage` | **111 files, 1826/1826 passed.** Coverage 42.05 / 30.18 / 35.31 / 43.16 against thresholds 40 / 29 / 34 / 41. The coverage step reports 4 `.vue` files it cannot parse (member `contracts.vue`, `bookings.vue`, `profile/checkins/index.vue`, coach `students/[id].vue`, "Unexpected JSX expression"). It drops them from coverage, which is noise, not a failure |
| frontend `bun run build` | all 3 apps "Build complete", exit 0 |
| hr-business-logic build + vitest | 49/49 |
| hr-service legacy balance replay | asserts pass |
| hr-service build, `migrate:up`, vitest | **21/21** |
| e2e (PR only): counter spec `16-reception-checkin-flow` (3 tests) + `17-revenue-lifecycle` (1 test) | **4/4 passed, twice.** My own stack: seeded `hr_r3_tests`, backend :8300, admin-web dev :8301, MinIO 127.0.0.1:8309 as in CI. I did not run the full e2e matrix (other specs, member/coach projects, WebKit, offline production build) |
| docker job | NOT RUN (image builds) |

**Verdict per job:** backend **GREEN**, frontend **GREEN**, hr-service **GREEN**. e2e: for the 4 target specs only, GREEN; the rest of the matrix was not run. docker: unknown.
**Failures:** none. No test, type error or lint error fails on the real clock.

## 2. Migrations 0011 / 0012 / 0013
How they are applied: by hand with `psql -f`, in the order given in `docs/deployment-runbook.md:318-331`. There is no runner and no journal. The runbook lists 0011 and 0012 and explains how to resolve 0011 conflicts (:174, :328). **The runbook never mentions 0013.** A later `db:push` would add its two nullable columns anyway, so nothing breaks. **CI replays only 0011.** The loop is `000[4-9]_*.sql 001[01]_*.sql`, so 0012 and 0013 are never run. On the CI legacy chain, **0012 fails** with `ERROR: relation "sms_logs" does not exist`. That chain does not create every table, so a real deployment that used `db:push` is not affected. It still means CI cannot add 0012 to the loop as it stands. SEEN ONCE (`logs/be-replay.log`, my manual run).

Scratch tests in `hr_r3_tests`, built from HEAD (before the change) with `git show HEAD:drizzle/schema/init.sql` (`r3-tests/mig/run-mig.sh`, `mig/run-mig.log`):
- **0011, clean data:** applies, and a re-run is a no-op (NOTICE skip). `0912-345-678` becomes `0912345678`, `+886-922-111-222` becomes `0922111222`, `(02) 2345-6789` becomes `0223456789`. **The stored `phone` value is rewritten to the normalised form**, so the original formatting is lost (intended). Empty and blank phones get `normalized_phone` NULL, and 2 or more empty phones in one tenant are accepted, before and after the migration. The same phone in two tenants is accepted. After the migration, inserting `+886912345678` in the same tenant fails on `members_tenant_normalized_phone_uidx`.
- **0011, duplicates in one tenant** (`0912-345-678`, `0912 345 678`, `+886912345678`, plus `0933111222` / `+886 933 111 222`; the same number in tenant B): `ERROR: Resolve duplicate member phones before retrying migration. Conflicting member codes: M100, M101, M102; M200, M201`, psql exit 3. The member-data md5, the column count (0) and the index count (0) are **identical before and after**, so it rolled back cleanly. The tenant-B row was not reported.
- The SQL regex (`drizzle/migrations/0011…sql:3`) matches `normalizeMemberPhone` (`backend/src/utils/phone.ts:3`) and the Drizzle generated column (`schema.ts:208`). `tenant_id` is NOT NULL, so there is no NULL-tenant gap.
- **0012:** sets `member_social_accounts.access_token`, `refresh_token` and `token_expires_at` to NULL, replaces `sms_logs.phone_number` with `'[redacted]'`, and replaces raw phone `otp_send_logs.identifier` values (already-hashed 64-hex values and emails are kept). Idempotent. **Irreversible** (no backup or down step). Is runtime data lost? No reader is left: `grep` finds no use of `accessToken`/`refreshToken` on social accounts in `backend/src` (no revoke on unlink, no provider refresh), so nothing that needs them breaks (CODE-READ). The cost is that SMS logs lose the destination number (member_id stays). The runbook does not tell operators to take a backup before 0012 in particular (the general backup step exists).
- **0013:** two `ADD COLUMN IF NOT EXISTS`. Idempotent.
- **Drift:** HEAD schema + 0011 + 0012 + 0013 against a fresh `db:push`, compared with `pg_dump --schema-only` and sorted. Only column order differs (`normalized_phone` and `tenant_id` positions), plus the `uuid-ossp` extension, which init.sql creates and push does not. **`db:push` on the migrated database reports "No changes detected".** No functional drift.

## 3. Mutation table (each run: fresh database, `db:push`, full backend suite; frontend full suite where relevant)
A control run with no change was green (1598/1598). "Caught" means an assertion failed, unless the row says otherwise.

| # | Mutation | Caught by |
|---|---|---|
| 23 | FE `useGoals.ts` createGoal `targetDate`→`dueDate` | `useGoals.test.ts:361` |
| 23 | FE `useGoals.ts` `notes`→`note` | `useGoals.test.ts:361` |
| 23 | FE `coach-app/types/coach.ts` `class_name`→`className` | **No test.** Vitest 1826 pass. Caught only by coach-app `nuxi typecheck` (7 `error TS`), which also fails CI |
| 23 | FE `usePayments.ts` `paymentMethod`→`method` | `usePayments.test.ts:210,231` |
| 23 | FE `useContracts.ts` body `planId`→`plan_id` | `useContracts.test.ts:250` |
| 23 | FE `useCheckin.ts` manual `memberId`→`member_id` | `useCheckin.test.ts:82` |
| 23 | FE `useCheckin.ts` QR `qrToken`→`token` | `useCheckin.test.ts:172,188` |
| 23 | BE contract `createGoalSchema.targetDate`→`dueDate` | FE `useGoals.test.ts:370` (plus backend tsc, 1 error). Backend `member-goals.test.ts` stays green |
| 23 | BE contract `createGoalSchema.notes`→`note` | FE `useGoals.test.ts:370` + backend member-goals 1 failure |
| 23 | BE contract `coach-session.ts class_name`→`className` | FE `useCoachClasses.test.ts:16`: the fixture parse throws while the file loads, so the file fails rather than an assertion (plus tsc, 2 errors) |
| 23 | BE route `coach-classes.ts:241` `class_name`→`session_name` (written to pass tsc) | `coach-classes.test.ts` "lists only the coach's sessions" |
| 23 | BE `createPaymentSchema.paymentMethod`→`method` | FE `usePayments.test.ts` + `payment-routes`/`payments-real-db` (23 failures) |
| 23 | BE `createContractSchema.planId`→`plan_id` | FE `useContracts.test.ts:250` + `contracts.test.ts` (19 failures) |
| 23 | BE `createCheckInSchema.memberId`→`member_id` | FE `useCheckin.test.ts` + `check-ins.test.ts` (11 failures) |
| 23 | BE `createCheckInSchema.qrToken`→`token` | FE `useCheckin.test.ts` + `checkin-qr`/`check-ins` (10 failures) |
| 27 | Expiry window `IN (30,14,7)`→`BETWEEN 7 AND 30` | `cron-real-db.test.ts:51` (the length check at the 8-day boundary) |
| 27 | Expiry window →`IN (31,30,14,7,6)` | `cron-real-db.test.ts:51` |
| 27 | Billing: remove `db.transaction` (IIFE on `db`) | `billing-cron.test.ts:119` (the rollback test). Survived in audit-p2, now caught |
| 27 | Billing: drop the tenant filter on the usage branch query | `billing-cron.test.ts:63` (×4) |
| 27 | Billing: invoice written with the wrong tenant | `billing-cron.test.ts:119` |
| 27 | ECPay amount check off | `payment-webhook-routes.test.ts:603`, `payments-real-db.test.ts:224` |
| 27 | LINE Pay amount check off | `payment-webhook-routes.test.ts:765`, `payments-real-db.test.ts:282` |
| 27 | Webhook idempotency guard off | `payment-webhook-routes.test.ts:1145-1187` |
| 27 | Webhook `FOR UPDATE` lock removed | `payment-webhook-routes.test.ts:1143-1186` |
| sec | Branch scope removed from all of `routes/members.ts` (`getStaffBranchIds` returns every tenant branch) | `war-room.test.ts:204,441,452`. Leftover rows also broke fixtures in later files |
| sec | Branch scope removed from all of `routes/hr-payroll.ts` | **NOT CAUGHT** (1598/1598) |
| sec | Branch scope removed from all of `routes/payments.ts` | `war-room.test.ts:482` |
| sec | Salary redaction removed (`canSeeSalary` returns `true`) | **NOT CAUGHT** (1598/1598) |
| sec | Overpayment pre-check removed | `payment-routes.test.ts:668` (mocked DB only). The real-DB test still passes because the post-recalculation guard catches it |
| sec | Both overpayment checks removed | + `payments-real-db.test.ts:162` (concurrent `[201,201]`) |
| sec | Payment on a non-ACTIVE (incl. CANCELLED) contract allowed | `payments-real-db.test.ts:156` |
| sec | CSRF/Origin middleware disabled | `cors.test.ts:125` (×3) |
| sec | Push allow-list `=== fcm.googleapis.com` → `endsWith('googleapis.com')` | **NOT CAUGHT** |
| sec | Push allow-list `.push.apple.com` → `endsWith('apple.com')` | **NOT CAUGHT** |
| sec | ECPay `%20`→`+` encoding reverted | `payment-service.test.ts:294` (official vector), `payments-real-db.test.ts:223` |
| sec | Payroll editable while APPROVED (both the pre-check and the atomic WHERE) | `hr-perf-coupon-gaps.test.ts:172` |
| sec | Punch attendance for another employee | `hr-attendance-shifts.test.ts:150,170,182` |
| sec | Check out another employee's record | `hr-attendance-shifts.test.ts:153,170` |
| sec | `phoneTakenByOther` without normalisation | **NOT CAUGHT**. Probably equivalent: the input is already normalised by `contactPhoneSchema` and the DB unique index backs it up |
| sec | `normalizeMemberPhone` without the `+886` → `0` rule | `members.test.ts:146`, `member-auth-routes.test.ts:329`, `coach-students.test.ts:166`, `rate-limiter.test.ts:178` |

Gaps that matter: (1) no test checks payroll branch isolation (A1 claims "tests exist per module"). (2) No test checks that a role without the right gets `basicSalary` = null/absent (A2). (3) The push allow-list tests use only exact-host bypasses; a looser suffix match goes unnoticed (A10, S3/S4 risk).

## 4. Date / time zone
- Frontend: with the JS clock at 2030-01-01, 1826/1826 pass. The 2027-11 date bomb in `[contractId].test.ts` reported in audit-p2 is fixed: dates are now relative to today. `TZ=America/Los_Angeles` and `TZ=UTC` also give 1826/1826, **but `frontend/vitest.config.ts:8` sets `process.env.TZ='Asia/Taipei'`**, so the TZ runs test nothing. Browser time-zone behaviour is covered only by tests that build their own instants (for example `useAttendance.test.ts`, "UTC browser after midnight").
- Backend: `TZ=America/Los_Angeles` gives 1598/1598 and `TZ=UTC` gives 1598/1598. With the JS clock at 2030 (`fakedate.mjs`, which shifts only the JS `Date`; Postgres `now()` stays real), **9 tests fail in 5 files**: `cron-real-db:51,98`, `member-reviews:344,401,435,478`, `war-room:381`, `member-app-endpoints:388`, `contracts-transfer-renew-signature-real-db:347`. Every one compares a JS date with a value written or read using DB `now()` (`created_at` defaults, `now() AT TIME ZONE` in SQL), so they are artefacts of a split clock (CODE-READ classification). audit-p2 saw 7 of this kind. I could not move the database clock (shared container, no libfaketime), so the claim "passes at year 2030" is **not verified** for the backend.
- Hard-coded future dates in the test trees: 46 literals (`logs/future-dates.txt`). Most are 2099. Literals that will pass in the near future: 2027 dates in `contracts-lifecycle-real-db` (fixed arithmetic, harmless), `contracts.test.ts:109` (`startDate '2027-01-01'`, still passed under 2030), and FE fixture dates for 2027 (`useCheckin`, `useContracts`, `useGoals`). These still pass under 2030. `hr-requests` uses 2032, which is deliberate (Taiwan Monday). No live bomb was found up to 2030.

## 5. Test quality (sample of 18 changed or new files)

| File | Verdict | Why |
|---|---|---|
| backend `payments-real-db.test.ts` | strong | real PG: concurrency, underpayment, duplicate delivery, DB-state assertions |
| backend `billing-cron.test.ts` | strong | real PG, a constraint injected to force the rollback, per-tenant checks |
| backend `cron-real-db.test.ts` | strong | boundary days 30/14/8/6/7/3/1, send-count asserts, opt-out |
| backend `payment-service.test.ts` | strong | ECPay official callback vector (see below) and a tamper case. −1 test (dead code removed, justified) |
| backend `cors.test.ts` | strong | route-level CSRF test, allowed origin vs missing/null/foreign origin |
| backend `rate-limiter.test.ts` | strong | separate budgets; account budget shared across IPs and `+886` variants |
| backend `member-push.test.ts` | strong (gap) | rejects IP, IPv6, suffix, http and port forms, and skips stored bad rows. No looser-suffix case |
| backend `member-oauth-state.test.ts` | strong | PKCE, nonce, Apple signature/issuer/audience/nonce/expiry, tokens not stored |
| backend `sms-timeout.test.ts` | strong | a fake hanging gateway, asserts the abort and the 10 s deadline |
| backend `war-room.test.ts` | strong | manager scope over members/contracts/payments/reports. Some checks accept `[403,404]` but also check the DB is unchanged |
| backend `role-permissions.test.ts` | weak-ish | 7 roles × one allow + one deny path, **status codes only**, no response-body or salary checks |
| backend `hr-perf-coupon-gaps.test.ts` | medium | status-code checks for the review lock, period and payroll lock. It did catch the APPROVED mutant |
| backend `members.test.ts` | strong | `+886` duplicate → 409, direct DB insert of the variant rejected, whitespace name |
| backend `check-ins.test.ts` | strong | credits stay unchanged on entry and repeat, concurrent self/desk |
| backend `middleware-auth.test.ts` | — | 3 `X-Branch-Id`/`branch_id` tests deleted. Justified: that header input was removed on purpose (A1) |
| FE `useGoals` / `usePayments` / `useContracts` / `useCheckin` | strong | request bodies are checked against the backend zod schema with `schema.parse(body)).toEqual(body)`. Every rename was caught |
| FE `pages/payments/new.test.ts` | strong | only ACTIVE contracts with a balance are offered |
| FE `pages/hr/payroll/[recordId].test.ts` | changed | "manager sees, cannot approve" was replaced by "manager sees nothing". The behaviour changed (see Questions) |
| FE `hr/useAttendance.test.ts` | changed | "computes late minutes" became "uses the server's late minutes". Client logic moved to the server, so this is justified |

- ECPay expected values: `payment-service.test.ts:270-291` uses ECPay's published sandbox callback (MerchantID 3002607, HashKey `pwFHCqoQZGmho4w6`). The `payments-real-db.test.ts:202` values are hard-coded. **I recomputed both on my own** with a Python implementation of the spec (`r3-tests/ecpay_mac.py`, .NET UrlEncode, `~`→`%7e`) and got exactly `85D92763…116A`, `4483864B…3499` and `F54F0BEC…B183`. They are independent of the code under test. I did not fetch the ECPay web page itself.
- Weakening: no `.skip`, `.only` or `.todo` added. No test timeout raised (backend 30 s as before). Coverage thresholds are new, so nothing was lowered. Removed tests: middleware-auth −3 (justified), payment-service −1 (dead code), useShiftSchedules −1 (single-assignment behaviour replaced by multiple shifts, B15), payroll page −1 (see Questions).
- Counts compared with audit-p2 (same per-file method): backend 1547 → 1598 (+51; role-permissions +9, war-room +8, member-oauth-state +6, member-push +6, cors +4, coach-classes +3, …). Frontend 1819 → 1826 (+7).

## 6. CI workflow review
- No `continue-on-error`. The only `|| true` (`ci.yml:112`) is safe because the log is checked afterwards. The coverage thresholds are enforced (`--coverage` at :82 and :121 with thresholds in both vitest configs). They sit 1–3 points under current coverage, so they stop only large regressions.
- The whole `e2e` job (:127) runs **only on `pull_request`**. A push to `main` runs backend, frontend, hr-service and docker only.
- No job is unable to fail. The legacy replay covers 0011 but **not 0012 or 0013** (and 0012 would fail on that chain).
- frontend :96-98 installs backend dependencies for the shared zod contracts, which is correct.

## 7. Developer claims

| Claim | Verdict | Evidence |
|---|---|---|
| backend 1,598/1,598 | TRUE | 78 files / 1598 passed (twice: CI run and control mutant) |
| frontend 1,825 (or 1,826) | TRUE (1,826) | 111 files / 1826 |
| hr-service 21/21 | TRUE | plus hr-business-logic 49/49 |
| counter + contract E2E 4 pass | TRUE | 4/4, twice, on my own stack |
| lint FE, typecheck ×3, backend typecheck pass | TRUE | all exit 0; backend `typecheck:tests` also 0 |
| frontend build passes | TRUE | 3 apps built |
| suite passes with the clock at 2030 | PARTLY | FE 1826/1826; backend 9 fail with only the JS clock shifted (split-clock artefacts); a 2030 database clock was not tested |
| field-contract tests cover goal `targetDate`/`notes`, coach `class_name`, admin payment / contract-create / manual + QR check-in | PARTLY | 13 of 14 renames fail a test. The FE coach type `class_name` rename fails only typecheck; the backend contract `class_name` fails at fixture load |
| real-PG tests for reminder boundaries, billing rollback and cross-tenant, ECPay/LINE Pay underpayment + concurrent redelivery | TRUE | tests exist and fail under the matching mutants |
| widening the reminder window or removing the billing transaction fails an assertion | TRUE | `cron-real-db.test.ts:51`, `billing-cron.test.ts:119` |
| (A1) branch isolation "tests per module" | PARTLY | members/payments caught; **payroll scope removal not caught** |
| (A2) salary hidden from other roles, tested | FALSE (tests) | removing the redaction leaves 1598/1598 |
| (A10) push allow-list tested | PARTLY | exact-host bypasses tested; a looser suffix match is not |

## Questions
- Decision 12 says a store manager sees salaries for their own branch. `canSeeSalary` (`backend/src/routes/employees.ts:12-14`) allows only super_admin/admin/hr/self, and the payroll page now hides everything from a manager. Is this intended? It returns `null`, not an absent field.
- Should 0013 be added to the runbook, and 0012/0013 to the CI replay (with `sms_logs` available)?

## Cleanup
Stopped my backend (:8300) and admin-web dev (:8301) by recorded PID. Stopped and removed container `r3-tests-minio`. The databases `gym_nexus_r3_tests` and `hr_r3_tests` are left in place. The clones `r3-tests/gym`, `mut/gym` and `mut2/gym` are left for re-runs.
