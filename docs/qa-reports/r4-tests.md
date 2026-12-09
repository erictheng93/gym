# R4 audit: test suite, CI and migrations (Gym Nexus)

Auditor: r4-tests. Code under test: snapshot `scratchpad/snapshot/gym`, run from APFS clones: `r4-tests/gym` (CI replay), `r4-tests/mutA|B|C` (mutants), `r4-tests/r3base` (clone of the r3 tree `r3-tests/gym`, used as the previous-round baseline). I edited no snapshot source file. Every mutant was restored and the clones were diffed clean against the snapshot afterwards.
Databases: `gym_nexus_r4_tests` (left in place) plus scratch `gym_nexus_r4_mig_{a,ci,push,hr,muta,mutb,mutc}`, all dropped at the end. I started no servers.
Logs: `r4-tests/logs/` (CI: `be-*.log`, `fe-*.log`, `hr*.log`; mutants: `logs/mut/<name>.log`; per-file counts: `count-diff.txt`). Scripts: `r4-tests/*.sh`, `mutate.py`, `mig/*.sh`.

Note on "pre-change": the user's repo HEAD moved during the audit (now `02b8c43`; the change set under audit was committed as `8c09056`). The pre-change baseline used below is **`ba7f70b`** (`git show ba7f70b:drizzle/schema/init.sql`), which is what HEAD was when the snapshot was taken.

## 1. CI replay (`.github/workflows/ci.yml`), job by job

`ci.yml` is **byte-identical to the r3 version** (`cmp` with `r3-tests/gym/.github/workflows/ci.yml`). Nothing was removed or weakened, and nothing was added: the legacy replay still loops only `000[4-9]_*.sql 001[01]_*.sql`.

| Job / step | Result (REPRODUCED unless noted) |
|---|---|
| backend `bun install --frozen-lockfile` | no changes |
| backend bootstrap check (`db:bootstrap-sql` vs `drizzle/schema/init.sql`) | identical, diff exit 0 |
| backend SQL bootstrap + legacy upgrade replay (0000+0003, preflight must fail, 0004–0011 twice, asserts) | REPLAY OK (`logs/be-replay.log`) |
| backend `lint` / `typecheck` / **`typecheck:tests`** | exit 0 / 0 / **0**. `tsc -p tsconfig.test.json` covers `src/**` and `tests/**` (including the 4 `hr-*.test.ts` files) and prints no error |
| `db:push` twice | the second push prints `No changes detected` |
| backend `bunx vitest run --coverage` | **80 files, 1639/1639 passed**. Coverage 79.49 / 68.64 / 73.49 / 81.44 against thresholds 74 / 61 / 67 / 75 (unchanged). Seen 4 times (CI run, UTC, LA, and the C02/C03 survivor runs = 1639 green) |
| frontend install (+ backend install for shared zod) | no changes |
| frontend `lint` | exit 0 |
| frontend typecheck ×3 (`nuxi typecheck`) | 0 `error TS` in each app, exit 0. Each log shows `[Vue] Resolve plugin path failed: vue-router/volar/sfc-route-blocks Error [ERR_PACKAGE_PATH_NOT_EXPORTED]` |
| frontend `bunx vitest run --coverage` | **112 files, 1837/1837 passed**. Coverage 42.46 / 30.51 / 35.69 / 43.58 against thresholds 40 / 29 / 34 / 41 (unchanged). The same 4 `.vue` files as in r3 are dropped from coverage ("Unexpected JSX expression"). This is noise |
| frontend `bun run build` | 3 × "Build complete", exit 0. A `[Branding Plugin] Failed to fetch branding: fetch failed` line appears (no API at build time). It is non-fatal |
| hr-service: hr-business-logic build + vitest | 49/49 |
| hr-service: legacy balance replay | REPLAY-OK |
| hr-service: build, `migrate:up`, vitest | 21/21 |
| e2e (PR only) | NOT RUN |
| docker | NOT RUN |

**Verdict per job:** backend **GREEN**, frontend **GREEN**, hr-service **GREEN**. e2e and docker: not run, so unknown. **Failures: none.** No test, type or lint error.

