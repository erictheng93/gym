# R5 audit: test suite, CI and migrations (Gym Nexus)

Auditor: r5-tests. Code under test: the snapshot `scratchpad/snapshot/gym`, which is commit 13aac5f plus the ~112 uncommitted files, i.e. the **working tree**. I ran it from APFS clones: `r5-tests/gym` (CI replay and TZ runs), `r5-tests/mutA–D` (mutants) and `r5-tests/probe` (one private probe test). The r4 baseline is `r4-tests/gym`, the r4 snapshot clone. I edited no snapshot source file. All mutant files were restored, and the clones diff clean against the snapshot.
Databases: `gym_nexus_r5_tests` (CI and TZ), plus the scratch databases `gym_nexus_r5_mig_{a,push,hr,muta,mutb,mutc,mutd,probe}`, all dropped at the end. I started no servers and no containers.
Logs are in `r5-tests/logs/`: CI `be-*.log` / `fe-*.log` / `hr*.log`, mutants `logs/mut/<id>.log` with `mut-queue-*.txt`, per-file counts `count-diff.txt`, probe `probe-d44-46.json`. Migrations: `r5-tests/mig/run-mig5.log`, `drift.diff`, `push-on-migrated.log`.

## A. CI replay (`.github/workflows/ci.yml`), job by job, on the working tree

| Job / step | Result (REPRODUCED unless noted) |
|---|---|
| backend `bun install --frozen-lockfile` | no changes, exit 0 |
| backend bootstrap check (`db:bootstrap-sql` vs `drizzle/schema/init.sql`) | identical, diff exit 0 |
| backend SQL bootstrap + legacy replay (0000+0003, preflight must fail, 0004–0011 twice, asserts) | `REPLAY OK` |
| backend `lint` / `typecheck` / `typecheck:tests` | exit 0 / 0 / 0, no diagnostics |
| `db:push` twice | the second push prints `No changes detected` |
| backend `bunx vitest run --coverage` | **81 files, 1,667 / 1,667 passed.** Coverage 79.57 / 68.95 / 73.47 / 81.53 against thresholds 74 / 61 / 67 / 75 (unchanged) |
| frontend install (+ backend install) | no changes |
| frontend `lint` | exit 0 |
| frontend typecheck × 3 (`nuxi typecheck`) | 0 `error TS` in each app, exit 0. The harmless `vue-router/volar/sfc-route-blocks` warning from r4 is still there (1 line per app) |
| frontend `bunx vitest run --coverage` | **116 files, 1,855 / 1,855 passed.** Coverage 42.66 / 30.93 / 36.01 / 43.78 against thresholds 40 / 29 / 34 / 41 (unchanged) |
| frontend `bun run build` | 3 × "Build complete", exit 0. The non-fatal `[Branding Plugin] Failed to fetch branding` line is still printed (no API at build time) |
| hr-business-logic build + vitest | 49 / 49 |
| hr-service legacy balance replay | `REPLAY-OK` |
| hr-service build, `migrate:up`, vitest | 21 / 21 |
| e2e, docker | not run locally. GitHub check runs (read-only `gh api`) are green for backend, frontend, hr-service, docker and e2e (admin-web, coach-app, member-app) at commits 69456b0, 13aac5f and the current PR head dc9f04c. CodeQL fails. 5c099e7 shows the jobs as cancelled (superseded run) |

**Verdicts:** backend **GREEN**, frontend **GREEN**, hr-service **GREEN**. There are **no failures** to quote. The suite is green on the **working tree I was given**, which includes the uncommitted files, not only on the committed state.

**Counts versus the claims:** backend **1,667** (claim 1,667, TRUE). Frontend **1,855** (claim 1,855, TRUE).

**`ci.yml` diff against r4:** exactly one line changed, at :166.
`curl --fail --retry 20 --retry-connrefused --retry-delay 1` → `curl --fail --retry 20 --retry-all-errors --retry-delay 1`.
- The change is sound and makes the wait stricter, not looser. `--retry-all-errors` (curl ≥ 7.71; the ubuntu-latest runner has 8.x) retries every failure, including connection refused, connection reset during container start, and non-2xx answers under `--fail`. The old flag retried only refused connections and curl's "transient" codes.
- The step still fails when readiness never comes: about 20 s of attempts, then curl exits non-zero.
- One caveat: there is no `--max-time` or `--retry-max-time`, so a request that hangs is limited only by the job timeout. This is acceptable.
- Nothing else changed. The legacy replay loop still covers only `000[4-9]_*.sql 001[01]_*.sql`.

