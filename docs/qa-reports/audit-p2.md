# Acceptance audit: P2 #21–28 (test infrastructure)

Auditor: independent, against SNAPSHOT `/private/tmp/claude-501/s/467711425742/scratchpad/snapshot/gym`. Date 2026-12-09.
Evidence folder: `/private/tmp/claude-501/s/467711425742/scratchpad/audit-p2/` (`logs/`, `mutate.sh`, `fakedate.mjs`, `vitest.audit.config.mts`, `mut/` private mutation copy).
DBs used: `gym_nexus_audit_p2`, `hr_audit_p2` only. Shared QA stack not used. Labels: REPRODUCED (twice) / SEEN ONCE / CODE-READ.

## 1. Verdict table

| # | Verdict | Evidence | Missing for PASS |
|---|---|---|---|
| 21 Revenue journey E2E | **PASS** (caveat: CI runs it only on PRs) | `frontend/e2e/17-revenue-lifecycle.spec.ts` (new). It runs in the `admin-web` Playwright project (`playwright.config.ts:38` ignores only coach/member dirs), and CI starts MinIO for signatures (`ci.yml:159-175`). No `page.route` mocking. I ran it against my own stack (backend :18456, admin :13401, MinIO :29402, seeded audit DB): **1 passed, twice** (REPRODUCED). Steps asserted: member created (`status`, `joinDate`, :26); DRAFT contract dates and amounts (:42); 2 payments, PARTIAL then PAID, with amounts and date (:44-51); activation without a signature returns 400 (:53-55); signature stored and the PNG bytes read back from storage (:57-63); activate, contract ACTIVE + member ACTIVE (:65-67); pause adds 7 days to endDate (:69-71); resume restores endDate (:72); renew creates a DRAFT with start, end and amount, old contract untouched (:74-82); transfer: original TRANSFERRED, recipient contract ACTIVE, 300 fee payment (:84-92); real UI check-in deducts one class, 10→9, checked in the API and the DB-backed detail (:94-108). | It does not run on push to `main` (`ci.yml:127` `if: github.event_name == 'pull_request'`, older than this change). Not covered: pause with elapsed days, contract_logs rows, payment/activation of the renewal draft, receipt numbers. Contract/payment creation goes through the API, not the UI forms. Remote CI never ran. |
| 22 Coach roll-call E2E on real backend | **PASS** | `frontend/e2e/coach-app/coach-classes.spec.ts` has no `page.route` (grep). The fixture inserts real rows (`backend/tests/e2e-coach-fixture.ts`). The test marks one member attended and checks the booking `ATTENDED` + `countDeducted` and the pass going 5→3 (countDeduction 2), with the other booking unchanged (:75-84). Marking no-show again checks `NO_SHOW`, `countDeducted:false` and the pass back to 5 (refund) (:86-93). All read through the staff API. Ran it twice on my stack: **5/5 passed both times** (REPRODUCED). | The old mocked test for "503 → 點名待同步 queued state survives reload" was deleted with no real replacement, so the offline roll-call UI path lost its E2E (a unit test at composable level remains). The filter tests (:33-62) still check only `aria-pressed`. |
| 23 FE/BE field-contract tests | **PARTIAL** | New `backend/src/api-contracts/*.ts` (6 files) are used by the routes, at runtime for requests and as `satisfies` types for responses (`coach-classes.ts:255,401`, `member-check-in.ts:328`, `coach-students.ts:284,475`). Six frontend test files parse fixtures/bodies with them (`schema.parse(body)).toEqual(body)`). Mutation results are in §4: 5 of 8 valid mutations went red (2 by test, 1 only by backend `tsc`); 3 survived. | Only 6 member/coach areas are covered. **admin-web (payments, contracts, check-in, the money paths) has none**: its fixtures are still hand-written. A renamed field is caught only if a test fixture sends it: renaming optional `targetDate`/`notes` survived. A frontend type/read-side rename (`types/coach.ts class_name`) survived because no page test reads it. |
| 24 Date bomb removed | **PASS** for the target file; **new bomb found elsewhere** | Fixtures now come from `localToday()`/`addMonths()` (`contracts-transfer-…test.ts:88-90`). File under a fake JS clock: 2027-04-15 → 40/41, 2030-01-01 → 40/41. The one failure (`:346` expected 409, got 201) is a JS-clock vs DB-`now()` artefact: the route compares `sessionDate = JS today` with `… <= now()` in Postgres (`contracts.ts:1054-1055`). Full backend suite under both clocks: 7 failed / 1540 passed. Baseline at 2027-04-15 was 19 failed. The remaining 6 are the same artefact family the baseline already listed (member-reviews ×4, member-app-endpoints cancel, war-room contract-analytics). SEEN ONCE per clock. | **Frontend date bomb**: `apps/admin-web/app/pages/contracts/[contractId].test.ts:247-249` (fixture `endDate: '2027-11-01'`, lines 76-77/104) fails from about 2027-11-02. Fake clock 2027-12-15 and 2030-01-01: 1 failed / 1818 passed (`expected … to contain '2027年11月2日'`). Misleading but harmless: `contracts-lifecycle-real-db.test.ts:54-55` ACTIVE fixture `endDate '2026-12-31'` (22 days away; passes under 2030). Other literals are 2099/2098, a 2032 shift day (passes under a 2033 clock) or validation-only. DB-clock-relative bombs could not be simulated (DB `now()` not shifted). |
| 25 Vitest pinned to Asia/Taipei | **PASS** | `frontend/vitest.config.ts:8` `process.env.TZ = 'Asia/Taipei'`. `TZ=America/Los_Angeles`: 111 files, **1819/1819 passed**. `TZ=UTC`: 1819/1819 (baseline: 7 failed under LA). SEEN ONCE each. | none |
| 26 401 / session-expiry coverage | **PASS** | New `packages/shared/utils/sessionExpiry.test.ts` runs the real member and coach `useSessionFetch`: 401 → failed refresh → `clearTokens`, `clearQueue`, `clearCache`, `clearNuxtState` once each, `navigateTo('/login')`. Admin: `core/useFetch.ts` passes `expireSession` to the shared `useFetch(onUnauthorized)` (`packages/shared/composables/useFetch.ts:85`); tested in `core/useFetch.test.ts:28-44`. All 6 mutations went red (§4). | Admin policy covers only the `useFetch` client. `useUsers.ts:94`, `usePermissions.ts:64` and the CSV exports (`usePayments.ts:290`, `useReports.ts:280`, `hr/usePayroll.ts:327`) still use raw `fetch` with no 401 → login handling. |
| 27 Real-PG tests: billing, expiry, ECPay, LINE Pay | **PARTIAL** | billing-cron.test.ts was rewritten to use the real DB (no `vi.mock`): 6 tests (monthly/yearly/null price, run twice → 1 invoice, period advanced, usage row; duplicate invoice number → period unchanged and another sub still billed; cancelled/not-due not billed). cron-real-db.test.ts:35 adds 7/3/1-day reminders + email once + dedup. payments-real-db.test.ts:180 adds ECPay (invalid MAC refused, valid MAC credits once on replay, contract ACTIVE) and :202 LINE Pay (bad signature 401, capture only on confirm, repeat confirm captures once; only the outbound `fetch` is stubbed). Mutations: billing WHERE ×2, ECPay MAC, LINE signature and expiry dedup all went red. | **Expiry WHERE mutant (`endDate = target` → `<= target`) is not caught by any assertion.** The suite went red only because leftover notifications broke the fixture cleanup FK (incidental). Billing without its transaction survived. No real-DB ECPay/LINE Pay test for an amount below what is due or for concurrent duplicate delivery (Stripe has both). |
| 28 Admin tests type-checked + enforced coverage thresholds | **PASS** (thresholds are tight ratchets, global only) | `apps/admin-web/nuxt.config.ts:296` test exclusion removed. `tsc -p .nuxt/tsconfig.app.json --listFilesOnly` lists **61/61** admin `*.test.ts`. Admin typecheck exit 0. Thresholds: backend `vitest.config.ts:16` 74/61/67/75 against measured 75.02/62.31/68.75/76.59; frontend `vitest.config.ts:30` 40/29/34/41 against measured 42.04/30.20/35.18/43.12. CI runs `bunx vitest run --coverage` in both jobs (`ci.yml:82,121`), so the thresholds are enforced. A drop of about 1–2 points fails. | Thresholds are global only. A critical file (auth, offline, payments) can fall to 0% as long as the total stays above the bar. No per-file or per-directory floors. |