### The `typecheck:tests` contradiction
The claim "backend `typecheck:tests` blocked by duplicate imports and type errors in HR test files" is **FALSE for the snapshot**. `bun run typecheck:tests` exits 0 with no output (`logs/be-tct.log`). Whatever report said otherwise described an earlier state. No fix is needed.

### The "cannot load route types plugin" warning
This is **harmless**. The missing plugin (`vue-router/volar/sfc-route-blocks`) only types `<route>` custom blocks in SFCs. `grep` finds no `<route>` block in any app; the pages use `definePageMeta`. To show that `vue-tsc` still checks `.vue` files, I injected errors into a private copy and restored it after each run:
- `admin-web/app/pages/login.vue` `<script setup>`: `const __auditProbe: number = "not a number"` → `app/pages/login.vue(2,7): error TS2322: Type 'string' is not assignable to type 'number'.`, exit 2.
- `member-app/app/pages/entry.vue` template: `{{ (1 as number).toUpperCase() }}` → `app/pages/entry.vue(8,24): error TS2339: Property 'toUpperCase' does not exist on type 'number'.`, exit 2.
Both script and template type errors are caught, and CI's grep for `error TS` would fail the job.

### Counts versus the claims
backend claimed 1,638 → **actual 1,639**. frontend claimed 1,837 / 1,836 / 1,829 → **1,837 is the true number** (112 files, `vitest list` and run agree).

## 2. Migrations 0014–0020

Method (`mig/run-mig.sh`, `mig/run-mig3.sh`, logs `mig/run-mig-p12.log`, `mig/run-mig-p3.log`): build a database from `ba7f70b` init.sql, insert realistic rows, then apply 0011→0020 in runbook order with `ON_ERROR_STOP=1`. Fixture: 2 tenants, 3 branches. Gym A's job titles are the exact pre-change seed defaults (`seed.ts` at ba7f70b); MGR is stored with a different key order. Gym B's job titles are customised (FRONT with payments.update, MGR with `bookings:{read:false}`, AMGR without `reports`). Users: a tenant admin; a super_admin attached to gym A with an employee; a super_admin attached to gym B who is gym B's **only** admin-level account; a detached super_admin; a session for each. Files: linked to a contract signature (A HQ), linked to a contract PDF (A2), linked to two contracts in different branches, unlinked, and linked from a contract in another tenant. Phones: `0912-345-678`, `886-933-111-222`, landline, blank, empty, and `886912345678` vs `0912345678` in one tenant. Also 2 salary records (PAID and PENDING) and signed contracts.