## B. Migrations 0021–0023

**Method** (`mig/run-mig5.sh`, log `mig/run-mig5.log`):
1. Build a database from `ba7f70b` `drizzle/schema/init.sql`.
2. Load the r4 fixture: 2 tenants, 3 branches, customised and default job titles, platform accounts, contracts, files.
3. Add rows for this round:
   - coach employees in tenants A and B sharing `coach@shared.test`
   - one employee with `tenant_id NULL` whose branch is in tenant A
   - phones: `+8860922111333`, `00886 922 111 444`, the 11-digit `+8869221115550`, `+1 (415) 555-0100`, `+81 90-1234-5678`, `+886 2 2345 6789`, `04-2234-5678`, blank, empty
   - payments of 0, 0.004 (stored as 0.00 by `numeric(10,2)`), 1500, REFUND −200, REFUND +300 and INCOME −5
   - payroll rows in every status (PENDING, APPROVED, PAID)
4. Apply 0011→0023 in runbook order with `ON_ERROR_STOP=1`.

**Limits of the fixture.** NULL phones and duplicate user e-mails cannot exist before the change: `members.phone` was `NOT NULL` and `users_email_unique` was global. So I tested "same e-mail in two tenants" for users after 0021.

| File | Effect (tested) | Data risk | Idempotent | In runbook | In CI |
|---|---|---|---|---|---|
| 0021 identity scope | Backfills `employees.tenant_id` from the branch (NULLT → tenant A). Adds unique `employees_tenant_code` (tenant, code), `users_tenant_email` (tenant, email) and `users_platform_email` (email where tenant is NULL). Drops the global `employees_employee_code_unique` and `users_email_unique`. Creates `login_failures` (FKs with drizzle names). After the migration: the same user e-mail in two tenants → `INSERT 0 2`; a duplicate in one tenant → `users_tenant_email` violation; a second platform account with the same e-mail → `users_platform_email` violation; the coach e-mail shared across tenants survives | No data loss. It is **not wrapped in a transaction**, but every step is `IF [NOT] EXISTS`, so a rerun completes it. Two behaviours now allowed: a platform account and a tenant user may share an e-mail (`INSERT 0 1`, staff login without `tenantSlug` then answers 409 `MULTIPLE_ACCOUNTS` if both passwords match); case-variant e-mails are not blocked in the database (the app lower-cases). The index builds take a SHARE lock on `users` and `employees` briefly | yes | :341, no comment | no |
| 0022 member phone and payment amount | One transaction under `LOCK members IN ACCESS EXCLUSIVE`. Rebuilds the generated `normalized_phone` with `^([+]\|00)?8860?(9…)`. **Stops and lists member codes** in two cases: malformed TW mobiles, e.g. `ERROR: Correct malformed Taiwan mobile numbers before retrying. Member codes: A012`; and collisions after normalisation, e.g. `ERROR: Resolve duplicate member phones before retrying migration. Conflicting member codes: A010, A020; B020, B021`. When it stops, the md5 of phones, the column expression, the index and the constraints are **identical before and after** (a full rollback), with and without `ON_ERROR_STOP`. After the fix: `+8860922111333`→`0922111333`, `00886 922 111 444`→`0922111444`. Foreign numbers are kept with spaces removed (`+14155550100`). Landline `+886 2 2345 6789` stays `+886223456789`: it is not normalised to `02…`, so it would not dedupe against `02-2345-6789`. Adds CHECK `members_phone_valid_tw_mobile` and CHECK `payments_amount_valid … NOT VALID` | Existing 0.00 and negative INCOME rows are **kept**. But because the CHECK is NOT VALID, **any later UPDATE of such a row fails**: `UPDATE payments SET notes='audit'` on the 0.00 row → `violates check constraint "payments_amount_valid"`, and the same for a status change on the −5 INCOME row. In the code only the Stripe webhooks update payment rows, and only PENDING online rows, so the risk is low (S4). Phone formatting is overwritten, as intended. Every run, reruns included, **rewrites `members` under ACCESS EXCLUSIVE** (DROP/ADD of a stored generated column): use a maintenance window. The conflict listing is capped at 20 | yes (data md5 and schema dump identical on rerun) | :342, **no comment** (0017 has the maintenance-window and conflict note; 0022 does not) | no |
| 0023 salary audit | Adds `approved_by_user_id`, `paid_by` and `paid_by_user_id` (`IF NOT EXISTS`). Rows in every status keep their values. The new columns are NULL for the existing APPROVED and PAID rows: there is no backfill, so legacy slips show no "approved/paid by user" | no loss. **Naming drift:** the inline `REFERENCES` produce `salary_records_*_fkey`, while the schema expects `*_users_id_fk` / `*_employees_id_fk`. So the runbook's `db:push` afterwards **is not a no-op**: it drops and re-adds 3 FKs (`push-on-migrated.log`). That is harmless but contradicts the "must report no changes" check. A second push → `No changes detected` | yes | :343, no comment | no |