## 2. Run results (snapshot, CI-mirrored)

| Step | Result |
|---|---|
| backend `bun run lint` / `typecheck` / `typecheck:tests` | exit 0 / 0 / 0 |
| backend `db:push` ×2 | second push `[i] No changes detected` |
| backend `bunx vitest run --coverage` | **77 files, 1547 passed, 0 failed, 0 skipped** (REPRODUCED: coverage run + JSON run). Coverage 75.02 / 62.31 / 68.75 / 76.59. Thresholds met |
| hr-business-logic build + vitest | 3 files, 49 passed |
| hr-service install/build/migrate/vitest (HR_TEST_DATABASE_URL set) | 4 files, 20 passed, 0 skipped. The first attempt failed `tsc` (`Cannot find module '@gym-nexus/hr-business-logic'`) because the snapshot's copied dependency had no `dist/`. After the CI-equivalent `bun install` it was green. This is an environment issue, not a code issue |
| frontend `bun run lint` | **exit 1: 1 error, 6 warnings** (below) |
| frontend `nuxi typecheck` admin / member / coach | exit 0, 0 `error TS` each |
| frontend `bunx vitest run --coverage` | **111 files, 1819 passed, 0 failed** (with the foreign `apps/*-qa` copies excluded, see caveats). Coverage 42.04 / 30.20 / 35.18 / 43.12. Thresholds met |
| `TZ=America/Los_Angeles` / `TZ=UTC` | 1819/1819 / 1819/1819 |
| Target E2E (own stack, no shared ports) | revenue 1/1 (×2), coach-classes 5/5 (×2) = **6/6**, matching the claim |
| frontend `bun run build` | NOT RUN |