| File | Effect (tested) | Data risk | Idempotent | In runbook | In CI |
|---|---|---|---|---|---|
| 0014 front desk / manager perms | Merges classes/bookings (and for FRONT also contracts.create, branches, plans, employees) **only** where `permissions_config` equals the pre-change default (jsonb equality, so key order does not matter). Gym A's FRONT/MGR/AMGR were upgraded. All 3 of gym B's customised titles were left **untouched**, including `bookings:{read:false}` | None lost. But a gym with **any** edit to these titles gets none of the new rights (no booking for its managers or front desk) until an admin grants them | yes (rerun: no data change) | :332 | no. On the CI legacy chain it fails: `column "code" does not exist` |
| 0015 detach platform admins | super_admins: `tenant_id`/`employee_id` set NULL, `token_version`+1, and the sessions of attached ones deleted (`s-plat-a` and `s-plat-b` gone; the detached operator's and the tenant admin's sessions kept). `employees.user_id` unlinked (EA2 and EB1 become employees without a login). CHECK `users_platform_detached` added; re-attaching fails with `violates check constraint "users_platform_detached"` | **Gym B is left with 0 admin accounts** (its only admin-level account was the platform user). The migration does not warn or stop. The runbook (:350–359) covers rotating platform passwords and provisioning a new operator, but **not** "create a tenant admin first for gyms run only by a platform account" | yes (second pass: token_version stays 1, no change) | :333 + note :350 | no |
| 0016 file branches | Adds `files.branch_id` FK. A branch is backfilled only when every linking contract in the **same tenant** agrees: sig1→AHQ, c2→A2. Files with two branches, unlinked files and cross-tenant links stay NULL ("HQ only") | None. Legacy unattributed files disappear from branch staff views (intended) | yes | :335 with comment | no |
| 0017 phone `886…` prefix | Locks `members`, drops and rebuilds the generated `normalized_phone` with `^[+]?886`, checks duplicates, rewrites `phone` to the normalised form, recreates the unique index. `886-933-111-222`→`0933111222`. Conflict: `ERROR: Resolve duplicate member phones before retrying migration. Conflicting member codes: B001, B002; B003, B004`, exit 3. Phones md5, column expression md5, index count and column position are **identical before and after**: a full rollback. Without `ON_ERROR_STOP` psql still ends in `ROLLBACK` and the state is unchanged. After the operator fixes the rows, a rerun succeeds | The original phone formatting is overwritten (intended, as in 0011). The listing is capped at 20 groups. **Every rerun rewrites the table** under ACCESS EXCLUSIVE (DROP/ADD COLUMN), so it is not a cheap no-op | yes for data (rerun gives the same data and schema dumps) | :337 with maintenance-window note | no |
| 0018 payroll overtime rate | `ADD COLUMN IF NOT EXISTS overtime_rate numeric(8,2)`. Existing PAID/PENDING rows keep all values, and overtime_rate is NULL | none | yes | :338 | no. Fails on the CI chain: `relation "salary_records" does not exist` |
| 0019 contract file content | `ADD COLUMN IF NOT EXISTS files.local_content text`. Signed contracts and file links unchanged (md5 equal) | none | yes | :339 | no |
| 0020 user login lock | `users.failed_attempts int NOT NULL DEFAULT 0`, `locked_until timestamptz`. Existing users get 0 / NULL. Before this change, users had no lock state (only `member_credentials` had one) | none | yes | :340 | no |

- **Full sequence rerun** (0011→0020 a second time on the migrated database): the `pg_dump --data-only` md5 is identical and the `--schema-only` diff is 0 lines. REPRODUCED.
- **Drift:** pre-change schema + 0011–0020, compared with a fresh `db:push` of the snapshot schema (`pg_dump --schema-only`, sorted, column order ignored). The only difference is the `uuid-ossp` extension, which init.sql creates and push does not. **`db:push` on the migrated database prints "No changes detected"** (`mig/push-on-migrated.log`). No functional drift.
- **Runbook:** all seven files are listed at `docs/deployment-runbook.md:332-340`, in order, after 0011–0013 and before `db:push`. The storage note at :93-98 says R2 is "required for contract signing and activation" and the bucket must stay private. That **contradicts the code and tests**: 0019 plus `tenant-isolation-files-pdf-checkins.test.ts` "serves the original signature bytes … without R2" and `front-desk-workflow.test.ts:91` (`storageKey` `^db:`) show signing works without R2 (B3/D4).
- **CI does not replay 0012–0020.** I appended them to the CI legacy chain: 0012 (`sms_logs`), 0014 (`job_titles.code`) and 0018 (`salary_records`) fail because that chain lacks those tables; 0013, 0015–0017, 0019 and 0020 apply. So the loop cannot simply be extended. CI needs a fixture built from the previous release's init.sql (my method) to cover them. SEEN ONCE.

## 3. Mutation table (each run: fresh DB, `db:push`, full backend suite; FE rows: full frontend vitest)
Control: the unmutated suite is green (1639 / 1837). "Caught" means an assertion failed; the first failing location is listed. Diffs and full output are in `logs/mut/<id>.log`.