- **Full rerun:** running 0011→0023 a second time, and 0021–0023 a third time, gives the same `pg_dump --data-only` md5 and a 0-line `--schema-only` diff. REPRODUCED.
- **Drift:** I compared the old schema + migrations against a fresh `db:push` (`drift.diff`, sorted). The differences are:
  - the `uuid-ossp` extension (as in r4)
  - the 3 FK names from 0023
  - `payments_amount_valid` is NOT VALID on the migrated database and validated on a fresh push

  drizzle-kit does not detect the NOT VALID difference, and the constraint stays NOT VALID after push. No functional drift otherwise.
- **Runbook (`docs/deployment-runbook.md`):** 0021–0023 are at :341–343, in order, after 0020 and before `db:push`. None of the pre-flight warnings asked about were added:
  - 0015 can leave a gym with no admin: the note at :353–357 still only covers platform passwords
  - 0014 skips customised job titles: no warning
  - Chrome/Chromium is required for PDFs: not in the runbook. Only `backend/README.md:5` says it
  - the storage note at **:93 still says "required for contract signing and activation"**. This contradicts `backend/README.md:5` ("Without a configured bucket these documents are stored in PostgreSQL"). **Not corrected.**
- **CI** still does **not** replay any of 0012–0023 (the loop covers 0004–0011 only).
- **Claim "0021–0023 re-runnable; 0022 lists member codes and stops on malformed or colliding phones": TRUE.**

## C. Mutation checks
**Method:** each backend run creates a fresh database, runs `db:push`, then the full backend vitest. Runs after the first three use `--bail 1`; every catch below was checked to be an `AssertionError`, or an exception in the test body, at the listed line. Frontend runs are the full frontend vitest. Control: the unmutated suites are green (1,667 / 1,855).

**Mutants that were r4 survivors**

| Mutation | Caught by (file:line) | Status |
|---|---|---|
| C02 `canSeeSalary` always true | `permission-escalation.test.ts:85` | caught (was NOT CAUGHT in r4) |
| C03 push allow-list → `endsWith('googleapis.com')` | `member-push.test.ts:164` | caught (new) |
| C04 `phoneTakenByOther` without normalisation | — | **NOT CAUGHT**. Probably equivalent: input is normalised by the schema and the DB index backs it up |
| C05d1 `/api/users` opened to vice_manager as well | — | **NOT CAUGHT**. Only `staff` is tested as refused |
| C05d2 manager sees accounts of other branches | `users.test.ts:261` | caught |
| C05d3 manager sees admin accounts | `users.test.ts:261` | caught |
| C05d4 manager may create an admin or an unlinked account | `users.test.ts:277` | caught |
| C05d5 manager employee scope ignores the branch | `users.test.ts:261` | caught |
| C08b termination-refund lock removed | `contracts-lifecycle-real-db.test.ts:221` | caught (new, deterministic `pg_locks` ordering) |
| C11c notification sender branch check removed | `front-desk-workflow.test.ts:145` | caught |
| C17b computed work-hours bound removed | `hr-attendance-shifts.test.ts:222` | caught |
| C21 roll-call window not read from settings (control: r4 caught it) | — | **NOT CAUGHT, a regression.** The `attendanceCloseHours: 8` settings case in `coach-classes.test.ts` was replaced by the D5 back-fill case |
| C26 FE `typeof Notification` guard removed | `useWebPush.test.ts:12` | caught, but by `TypeError … reading 'permission'` thrown in the test body, not by an `expect` |
| C27 FE `/entry` → home `checkAuth` removed | `member-app/app/pages/entry.test.ts:46` | caught |

**Guards new in this round**