### Counts compared with the claim and the baseline
- **Backend: 1547 measured, 1591 claimed, 1598 baseline.** I cannot reproduce the developer's 1591 (44 more than I get from the same snapshot). Diff of test IDs against the baseline JSON: 70 IDs removed, 19 added. 5 of each are the same `hr-attendance-shifts` tests with random UUIDs in their names, so the net change is 65 real removals and 14 additions:
  - 49 `payment-service.test.ts` tests (`createPayment`/`getPaymentStatus`/`processRefund`/checkout creation/`getErrorMessage`). **Justified**: those functions were deleted from `services/payment.ts`, and the baseline found no route that calls them (dead code).
  - 16 mocked `billing-cron.test.ts` tests, replaced by 6 real-DB tests. **Mostly justified.** Lost cases: "tenant not found → skip", "updateUsageRecords with no branches → 0 counts", "one tenant's error does not stop the others".
  - Added: billing 6, payments-real-db 2, cron-real-db 1, coach-classes/leads-convert/member-measurements/member-profile/members 1 each.
- **Frontend: 1819 measured, 1817 claimed, 1808 baseline.** +11 against the baseline (sessionExpiry 2, useFetch 401 1, plus schema/fixture tests). The 2-test gap to the claim is unexplained and minor.

### Failing tests and lint (verbatim) with cause
Tests: none fail on the real clock (backend, frontend, hr, E2E target).
Frontend lint (`bun run lint`; CI `frontend` job fails at this step):
```
apps/coach-app/app/pages/account/notifications.vue
  14:22  error  'useSessionFetch' is not defined  no-undef
apps/coach-app/app/pages/classes/[id].vue
  93:15  warning  Expected a linebreak before this attribute  vue/first-attribute-linebreak
  94:1   warning  Expected indentation of 14 spaces but found 8 spaces  vue/html-indent
  95:1   warning  Expected indentation of 14 spaces but found 8 spaces  vue/html-indent
  95:32  warning  Expected 1 line break before closing bracket, but no line breaks found  vue/html-closing-bracket-newline
  95:33  warning  Expected 1 line break after opening tag (`<button>`), but no line breaks found  vue/multiline-html-element-content-newline
  95:37  warning  Expected 1 line break before closing tag (`</button>`), but no line breaks found  vue/multiline-html-element-content-newline
```
Cause: the new untracked coach page `pages/account/notifications.vue` (coach notifications feature, not P2) is the first `.vue` file to call the `useSessionFetch` auto-import directly. `frontend/eslint.config.mjs` keeps a hand-written globals list that does not include it. The warnings come from the modified `coach-app/pages/classes/[id].vue` (also not P2). Because lint runs before the tests, **the frontend CI job is red and never reaches the coverage thresholds** until this is fixed. Backend lint is clean.