| Mutation | Caught by |
|---|---|
| C01 branch scope removed from all of `routes/hr-payroll.ts` (r3 survivor) | `hr-perf-coupon-gaps.test.ts:200,225`, `war-room.test.ts:229,504` |
| C02 `canSeeSalary` always `true` (r3 survivor) | **NOT CAUGHT** (1639/1639). No test reads a colleague's `basicSalary` as staff/coach |
| C03 push allow-list `=== 'fcm.googleapis.com'` → `endsWith('googleapis.com')` (r3 survivor) | **NOT CAUGHT** |
| C04 `phoneTakenByOther` without normalisation (r3 survivor) | **NOT CAUGHT**. Probably equivalent: input already normalised by the schema, and the DB unique index backs it up |
| C05a users: `tenantStaff` without the role filter | NOT CAUGHT, but equivalent: the DB CHECK `users_platform_detached` keeps platform accounts out of every tenant |
| C05b users: platform accounts reachable from tenant user management | `users.test.ts:167` |
| C05c users: PATCH role enum allows `super_admin` | `users.test.ts:173` |
| C05d users: `/api/users` open to `manager` as well as `admin` | **NOT CAUGHT**. No test checks that a manager is refused on user management |
| C06 refund cap (`refundAmountError`) off | `payments-real-db.test.ts:177`, `contracts-lifecycle-real-db.test.ts:179` |
| C07 refund on non-ACTIVE contract allowed | `payments-real-db.test.ts:180` |
| C08a payments `FOR UPDATE` on the contract removed | `payments-real-db.test.ts:162,177,212` (concurrent refunds/payments) |
| C08b termination-refund lock (`lockContract` in `contracts.ts` cancel) removed | **NOT CAUGHT**. No concurrent cancel+refund test |
| C09a payroll self-approval (single) allowed | `hr-attendance-shifts.test.ts:354` |
| C09b payroll self-approval (batch) allowed | `hr-attendance-shifts.test.ts:357` |
| C10 performance self-approval allowed | `hr-attendance-shifts.test.ts:359` |
| C11a notification member recipient: branch/tenant check removed | `war-room.test.ts:162`, `front-desk-workflow.test.ts:144` (+ knock-on failures in `hr-tenant-scope`, `leads-convert`) |
| C11b notification employee recipient: branch check removed | `war-room.test.ts:166,582` |
| C11c notification sender branch check (`branchIds.includes(data.branchId)`) removed | **NOT CAUGHT**. A manager can post to another branch (member/employee in that branch). Every test uses the sender's own branch id |
| C12a job-title POST/PATCH/DELETE open to manager | `role-permissions.test.ts:96`, `permission-escalation.test.ts:147` |
| C12b changing an employee's job title open to non-HQ roles | `permission-escalation.test.ts:149` |
| C13a coach staff login allowed | `role-permissions.test.ts:125` |
| C13b prior staff session of a coach kept | `role-permissions.test.ts:128`, `war-room.test.ts:192,213` |
| C14a files branch scope removed | `war-room.test.ts:561` |
| C14b legacy (NULL-branch) files visible to branch staff | `war-room.test.ts:561` |
| C15 attendance (incl. IP/GPS) visible to colleagues | `hr-attendance-shifts.test.ts:180` |
| C16a payroll period window (generate) off | `hr-perf-coupon-gaps.test.ts:174` |
| C16b payroll window opened to all periods | `hr-perf-coupon-gaps.test.ts:174` |
| C17a `work_hours` zod 0–24 bound removed | `hr-attendance-shifts.test.ts:185` |
| C17b computed work-hours bound (`hours < 0 \|\| hours > 24`, check-out correction) removed | **NOT CAUGHT** |
| C18a `886…` rule removed from JS `normalizeMemberPhone` | `members.test.ts:146`, `member-auth-routes.test.ts:329` |
| C18b `886…` rule removed from SQL (generated column) | `members.test.ts:153` |
| C19a lock duration hard-coded to 5 min | `auth.test.ts:65` |
| C19b max attempts hard-coded to 5 | `auth.test.ts:62` |
| C20 booking cancel deadline not read from settings | `bookings.test.ts:513` |
| C21 roll-call window not read from settings | `coach-classes.test.ts:694` |
| C22 password minimum not read from settings | `auth.test.ts:60,134,160,201` |
| C23a cross-branch entry rejection ignored | `check-ins.test.ts:101` |
| C23b cross-branch entry setting forced on | `check-ins.test.ts:101` |
| C24a signature always required | `contracts.test.ts:352` |
| C24b signature never required | `contracts.test.ts:335`, `contracts-transfer-renew-signature-real-db.test.ts:583` |
| C25 auto-selection ignores TIME_BASED-first | `bookings.test.ts:131,202,251,445` (16 failures) |
| C26 FE `useWebPush`: `typeof Notification` guard removed (reads `Notification.permission` unguarded) | **NOT CAUGHT by vitest** (1837/1837). Only Playwright covers it: `e2e/member-app/member-notifications.spec.ts:33` (deletes `window.Notification`). That runs in the PR-only e2e job and **was not run by me** |
| C27 FE member `layouts/default.vue`: `if (isAuthChecking.value) void checkAuth()` removed | **NOT CAUGHT by vitest**. Only e2e covers it (`e2e/member-app/member-entry.spec.ts`, two new tests, not run). Note: `pages/entry.vue` sets `layout: false`, so this layout fix does not affect rendering of `/entry` itself, only the page it links to |

