# R6 test-suite check (pull request #166, commit bddfe30)

Private copy: `/private/tmp/claude-501/s/467711425742/scratchpad/r6-tests/copy` (own DB `gym_nexus_r6_tests`, dropped at the end). Mutation logs: `.../r6-tests/mut-<id>.log`. Every mutation was reverted from `pristine.tgz`; the backend source was diffed against the pristine copy afterwards.

## Verdict
MERGE-OK from the test side. No guard that protects wrong behaviour was found. There are 3 test gaps (k, q2, r), 1 wall-clock flakiness (CI runs in UTC), and CI never replays migrations 0012-0024.

## Blockers
None. Nothing in the tests shows the guarded behaviour to be wrong.

## Verified working

### 1. Plain runs
- Backend `bunx vitest run`: 85 files, 1686 tests, all pass, 103 s. Second run with `TZ=UTC`: identical (1686 passed, 115 s). TZ makes no difference because the code pins `Asia/Taipei` and `+08:00`.
- Frontend `bunx vitest run`: 116 files, 1856 tests, all pass, 12.6 s.
  - My first frontend run failed 106 files because the copy had no `.nuxt` directories. After copying the `.nuxt` build artefacts from the snapshot it was green. This is an artefact of the copy, not a defect.
- `tests/bookings.test.ts` alone: 50 of 50 pass, run at 23:18 Taipei.

### Wall-clock dependence (SEEN, simulated clock)
- I shifted `Date` in-process (wrapper in a throwaway setup file, removed afterwards) and ran `bookings.test.ts` at several Taipei hours.
  - 12:00 passes. 23:50 passes, and the real 23:18 run passed.
  - 00:10, 03:00 and 07:50 fail: 1 test at 00:10 and 03:00, 8 tests at 07:50. The earlier "late evening" failure is not reproduced by these runs.
- Cause (CODE-READ): the helpers `tomorrow()` at `backend/tests/bookings.test.ts:1044` and `new Date().toISOString().split('T')[0]` (lines 175, 183, 565, 611, 621, 756 and others) use the UTC date. The product uses the Taipei date (`localToday`).
  - Between 00:00 and 08:00 Taipei (16:00-24:00 UTC) the two dates differ by one day. Examples seen: a "past session" rejection at 07:50, and the `uq_session` unique key colliding with the "today 10:00" session at 00:10.
- Full backend suite with the clock at 03:00 Taipei: 6 failures.
  - `bookings` (attend)
  - `coupons` ("rejects a coupon that is not yet valid")
  - `cron-real-db` (2 tests)
  - `payments-real-db` (summary endDate today, line 482 uses a UTC date)
  - `refund-bookings-real-db`
  - Caveat: Postgres `now()` was not shifted, so one or two of these may differ under a real clock change.
  - 23 test files use the UTC-date idiom.
- Impact: GitHub runners are in UTC, so a CI run between about 16:00 and 24:00 UTC can go red with no code change. This is flaky and does not block the merge. It could make `main` red after a push in that window.

### 2. Mutation checks