| Mutation | Caught by (file:line) | Status |
|---|---|---|
| G1a employee-code advisory lock removed | `employees.test.ts:170` (`[500, 201]` vs `[201, 201]`) | caught, REPRODUCED (2/2 runs) |
| G1b manager removed from `POST /api/employees` | `permission-escalation.test.ts:156` | caught |
| G3a `protectedUser` check removed (manager → peer manager or admin) | `permission-escalation.test.ts:136` | caught |
| G3b peer **level** editable (`>=` → `>`) | — | **NOT CAUGHT** (no test edits an unlinked same-level employee) |
| G3c create at peer level | `permission-escalation.test.ts:129` | caught |
| G2a lock keyed per account, not source | `auth.test.ts:68` | caught |
| G2b reset-password does not unlock | `users.test.ts:961` | caught |
| C19a / C19b lock minutes / attempts hard-coded | `auth.test.ts:71` / `:67` | caught |
| E1 staff login: unknown account → distinct 404 | `auth.test.ts:92` | caught |
| E2 member login: unknown account → distinct 404 | `member-auth-routes.test.ts:380` | caught |
| G4a manual entry not branch-restricted | `check-ins.test.ts:122` | caught |
| G4c phone and e-mail in the POST check-in member | `check-ins.test.ts:149` | caught |
| G4b phone and e-mail added to the check-in list/detail selects | — | NOT CAUGHT (no PII assertion on GET) |
| G5 empty permission config fail-open again | `role-permissions.test.ts:151` | caught |
| G6a SQL text in 500s + `branch_id` unvalidated | `hr-attendance-shifts.test.ts:265` | caught |
| G6b `branch_id` unvalidated | `hr-attendance-shifts.test.ts:265` | caught |
| G6c **only** the 500 message leaks `error.message` | — | **NOT CAUGHT**. No test reaches a 500, so the leak is guarded only by validation |
| G7 coach login without the tenant filter | `coach-auth.test.ts:134` (test body `TypeError`, login returned no coach) | caught |
| G8 global e-mail pre-check reinstated | `users.test.ts:1109` | caught |
| G9 lead conversion requires a phone again | `leads-convert.test.ts:79` | caught |
| F15a zero amount allowed by the API | `payments-real-db.test.ts:431` (500 vs 400; the DB CHECK still rejects) | caught |
| F15b sub-cent amount allowed by the API | `payment-routes.test.ts:660` (500 vs 400) | caught |
| F13a/b JS normaliser without `00886` / `8860` | `members.test.ts:146` | caught |
| F13c/d SQL generated column without `00886` / `8860` | `members.test.ts:155` | caught |
| D42a manager cannot approve own slip | `hr-attendance-shifts.test.ts:448` | caught |
| D42b approve any branch | `hr-attendance-shifts.test.ts:446` | caught |
| D42c pay any branch | `hr-perf-coupon-gaps.test.ts:250` | caught |
| D42d manager cannot pay | `hr-attendance-shifts.test.ts:447` | caught |
| C09 non-manager self-approval (single and batch) | `hr-attendance-shifts.test.ts:395` | caught |
| D5a coach completion deadline reinstated | `coach-classes.test.ts:697` | caught |
| D5b coach may mark after the deadline | `coach-classes.test.ts:690` | caught |
| D5c desk cannot back-fill after the deadline | `coach-classes.test.ts:694` | caught |
| D45a self-delete allowed | `users.test.ts:840` | caught |
| D45b self-deactivate allowed | `users.test.ts:714` | caught |
| D45 self-demotion / last-admin guard | — | **not implemented** (probe below) |
| D44 full refund → contract CANCELLED | — | **not implemented** (probe below) |
| D46 front-desk restrictions | — | **not implemented** (probe below) |
| P1 password digit rule removed (`newPasswordSchema`) | — | **NOT CAUGHT** |
| P2 password minimum 8 → 6 in `newPasswordSchema` | — | **NOT CAUGHT**. The settings-driven `passwordLengthError` is tested (r4 C22) but the static schema rules are not |
| N1 FE `/admin/settings` opened to staff in the navigation table | — | **NOT CAUGHT** (the table test covers 9 role/path pairs) |
| N2 FE route middleware guard removed (`middleware/auth.ts:9`) | — | **NOT CAUGHT**. The "front desk opening the employee URL is blocked" claim has no unit test |
| N3 FE menu filter removed (`layouts/default.vue:221`) | — | **NOT CAUGHT** |
| N4 FE job-title read grants ignored | `staff-navigation.test.ts:22` | caught |
| N5 FE unknown route defaults open (payroll rule removed) | `staff-navigation.test.ts:17` | caught |

**Note on G1a:** it was caught in both runs (`logs/mut/G1a-run1.log`, `logs/mut-queue-G1a2.txt`). The test is still a 2-request race, so its strength depends on timing.