Result: 44 mutants, 34 caught, 10 not caught. Of the 10, two are equivalent (C04, C05a) and two have only unrun e2e coverage (C26, C27). The real gaps are **C02, C03, C05d, C08b, C11c, C17b**. Two of the four r3 survivors are fixed (C01 is now caught); C02 and C03 still survive.

## 4. Deleted or weakened tests (versus r3, `vitest list` per file: `logs/count-diff.txt`)
- Totals: backend 1598 → 1639 (+41, 78 → 80 files: new `front-desk-workflow` with 8 tests, `coach-push` with 2). Frontend 1826 → 1837 (+11, new `admin/settings/index.test.ts`).
- No `.skip`, `.only`, `.todo`, `skipIf` or `xit` in either tree. Timeouts unchanged (30 s). Coverage thresholds unchanged. CI unchanged.
- Removed or replaced test names. Each one matches a deliberate behaviour change:
  - desk QR "binds the desk code" → "retires both desk QR endpoints" (A4/A6)
  - manager payroll 403s and "cannot read salary records" → "can read branch reviews and salary records" / "prepare and export only own branch" (decision 40)
  - "manager may update a job title" and FE manager job-title create/rename → manager rejected / form hidden (N5)
  - member `canCancel` 2-hour rule → allowed (B17)
  - "coach allows /api/attendances" → "refuses admin login for a coach" (decision 13)
  - FE payroll "hides payroll data for a manager" → manager can adjust others but not approve
  - members `+886` tests → split into `+886` and `886` variants (stronger)
  - war-room / hr-attendance names that contained random UUIDs (renames only)
- Weakened: `coach-classes` "rejects first roll call outside the window" went from 2 cases (07:30 and 14:05) to 1 (14:05, before the window opens). The after-close case moved into "completes an overdue session", which asserts 400, then 200 once `attendanceCloseHours=8`. No net loss, and C21 is caught. `bookings` "rejects first attendance" became "allows first attendance only while scheduled" (behaviour change, D5).
- Sample of 12 new tests:

| Test | Verdict |
|---|---|
| `auth.test.ts:45` password length / session lifetime / lock policy | strong: exact attempts, ±5 s lock expiry, unlock |
| `front-desk-workflow.test.ts:57` front desk end-to-end | strong: field redaction, PDF bytes equal archive, other member 404 |
| `front-desk-workflow.test.ts:107/118` role booking/attendance matrix | strong |
| `front-desk-workflow.test.ts:132` notification senders | medium: no foreign *sender* branch case (C11c) |
| `payments-real-db.test.ts:170` refund cap and concurrency | strong: `[201,400]` race, 0.01 over, inactive contract |
| `users.test.ts:161` platform accounts | strong for reachability; no manager-on-/api/users check (C05d) |
| `hr-attendance-shifts` "HR cannot approve own salary/performance" | strong: catches C09a, C09b, C10 |
| `hr-perf-coupon-gaps` manager prepares own-branch payroll | strong: catches C01, C16 |
| `war-room` files / marketing / notification scope | strong: catches C14a, C14b, C11b |
| `check-ins.test.ts` cross-branch setting | strong: also asserts no rejected visit row |
| `coach-push.test.ts` | medium: spies on `sendToUser`, no real web-push |
| FE `admin/settings/index.test.ts` | weak-ish: one test, loads and saves 2 fields; no out-of-range UI case |