| guard | mutation | tests run | caught? |
|---|---|---|---|
| a. class pack spends a credit despite plan flag | `charge` reverted to `input.attended ? !includesGroupClasses : planType==='COUNT_BASED'` (`services/booking.ts:495`) | booking-group-plans, bookings, class-attendance-cron, booking-limits | YES, 3 fail (2 in booking-group-plans, 1 in class-attendance-cron "charges a flagged count plan once") |
| b. `hasBookingCredit` true for a pack whose plan includes group classes | `|| contract.includesGroupClasses` added (`booking.ts:67`) | booking-group-plans, bookings, booking-limits | YES, 2 fail ("refuses a class pack with no credits..." and "reserves the credit...") |
| c. overlapping-booking check | conflict `if` removed (`booking.ts:~262`) | booking-limits, bookings, booking-group-plans | YES, 1 fail (concurrent overlap test) |
| d. advanceBookingDays | condition replaced by `false` (`booking.ts:233`) | same 3 files | YES, 1 fail ("uses the tenant booking window and the member's home branch") |
| e. cross-branch booking | condition replaced by `false` (`booking.ts:228`) | same 3 files | YES, the same single test as d. Both guards depend on one test, so a break in that test hides both |
| f. cron processes sessions before their deadline | SQL deadline term -> 0 | class-attendance-cron | NO, passes 7/7 |
| f2. same | in-transaction `now < deadline` check removed | class-attendance-cron | NO, passes 7/7 |
| f3. both removed together | SQL term and in-transaction check both removed | class-attendance-cron | YES, 3 fail |
| g. no-show charged although deductNoShow=false | `(input.attended \|\| true)` (`booking.ts:468`) | class-attendance-cron, bookings, booking-group-plans | YES, 3 fail |
| h. full refund no longer cancels contract (decision 44) | `UPDATE ... CANCELLED` removed (`routes/payments.ts:500`) | refund-bookings-real-db, payments-real-db, payment-routes, contracts-lifecycle | YES, 2 fail |
| i. last top account may be demoted | `lastManagerError` always returns undefined (`services/account-protection.ts`) | users, permission-escalation, role-permissions | YES (users.test.ts, 48 fail; many are collateral because the admin token dies) |
| j. self-demotion allowed | role guard removed (`routes/users.ts:~323`) | same 3 files | YES, 2 fail |
| j2. self-deactivation allowed | guard removed | same | YES, 1 fail |
| j3. self-delete allowed | guard removed (`users.ts:~431`) | same | YES, 49 fail (collateral) |
| k. manager may PATCH tenant settings keys other than `system` | 403 condition -> `false` (`routes/tenant.ts:239`) | tenant-routes, permission-escalation, role-permissions | **NO, GAP**. No test sends a manager PATCH to `/api/tenant/settings` (grep over `backend/tests` and `frontend/e2e` finds none) |
| l. payroll approve for a manager of another branch | `inArray(branchId, branchIds)` removed from `approveSalaries` (`hr-payroll.ts:499`) | hr-tenant-scope, hr-perf-coupon-gaps, permission-escalation, role-permissions, hr-attendance-shifts | YES, 2 fail |
| m1. login lock attempts ignored | hard-coded 5 (`login-policy.ts`) | auth, staff-auth-extended, security-hardening, users, tenant-routes, member-email-login-scope, member-login-rate-limit | YES, 1 fail (auth.test "applies the gym password length, session lifetime and failed login policy") |
| m2. lock duration ignored | hard-coded 1 minute | same | YES, same 1 test |
| m3. attempts fixed at 10 | `attempts >= 10` | same | YES, 3 fail |
| n. tenantSlug ignored at staff login | `routes/auth.ts:80` filter removed | auth, staff-auth-extended, security-hardening, users, tenant-routes, middleware-auth | YES, 1 fail (users "allows another tenant's email and authenticates within the requested gym") |
| o1. payment amount accepts 0 | `positive()` -> `nonnegative()` | payment-routes, payments-real-db, payment-service, contracts | YES, 4 fail |
| o2. payment amount accepts 3 decimals | `multipleOf(0.01)` removed | same | YES, 2 fail (0.004 and 1.011) |
| o3. 0 accepted while decimals still checked | `nonnegative()` with `multipleOf(0.01)` | same | YES, 2 fail |
| p. PlanForm shows 包含團課 for COUNT_BASED | `v-if` removed | admin-web plans pages, components, usePlans | YES, 1 fail (`plans/new.test.ts` "creates a COUNT_BASED plan...") |
| q1. front desk may open /hr/employees (route table) | 'staff' added to the role list | admin-web utils, middleware, layouts | YES, 1 fail (`staff-navigation.test.ts`, "staff access to /hr/employees/new is false") |
| q2. route guard not enforced | `if (!canOpenStaffPage ...)` -> `if (false)` in `middleware/auth.ts` | same | **NO, GAP**. Only the pure function `canOpenStaffPage` is tested. The middleware wiring (403 or redirect) has no test, and the Playwright specs have no 403 check |
| q3. role check dropped in `canOpenStaffPage` | `rule.roles.includes` removed | same | YES, 3 fail |
| r. member-app bookings offers a COUNT_BASED contract with 0 credits | `(remainingCounts ?? 0) > 0` -> `true` (`pages/bookings.vue:39`) | all of `apps/member-app` (33 files, 648 tests) | **NO, GAP**. No test for the `eligibleContracts` filter. The backend still refuses the booking, so the effect is a UI error, not a money error |