**Result:** 58 mutants. 45 caught, 12 not caught, plus 3 decisions not implemented (D44, D45 self-demote, D46).
- Probably equivalent: C04.
- Real test gaps: **C21 (regression), C05d1, G3b, G4b, G6c, P1, P2, N1, N2, N3**.
- All r4 survivors except C04 are now caught: C02, C03, C05d, C08b, C11c, C17b, C26, C27.

**Probe of decisions 44, 45 and 46.** Private test `probe-src/zz-r5-probe.test.ts`, run twice on `gym_nexus_r5_mig_probe`, results in `logs/probe-d44-46.json`. REPRODUCED. A role `staff` user whose job title grants members, payments and contracts:
- `GET /api/members/export` → 200
- `DELETE /api/leads/:id` → 200
- `POST /api/payments {paymentType:"REFUND"}` → 201
- `PATCH /api/members/:id {status:"SUSPENDED"}` → 200, and `{status:"BANNED"}` → 200

**So decision 46 is not implemented.** Front desk can still export, delete leads, refund, suspend and ban.

Decision 44: a full refund (1 + 999 of 1,000) → 201, but the contract stays `ACTIVE` with `paymentStatus` `PAID`. `paidAmount` stays `1000.00` after the refunds. **Not implemented.**

Decision 45, tested with the only admin of the tenant:
- self-deactivate → 400
- self-delete → 400
- **self-demote to manager → 200, and the role is now `manager`**

That leaves the gym without an admin. **Partly implemented.**

Decision 43, by code read: `job-titles.ts:82,98,121` and `tenant.ts:227` (`PATCH /settings`) are still `requireRole('admin')`. But the FE menu (`staff-navigation.ts`) opens `/admin/roles` and `/admin/settings` to a manager. **Partly implemented** (plans and users yes; job titles and settings no).

## D. Deleted or weakened tests since r4 (`vitest list` per file: `logs/count-diff.txt`)
- **Totals:** backend 1,639 → 1,667 (80 → 81 files; new `coach-makeup.test.ts`). Frontend 1,837 → 1,855 (112 → 116 files; new `staff-navigation`, `entry`, `measurements/index`, `useWebPush` tests).
- No `.skip`, `.only`, `.todo`, `skipIf` or `xit`. `vitest.config.ts` is unchanged in both trees (timeouts 30 s, coverage thresholds the same). `ci.yml`: only the curl flag above.
- The test diff removes 29 `expect` lines and adds 114. The removals that follow a deliberate behaviour change:
  - manager payroll approve/pay 403s → allowed own branch, 404 other branch (decision 42)
  - `users` "reject non-admin" → "reject staff" (decision 43)
  - member `NO_PASSWORD_SET` 400 and the 403 `ACCOUNT_LOCKED` sequence → a generic 401, identical to an unknown account (enumeration fix)
  - `payments-real-db` `staffPayment(…, 0)` → 201 is removed (F15)
  - `rate-limiter` "account budget across IPs" → "source budget" (G2)
  - `role-permissions` vice_manager `/api/payments` → `/api/payroll/salary-records`

  `hr-tenant-scope` replaced the "xlsx starts with PK" check with real workbook parsing that asserts `病假 2 天`, which is **stronger**.
- **Weakened:** `coach-classes.test.ts` "completes an overdue session" no longer sets `attendanceCloseHours: 8`. The settings-driven roll-call window is now untested (C21 survives). The D5 case that replaced it is good, but it should have been added next to the old one, not instead of it.
- Sample of 12 new or changed tests:

| Test | Verdict |
|---|---|
| `coach-auth.test.ts:124` shared e-mail/code scoped to gym | strong (catches G7; covers slug, env fallback and an unknown gym) |
| `contracts-lifecycle-real-db.test.ts:186` concurrent refund vs cancel | strong (orders the requests deterministically through `pg_locks`; catches C08b) |
| `employees.test.ts:163` concurrent employee codes | medium-strong (caught G1a in 2 of 2 runs, but it is a 2-request race) |
| `hr-attendance-shifts` "−1 / 25 hours" check-out correction | strong (catches C17b) |
| `hr-attendance-shifts` "manager approving own and branch salaries" | strong (catches D42a/b/d and C09) |
| `hr-attendance-shifts:263` malformed shift filters | strong for validation; does not pin the 500 body (G6c) |
| `leads-convert.test.ts:75` lead without a phone | strong (G9) |
| `members.test.ts` `+8860` / `00886` / overlong mobile, API + direct DB | strong (F13a–d) |
| `payment-routes.test.ts:654` invalid amounts | medium: mock-DB test, but it does catch F15b; F15a is caught by the real-DB test |
| `permission-escalation.test.ts:77` vice_manager salary masking | strong (C02) |
| `users.test.ts:234` manager limited to own-branch linked accounts | strong (C05d2–5); no vice_manager or HR refusal case (C05d1) |
| FE `staff-navigation.test.ts` | weak-medium: checks a 9-row table only; the middleware and menu that use it are untested (N1–N3) |
| FE `entry.test.ts` / `useWebPush.test.ts` | strong / medium (C26 fails only through an exception) |