## 5. Time zones
- Backend: `TZ=UTC` 1639/1639 and `TZ=America/Los_Angeles` 1639/1639. The backend has no TZ override, so these runs are real.
- Frontend: UTC 1837/1837 and LA 1837/1837. But **`frontend/vitest.config.ts:8` forces `process.env.TZ='Asia/Taipei'`**, so these runs test nothing new (same as r3).
- Time-of-day: `coach-classes` uses fake `Date` at 11:00 Taipei (`:134`), and `front-desk-workflow:118` uses a 00:01–23:59 session. I found no time-of-day dependency.

## 6. Claims

| Claim | Verdict | Evidence |
|---|---|---|
| backend 1,638/1,638 | PARTLY: **1,639**/1,639 | §1 |
| frontend 1,837 / 1,836 / 1,829 | 1,837 TRUE; the other two FALSE | §1 |
| backend + frontend lint and typecheck pass | TRUE | §1 |
| backend `typecheck:tests` blocked by HR test files | FALSE (exit 0) | `logs/be-tct.log` |
| Vue tooling cannot load the route-types plugin | TRUE but harmless; `.vue` errors still caught | §1 probes |
| 0014–0020 must be applied by hand | TRUE: runbook :332-340, no runner, not in CI | §2 |
| 0014 changes only untouched defaults, keeps customisations | TRUE | §2 |
| 0015 detaches platform super_admins | TRUE. Risk: a gym whose only admin was the platform account ends with no admin, and nobody is warned | §2 |
| A15 / 0017 lists conflicts and rolls back | TRUE (with and without `ON_ERROR_STOP`) | §2 |
| B3: works without R2 via PostgreSQL (0019) vs D4 "503 without storage, R2 required" | Tests support B3 (`db:` storage key, byte-identical download); D4 and runbook :93 are stale. CODE/TEST-READ: I did not call the API | §2 |
| N2 refunds locked, capped, race-safe | PARTLY: payments path TRUE (C06–C08a caught); termination-refund lock untested (C08b) | §3 |
| N3 no self-approval of payroll/performance | TRUE (tests catch it) | C09–C10 |
| N4 notifications: recipient tenant/branch verified, manager own branch only | PARTLY: recipient checks tested; sender branch check untested (C11c) | §3 |
| N1/N5 platform protection, job titles HQ-only | TRUE for tests (C05b, C05c, C12); user management open to manager would go unnoticed (C05d) | §3 |
| A12/A13 payroll window, work hours 0–24 | PARTLY: window and zod bound tested; computed check-out bound untested (C17b) | §3 |
| B5 settings wired (lock, password, cancel, roll call, cross-branch, signature) | TRUE: each settings mutant caught | C19–C24 |
| B16 TIME_BASED preferred | TRUE | C25 |
| D1/D2 frontend fixes have tests | PARTLY: Playwright only (PR-only e2e job, not run here); no vitest | C26, C27 |
| Salary hidden from other roles (r3 gap) | still FALSE (tests) | C02 |
| Push allow-list strict (r3 gap) | still not covered | C03 |

## Questions
- 0015: should it refuse to run (or the runbook require a tenant admin first) when a super_admin is the only admin-level account of a tenant?
- 0014: customised gyms get no booking or attendance rights for managers and front desk (A2·R2). Should the runbook tell admins to grant them by hand?
- Should CI replay 0012–0020 against a database built from the previous release's init.sql, instead of the 0000 chain that lacks their tables?
- The repo now has decision 42 (commit `02b8c43`: manager approves and pays own-branch payroll). The snapshot code and tests still give 403 there. That commit is outside this audit's snapshot.

## Cleanup
No servers or containers started. Mutation runners finished, and none of my processes are left (`pgrep` clean). Mutant files were restored, and the clones diff clean against the snapshot. Dropped `gym_nexus_r4_mig_{a,ci,push,hr,muta,mutb,mutc}`. Left `gym_nexus_r4_tests` (CI database) and the clones `r4-tests/gym`, `mutA-C`, `r3base` for re-runs.