Notes on the mutation results:
- The backend enforces d, e and r again: the credit is checked at the API (mutation b is caught). Gap r is therefore only a UI gap.
- Gap k is a guard with no test. The handler code itself is correct: only `system` is allowed for managers (`routes/tenant.ts:239`).
- f and f2 are defence in depth. Each of the two checks (SQL filter, in-transaction re-check) is redundant on its own, so neither can be tested by itself. The test for the deadline works for f3.

### 3. Tests deleted or weakened versus main (only where behaviour lost coverage)
- `backend/tests/payment-service.test.ts`: -1033 lines. `createPayment`, `processRefund`, `getPaymentStatus` and `getErrorMessage` were deleted from `services/payment.ts` (-611 lines), so the tests went with the dead code. No real behaviour lost coverage. Webhook verification and LINE Pay confirm tests remain.
- `backend/tests/billing-cron.test.ts` (-373/+109): the mocked unit tests were replaced by real-DB tests (monthly/yearly price, null price = 0, rollback, other tenant still billed). The `updateUsageRecords` tests (usage counts, upsert) are gone. Only a `usageRecords` cleanup remains in the file. Whether usage records are still written is not asserted. S4 gap, not a blocker.
- `backend/tests/middleware-auth.test.ts` (-47): the three X-Branch-Id / `branch_id` tests were removed because `tenantMiddleware` no longer sets `branchId`. This is intended (`middleware/tenant-context.ts`).
- `useShiftSchedules.test.ts`: "ends the current assignment the day before" was replaced by "keeps existing assignments when adding another schedule". This is a deliberate design change (multiple schedules per employee), not lost coverage.
- `bookings.test.ts`, `users.test.ts`, `member-auth-routes.test.ts`, `payment-routes.test.ts`: removed `it()`s were rewritten or replaced by wider `it.each` cases. I found no behaviour left without a test.

### 4. `.github/workflows/ci.yml`
- Migrations replayed: only `0000_brown_raza.sql` plus `0003`, then `0004`-`0011`, each twice. The migration files 0012-0024 are not replayed by CI (`for migration in ../drizzle/migrations/000[4-9]_*.sql ../drizzle/migrations/001[01]_*.sql`). The schema reaches those versions through `drizzle-kit push` and a diff of `init.sql`, which does not exercise their data statements (UPDATE/DELETE in 0012, 0014, 0015, 0017, 0021, 0022). A data bug in them would not show up in CI. This gap is unchanged by the audit of migrations in other reports. Please make sure the migration-focused agent has run them against legacy data.
- E2E: the job has `if: github.event_name == 'pull_request'`. It does not run on push to main, so `main` cannot go red from E2E, but it also means E2E is not repeated after the merge.
- `concurrency: ci-${{ github.ref }}` with `cancel-in-progress: true`: two quick pushes to `main` cancel the first run (shows as cancelled, not failed).
- Jobs `backend`, `frontend`, `hr-service`, `docker` run on both events. Nothing in them differs between pull_request and push, so no job is expected to fail only on push. The one real risk to `main` is the clock-dependent tests above (CI is UTC).
- `bun-version: 1.4.3` is pinned in every job. No change in this PR.

## Known / not blocking
- Test gaps k, q2, r (above). Each is a guard with no failing test.
- Test files 23 of 85 use the UTC date idiom (wall-clock flakiness 16:00-24:00 UTC).
- `e` and `d` share a single test.

## Not checked
- Real system-clock change (I only shifted `Date` in the Node process).
- Playwright E2E, `typecheck:tests`, lint, `db:bootstrap-sql` diff, coverage thresholds (CI runs `--coverage`; I ran plain `vitest run`).
- hr-service and `backend/packages/hr-business-logic` tests.
- Mutations were run on the test files named, not on the whole suite, so another file could catch k, q2 or r. I grepped `backend/tests` and `frontend/e2e` for them and found nothing.