## 3. Date-bomb experiments (#24)
Command: `FAKE_NOW=<date> NODE_OPTIONS="--import audit-p2/fakedate.mjs" bunx vitest run …` (shifts JS `Date` only; Postgres `now()` is real).
- Target file: 2027-04-15 → 1 failed / 40 passed. 2030-01-01 → 1 failed / 40 passed. The failure is the clock-mix artefact at `:346` described in the table.
- Full backend suite: 2027-04-15 → 7 failed / 1540 passed. 2030-01-01 → the same 7. Baseline (2027-04-15) was 19 failed, 13 of them the genuine bomb, which is gone.
- `hr-requests`, `bookings`, `contracts`, `contracts-lifecycle-real-db` and `cross-tenant-404` under 2033-01-01 → 145/145 passed.
- Frontend under 2027-12-15 and 2030-01-01 → 1 failed (`[contractId].test.ts` "renews after confirmation…"), a **new real bomb** that fires about 2027-11-02.

## 4. Mutation results
Private copy `audit-p2/mut/gym` (rsync of the sources; `node_modules` symlinked; workspace `@gym-nexus/shared` re-linked to the copy). Runner: `audit-p2/mutate.sh` restores the file from the snapshot after each run. Diff + output for each: `audit-p2/logs/mut-<name>.log`. Sanity runs with no mutation were green (frontend 159/159 targeted tests, billing 6/6).

| Mutation | Command | Result |
|---|---|---|
| M1 backend contract `coach-session.ts` `class_name`→`className` | vitest useCoachClasses.test.ts | **RED** (fixture parse fails at import) |
| M7 backend route `coach-classes.ts:239` `class_name`→`session_name` | `tsc --noEmit` | **RED** (TS1360 on `satisfies`). No runtime test would catch it |
| M3 backend contract `createGoalSchema.targetDate`→`dueDate` | vitest useGoals.test.ts | **SURVIVED** (38/38). No fixture sends targetDate |
| M4 frontend `useGoals.ts` `notes`→`note` | same | **SURVIVED** (38/38) |
| M4b frontend `useGoals.ts` `goalType`→`goal_type` | same | **RED** (2 failed) |
| M6 frontend `useNotificationPreferences.ts` `smsFallback`→`smsFallbackEnabled` | vitest useNotificationPreferences.test.ts | **RED** |
| M6b same, `quietHours.start`→`startTime` | same | **RED** |
| M5 frontend `coach-app/types/coach.ts` `class_name`→`className` | vitest apps/coach-app | **SURVIVED** (148/148). A coach-app typecheck was not run on the mutant |
| (M8 `useStudents.ts` param rename) | — | invalid mutant (type-only), discarded |
| S1 member `useSessionFetch` drop `clearQueue()` | vitest sessionExpiry/useFetch/sessionFetch | **RED** |
| S2 coach `useSessionFetch` drop `navigateTo('/login')` | same | **RED** |
| S3 shared `useFetch` drop `if (401) onUnauthorized()` | same | **RED** (admin useFetch 401 test) |
| S4 admin `expireSession` drop `navigateTo('/login')` | same | **RED** |
| S5 admin `expireSession` drop `clearSession()` | same | **RED** |
| S6 shared `sessionFetch` drop `await expire()` | same | **RED** (both apps) |
| B1 billing `lte(periodEnd, today)` → `lte(periodEnd, today+1)` | vitest billing-cron.test.ts | **RED** |
| B2 billing drop `status='active'` filter | same | **RED** |
| B2b billing remove `db.transaction` | same | **SURVIVED** (6/6). The insert fails before the update, so the tested failure path does not need the transaction |
| B3 ECPay drop `verifyECPayWebhook` | vitest payments-real-db.test.ts | **RED** |
| B4 LINE Pay drop `verifyLinePayWebhook` | same | **RED** |
| B5 expiry `eq(endDate, target)` → `endDate <= target` | vitest cron-real-db.test.ts | **No assertion failed** (8/8 tests passed). The suite went red only because `afterAll` cleanup hit FK `notifications_branch_id_branches_id_fk` from extra notifications. Counted as weak |
| B6 expiry drop dedup check | same | **RED** |