## E. Time zones
- Backend: `TZ=UTC` **1,667 / 1,667** and `TZ=America/Los_Angeles` **1,667 / 1,667** (`logs/be-test-tz-*.log`).
- Frontend: not rerun. `frontend/vitest.config.ts` (unchanged) forces `TZ=Asia/Taipei`, so a TZ run tests nothing new (as in r4).

## F. Claims

| Claim | Verdict | Evidence |
|---|---|---|
| PR CI: three e2e jobs pass, only CodeQL red | TRUE (69456b0, 13aac5f, PR head dc9f04c) | `gh` check runs, §A |
| CodeQL #30–32 hash an OAuth nonce, PKCE S256 challenge, test digest | TRUE | `member-oauth.ts:223`, `:329`; `tests/oauth-provider-fixture.ts:7` |
| Regression tests for salary masking, push allow-list, termination/refund lock, notification sender, work-hours bound | TRUE | C02, C03, C08b, C11c, C17b caught |
| `/api/users` manager limited to own-branch linked employees; other branches, unlinked and admin excluded | TRUE (tests catch C05d2–5). Opening it to vice_manager would go unnoticed (C05d1) | §C |
| FE tests for missing `Notification` and `/entry` → home auth; removing each guard fails | TRUE (C26 through a TypeError, C27 through an assertion) | §C |
| G4 cross-branch member code refused, no phone or e-mail returned | TRUE for the POST (G4a, G4c caught) | §C |
| G1 manager creates employees; decision 42 own-branch approve/pay incl. own slip; G3 peer manager/admin not RESIGNED | TRUE (G1b, D42a–d, G3a caught). G3b (same-level unlinked peer) untested | §C |
| G2 lock per account and source; reset unlocks | TRUE | G2a, G2b caught |
| D5 desk back-fills, then the coach completes | TRUE | D5a–c caught |
| "Everything else fixed" (G5–G9, F13, F15, menus, password rules) | PARTLY | G5–G9, F13, F15 caught. Password schema rules untested (P1/P2). Route guard and menu filter untested (N1–N3). G6 relies on validation only (G6c). I did not test the emergency phone, whitespace inputs, measurement tabs or payroll export behaviour beyond the existing tests |
| Totals: backend 1,667, frontend 1,855, all pass | TRUE (on the working tree) | §A |
| 0021–0023 re-runnable; 0022 lists member codes and stops | TRUE. Caveats: 0022 rewrites `members` under ACCESS EXCLUSIVE on every run; 0023 FK names make the next `db:push` non-empty; 0.00 legacy payments become un-updatable | §B |
| Decision 43 | PARTLY (code read): job titles and settings PATCH are still admin-only | §C |
| Decision 44 | NOT YET (REPRODUCED) | probe |
| Decision 45 | PARTLY: self-delete and self-deactivate are refused; self-demotion of the last admin → 200 (REPRODUCED) | probe |
| Decision 46 | NOT YET (REPRODUCED) | probe |

## Questions
- Should `payments_amount_valid` be validated after legacy 0.00 rows are cleaned up, or should the runbook say how to correct them? Under NOT VALID they cannot be edited.
- Should 0023 name its FKs as drizzle does, so the runbook's `db:push` stays a no-op?
- `paidAmount` stays at the gross amount received after refunds (probe). Is that intended, or should it net out refunds?
- Should a manager be shown `/admin/roles` and `/admin/settings` while the API still refuses their writes (decision 43)?

## Cleanup
- No servers or containers were started.
- I stopped my mutation runners myself. Their PIDs were killed and the clones restored and diffed clean, once when switching to `--bail` and again at the end. No process of mine is left.
- Dropped `gym_nexus_r5_mig_{a,push,hr,muta,mutb,mutc,mutd,probe}`.
- Left `gym_nexus_r5_tests` (CI/TZ database) and the clones `r5-tests/gym`, `mutA–D` and `probe` for re-runs.