## 5. CI review (`.github/workflows/ci.yml`)
- The YAML parses (Ruby `YAML.load_file`; jobs: backend, frontend, e2e, hr-service, docker). There is no `continue-on-error`. The only `|| true` is `ci.yml:112` on a `grep` in the typecheck loop; it is benign because the loop checks the log afterwards. No secrets are used. The MinIO credentials are throwaway values local to the runner. The MinIO image is pinned by digest.
- Coverage thresholds are enforced: `bunx vitest run --coverage` in backend (:82) and frontend (:121).
- `frontend` job, new step (:96-98): installs backend deps so frontend tests can import `backend/src/api-contracts` (zod). It is correct (its own working-directory overrides the job default).
- **E2E runs only for `pull_request`** (:127). Pushes to `main` never run the revenue or roll-call E2E. This line is older than this change, but it limits #21/#22.
- e2e `admin-web` matrix: MinIO on 127.0.0.1:29000; `S3_COMPATIBLE_ENDPOINT` is empty for the other apps, where `R2_*` keys are set but unused (`files.ts:30` needs an endpoint). That is fine. The coach spec needs `DATABASE_URL` and the backend `node_modules` inside Playwright. Both are present (job env :147, install :156).
- Current state: the frontend job would fail at lint (coach notifications page). Remote Actions have not run.

## 6. New weaknesses introduced
1. The offline roll-call E2E (503 → "點名待同步" survives reload) was deleted without a real-backend replacement (S3).
2. The field-contract layer gives a false sense of coverage. It skips admin-web, and optional fields not present in fixtures can be renamed silently (M3/M4 survived) (S3).
3. Thresholds sit 1–2 points under current coverage and are global only. They block large regressions but not the loss of a critical file's coverage (S4).
4. The expiry-reminder test does not pin down the WHERE clause. Only an incidental cleanup FK error showed the mutant. It should assert "no reminder for other contracts / other days" (S3).
5. The E2E specs import backend source (`backend/src/utils/report-dates`, `backend/src/db` through the coach fixture). Playwright now depends on backend deps and a direct DB connection, which couples frontend E2E to backend internals. Acceptable, but say so in docs.
6. The revenue spec creates members/plans every run and never cleans up. Fine on CI's fresh DB, but data accumulates on a shared local DB.

## 7. Questions
- The developer reports 1,591 backend tests. The snapshot gives 1,547 (77 files). Was their "copy with only this change applied" a different tree (for example with `payment-service` tests still present)?

## 8. Caveats / side effects
- Two foreign directories, `frontend/apps/member-app-qa` and `coach-app-qa`, appeared inside the snapshot at 10:47, after it was taken. Another agent created them (a `verify-pwa` log names them). They are not in the user's change list. Vitest's `**/*.test.ts` picks them up: my first run showed 8 failed files, `TSCONFIG_ERROR … apps/coach-app-qa/.nuxt/tsconfig.json`. I excluded them through `audit-p2/vitest.audit.config.mts`. All frontend numbers above exclude them.
- In the snapshot I ran `nuxi typecheck` (it regenerates `apps/*/.nuxt`, which the QA-stack `nuxt dev` processes also use), `bun run build` for hr-business-logic (`dist/`) and `bun install` in hr-service (refreshed its copied dependency). I wrote no source files.
- The JS fake clock does not move Postgres `now()`, so DB-clock-relative bombs are unverified.
- Not run: frontend `bun run build`, backend bootstrap-SQL diff/legacy replay steps, the full E2E suites, the docker job.
- Cleanup: I stopped my backend (:18456), admin (:13401) and coach (:13403) dev servers by recorded PID, and stopped and removed container `audit-p2-minio`. The DBs `gym_nexus_audit_p2` (seeded, with E2E rows) and `hr_audit_p2` are left in place.
