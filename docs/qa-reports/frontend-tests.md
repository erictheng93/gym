# Frontend Vitest audit (read-only), repo /Users/eric/Documents/Code/gym/frontend

Legend: VERIFIED = I ran it or read the cited lines. INFERRED = reasoned, not executed.
Scratch evidence: /private/tmp/claude-501/s/467711425742/scratchpad/frontend-tests/ (vitest-run.log, vitest-la.log, lint.log, tc-*.log, cov/coverage-final.json, agg.txt, drift.txt, drift.mjs).
Local machine TZ is +0800 (Taipei); CI is ubuntu (UTC).

## 1. Run results

CI job `frontend` (.github/workflows/ci.yml:84-120): `bun install --frozen-lockfile` -> `bun run lint` -> per-app `bunx nuxi typecheck` loop -> `bunx vitest run` -> `bun run build`. (Build not run: not asked and it needs nothing here, but I did not run it.)

| Command (cwd) | Result | Duration | Status |
|---|---|---|---|
| `bunx vitest run` (frontend/) | Test Files 110 passed (110); Tests 1808 passed (1808); 0 failed, 0 skipped, 0 todo | 6.95s (7.3s wall) | VERIFIED |
| `bun run lint` (= `eslint .`) | exit 0, no output | 4.5s | VERIFIED |
| `bunx nuxi typecheck` in apps/admin-web | exit 0, 0 `error TS` | 6.5s | VERIFIED |
| same, apps/member-app | exit 0, 0 `error TS` | 3.6s | VERIFIED |
| same, apps/coach-app | exit 0, 0 `error TS` (re-run with explicit `exit=0`) | 2.5s | VERIFIED |
| `TZ=UTC bunx vitest run` | 110/110 files, 1808/1808 pass | - | VERIFIED |
| `TZ=Asia/Taipei bunx vitest run` | 1808/1808 pass | - | VERIFIED |
| `TZ=America/Los_Angeles bunx vitest run` | **7 failed** (see 2) | - | VERIFIED |

Each typecheck prints one non-fatal warning (tc-admin-web.log:1): `[Vue] Resolve plugin path failed: vue-router/volar/sfc-route-blocks ... ERR_PACKAGE_PATH_NOT_EXPORTED`. Exit code stays 0 and ci.yml:103 only fails on crash-without-`error TS`, so CI is green, but the volar route-block plugin is not loaded (INFERRED: `<route>` blocks not type-aware).

Static greps: no `.skip/.todo/.only/.skipIf/xit/xdescribe` anywhere in `*.test.ts` (grep over apps, packages, tests: 0 hits) VERIFIED. No test file with zero `expect` (per-file it/expect counts, tests-stat.txt) VERIFIED. No test `vi.mock`s or `stubGlobal`s its own unit (selfmock.mjs: no hits) VERIFIED. Vitest config excludes only node_modules/dist/.nuxt/e2e and root `test-*.spec.ts` (vitest.config.ts:14-27); no test file is silently excluded VERIFIED (all 110 `*.test.ts` run; no `*.spec.ts`/`.js` tests exist).

## 2. Failures (verbatim)

Default environment (CI-equivalent UTC and local Taipei): none.

Timezone portability, only reproducible with `TZ=America/Los_Angeles` (vitest-la.log), VERIFIED:

```
FAIL apps/member-app/app/composables/useBookings.test.ts > formatBookingDate > should format date with day of week
AssertionError: expected '1/14 (週二)' to match /1\/15/15
FAIL apps/member-app/app/composables/useWorkouts.test.ts > formatDate > should format date with day of week
AssertionError: expected '1/14 (週日)' to contain '1/15'
FAIL .../useWorkouts.test.ts > formatDate > should format another date correctly
AssertionError: expected '1/20 (週六)' to contain '1/21'
FAIL .../useWorkouts.test.ts > computed properties > hasWorkoutToday should return true when workout exists today
AssertionError: expected false to be true // Object.is equality
FAIL apps/admin-web/app/pages/contracts/[contractId].test.ts > renews after confirmation and redirects to the new draft
AssertionError: expected '...新合約開始日：2027年11月1日，續約金額：NT$30,000' to contain '2027年11月2日'
FAIL .../[contractId].test.ts > extends through extendContract with the entered days
AssertionError: expected '...新結束日期2027年11月10日...' to contain '2027年11月11日'
FAIL apps/admin-web/app/pages/payments/new.test.ts > records the payment with exactly the backend createPaymentSchema fields
AssertionError: expected "vi.fn()" to be called with arguments: [ { contractId: 'contract-1', ... } ]
```
Meaning: these tests build dates from `new Date('YYYY-MM-DD...')`/local-vs-UTC mixes and only pass in UTC and UTC+8. Not a CI break; a latent fragility (a developer in the Americas gets 7 red tests). The business rules (contract end date, payment date, "today" for workouts) are Taiwan-calendar rules, so the fix is tests that pin `TZ=Asia/Taipei` in vitest config (global `process.env.TZ`).

## 3. Coverage per app/package

Command (frontend/): `bunx vitest run --coverage --coverage.reportsDirectory=<scratch>/cov --coverage.reporter=json --coverage.reporter=text-summary --coverage.all=true --coverage.include='apps/**/*.{ts,vue}' --coverage.include='packages/**/*.{ts,vue}'`. Output went to the scratch dir, not the repo. The repo config has v8 coverage but **no thresholds and no `include`**, and CI never runs coverage (ci.yml:117-118), so without `include` unloaded files are not even counted. Aggregated by script (agg.mjs) excluding .nuxt, tests, .d.ts, config. VERIFIED.

Whole run: Statements 40.92% (9248/22595), Branches 29.74% (5259/17679), Functions 34.03%, Lines 41.94%.

| Area | Source files | Files with 0 stmt coverage | Statements | Branches |
|---|---|---|---|---|
| apps/admin-web | 176 | 98 | 42.1% (5713/13563) | 33.6% (3546/10561) |
| apps/member-app | 95 | 65 | 43.1% (2288/5306) | 28.1% (1212/4312) |
| apps/coach-app | 35 | 27 | 23.6% (458/1943) | 7.3% (131/1787) |
| packages/shared | 18 | 6 | 69.1% (631/913) | 54.8% (265/484) |
| packages/ui | 27 | 18 | 30.3% (158/522) | 25.5% (105/412) |
| packages/hr-core | 19 | 19 | 0.0% (0/137) | 0.0% (0/96) |
| packages/hr-composables | 9 | 9 | 0.0% (0/211) | 0.0% (0/27) |

Largest untested files (uncovered statements, all 0% covered): admin-web pages/checkin/index.vue (371), pages/hr/leaves.vue (251), pages/leads/[leadId].vue (226), pages/admin/member-analytics.vue (225), member-app pages/profile/index.vue (179), admin pages/admin/tenants/[tenantId].vue (175), pages/reports/index.vue (168), layouts/default.vue (159), coach-app pages/students/[id].vue (159), member-app pages/index.vue (158), admin composables/useUsers.ts (154), pages/hr/attendance.vue (154), pages/leads/index.vue (152), coach-app pages/classes/[id].vue (111), pages/schedule/index.vue (108), pages/index.vue (105), member-app pages/login.vue (112), pages/fitness/goals/[id].vue (133), pages/profile/security.vue (126). Full top-40 in agg.txt.

Well covered (stmts/branches): shared useOfflineSyncCore 90%/88%; sessionFetch 87%/82%; deviceRefresh 86%/62%; shared useFetch 100%/92%; admin useApi 96%/96%; useContracts 97%/82%; usePayments 94%/72%; useAuthV2 92%/77%; useCheckin 79%/65%; member useAuthSession 97%, useAuthTokens 94%, useBookings 83%/75%; coach useCoachTokens 94%, useCoachSession 89%, useCoachClasses 77%/56%.

## 4. Inventory tables

Counts: source files (excl. tests/.d.ts) vs files with >0 statement coverage ("touched") vs dedicated `*.test.ts` files located in that dir. VERIFIED (find + coverage-final.json).

### admin-web (apps/admin-web/app)
| Area | Files | Touched by a test | Dedicated test files | Notes |
|---|---|---|---|---|
| pages | 76 | 23 | 19 | Tested: login, members index/new, plans/new, contracts new+[contractId], payments index/new, branches new/detail-edit, classes/bookings, leads/new, campaigns/new, hr employees new+edit, job-titles, schedules, makeup, payroll/[recordId]. Untested: checkin, dashboard index, members/[memberId], classes/[classId], reports*, hr attendance/leaves/payroll index/generate/performance, admin/*, war-room |
| composables | 42 | 31 | 29 | Untested: useUsers, usePermissions (also no importers except a type, see 6), useTenant, useConfirm, useToast, useLeaveRequests (hr), core/useFetch re-export |
| components | 24 | 10 | 8 | Untested: QrScanner, ConfirmDialog, ToastContainer, VerificationMethodSelector, TenantQuotaCard, dashboard/LiveFeed, CheckinHeatmap, BranchComparison, admin/* |
| stores | 0 | - | - | No Pinia/stores in any app (state is `useState`) |
| utils | 10 | 5 | 3 | Untested: googleSheets (98 stmts), export-list, api-helpers |
| schemas (zod) | 13 | 6 | 0 | contract/employee/coupon/payroll/performance/api-response schemas 0% |
| middleware | 1 | 1 | 1 | auth.test.ts |
| layouts/plugins/app/error | 5 | 0 | 0 | default.vue 159 stmts untested |

### member-app (apps/member-app/app)
| Area | Files | Touched | Dedicated tests | Notes |
|---|---|---|---|---|
| pages | 25 | 1 | 1 | Only auth/complete-profile. No test for login (OTP/password), index, bookings, classes, profile/*, fitness/* |
| composables | 27 | 23 | 25 test files | Untested: useSessionFetch (the 401 wiring, 10 stmts), useSentry, useTheme, useToast. Offline, auth, bookings, classes, check-in QR, payments, contracts, goals, issues, workouts, reviews, push all have tests |
| components | 21 | 3 | 3 | Tested: SkeletonLoader, EmailChangeCard, PhoneChangeCard. Untested: BookingCard, ClassSessionCard, WeeklySchedule, ReviewFormModal, SocialLoginButtons, OfflineSyncIndicator, ErrorBoundary |
| schemas | 9 | 1 | 1 | Only issue.schema tested; auth/booking/goal/measurement/profile/review/workout schemas 0% |
| utils | 2 | 2 | 2 | apiHelpers, debounce |
| middleware/layouts/plugins | 5 | 0 | 0 | auth middleware (middleware/auth.ts) untested |

### coach-app (apps/coach-app/app)
| Area | Files | Touched | Dedicated tests | Notes |
|---|---|---|---|---|
| pages | 14 | 0 | 0 | classes/[id] (roll-call UI), schedule, students/[id], lesson plans, login: none tested |
| composables | 10 | 7 | 7 | Untested: useOfflineSync (queueMarkAttendance/queueCancelClass wiring), useSessionFetch, useToast |
| components | 4 | 0 | 0 | ExerciseList, ExerciseDisplay, OfflineSyncIndicator |
| utils | 1 | 1 | 1 | debounce |
| middleware | 1 | 0 | 0 | auth middleware untested |

### packages
| Package | Files | Touched | Test files | Notes |
|---|---|---|---|---|
| shared | 18 | 12 | 3 (sessionFetch, deviceRefresh, formatters) | useOfflineSyncCore covered only indirectly via member-app tests; useApi/useTenant/useBranding 2-7%; useApi has no importers in apps (INFERRED dead) |
| ui | 27 | 9 | 6 (form components `__tests__`) | DataTable/DataPagination/AppModal/EmptyState etc. untested; useDebounce, usePagination untested |
| hr-core | 19 | 0 | 0 | `time-calculations.ts` (67 stmts) and `leave-calculations.ts` (69 stmts) pure functions with zero tests |
| hr-composables | 9 | 0 | 0 | see 6: nothing in apps imports either hr package |
| tests/integration | 1 file | - | auth-workflow.integration.test.ts | Re-tests useAuthV2 with the same fixtures as admin-web/app/composables/useAuth.test.ts (near duplicate) |

## 5. Critical-behaviour verification

| Behaviour | Covering test (file:line) | Would it catch a regression? | Gap |
|---|---|---|---|
| Shared `sessionFetch`: 401 -> refresh -> retry once, late-401 identity check | packages/shared/utils/sessionFetch.test.ts:10-36 (late 401, same/other member/session), :57-67 (access cookie expired, refresh then retry with new header) | Yes for retry and identity logic; real `createSessionFetch` runs, only `$fetch` stubbed | Refresh returning `false` -> `expire()` (sessionFetch.ts:41-44) not tested; removing `await expire()` there passes. 401 with no header and no code (sessionFetch.ts:36) untested |
| Expire only after a retried request is also denied | sessionFetch.test.ts:47-55 | Yes | - |
| Business/transport errors keep session | sessionFetch.test.ts:38-45 (503, TypeError, 401 WRONG_PASSWORD) | Yes | - |
| `refreshDevice` multi-tab lock / claim / cookie replacement | packages/shared/utils/deviceRefresh.test.ts:14-73 (Web Locks coalescing, session switch -> 409, claim release with real fake-indexeddb, no-IDB fallback) | Yes, strongest auth test in repo | Only the `member` app key tested; no test for 15 s `waitForRotationMs` expiry path (deviceRefresh.ts:112) or `navigator.onLine === false` (:89); deviceRefresh branch cov 62% |
| Member token refresh, concurrent 401 share one refresh | apps/member-app/app/composables/useAuthTokens.test.ts:105-172 (asserts URL, body, cookie rotation, `fetch` called once for 3 callers) | Yes; mocks only `$fetch`/cookies | - |
| Coach token refresh | apps/coach-app/app/composables/useCoachTokens.test.ts:125-190 | Yes (same pattern); snake_case body/response matches backend coach-auth.ts:57,293,351 | - |
| Per-app `useSessionFetch` expire wiring (clear tokens, `clearNuxtState`, wipe queue+cache, redirect /login) | none. `vitest.setup.ts:86` globally stubs `useSessionFetch` as a plain `$fetch` passthrough, and member/coach `useSessionFetch.ts` have 0% coverage | **No**: deleting `clearQueue()` or `navigateTo('/login')` (member-app useSessionFetch.ts:7-11, coach identical) breaks nothing | **P0**. It also means every composable test (useBookings, useCoachClasses, ...) bypasses the 401 path entirely |
| Member session load / offline profile cache / 401 discard | useAuthSession.test.ts:238-330 (nested /me mapping, future renewal vs current contract, offline same-member only, 401 discards) | Yes | middleware/auth.ts of member-app untested (public pages, SSR skip, redirect) |
| Admin auth (Lucia cookie session): login/logout/checkAuth recovery | apps/admin-web/app/composables/useAuth.test.ts:1-340 + tests/integration/auth-workflow.integration.test.ts:1-188 (real useAuthV2 + real session-storage, only fetch mocked) | Yes | Duplicate fixtures in two files. No global 401 -> /login handling exists in shared useFetch.ts (only a 404 branch at :136) or any admin composable, hence no test; middleware/auth.test.ts covers only navigation-time check |
| Offline queue core: FIFO, dependent mutations, retries, temp-id resolution, multi-tab wait, logout flush | apps/member-app/app/composables/useOfflineSync.indexeddb.test.ts:62-690 (real fake-indexeddb, real `useOfflineSyncCore`): ordering :516-690, max retries :449, offline no-op :401, logout :295-352 | Yes: strong; core cov 90% stmts / 88% branches | `useOfflineSync.test.ts:210-238` and `:158-180` are "does not throw" smoke tests. Workout queue helpers (useOfflineSync.ts:48-72) only tested for rejecting without IndexedDB (test.ts:241-262) |
| Coach `useOfflineSync` wrapper (queueMarkAttendance/queueCancelClass, dbName, headers) | none (coach useOfflineSync.ts 0%); useCoachClasses.test.ts:104-112 replaces it with a mock | No | **P1**: wrong URL/`type`/`optimisticId` in coach queue (coach useOfflineSync.ts:23-48) would pass all tests |
| Coach roll-call: POST attendance, offline fallback | apps/coach-app/app/composables/useCoachClasses.test.ts:263-349 | Partly: URL, method, body asserted (:272-281, :310-320); queue fallback on network error asserted (:323-335) | `isOnline` hardcoded true (test.ts:104) so the direct "offline -> queue" branch (useCoachClasses.ts ~:240) is never run; `Idempotency-Key` header (useCoachClasses.ts:269,318) never asserted; fixtures stale (see 7); no page test for classes/[id].vue |
| Coach lesson plans CRUD/copy | useLessonPlans.test.ts:73-330 | Yes for URLs/bodies | Endpoint response shapes are hand-written |
| Admin check-in (manual + QR) | apps/admin-web/app/composables/useCheckin.test.ts:72-200: POST /check-ins body for MANUAL and `{qrToken}` (:160-181), same-day repeat not double counted (:93), refusal reasons (:107, :183), empty scan (:193), latest-ending contract pick (:143) | Yes for the composable; fixtures are written "in the exact wire format" (test.ts:11-14) and match backend createCheckInSchema (backend/src/routes/check-ins.ts:133-143) | **P0/P1**: pages/checkin/index.vue (371 stmts) and QrScanner.vue have no test: branch picker, scan result display, error UI, COUNT_BASED "no sessions left" UI unverified |
| Contract create form + validation | pages/contracts/new.test.ts:111-300 (real page mounted: step validation :143-165, non-positive amount :200, signature required :223, camelCase body :233, COUNT_BASED :269, failure path :282) | Yes: mounts real SFC | `vi.stubGlobal` of 11 composables; the form's zod/`useFormValidation` is not independent (page-level only). contract.schema.ts 0% |
| Contract detail actions (activate/pause/renew/extend) | pages/contracts/[contractId].test.ts | Yes, but 2 tests are TZ-fragile (see 2) | |
| Payment form | pages/payments/new.test.ts:77-150 (exact backend createPaymentSchema fields :93, REFUND :115, requires contract :127, backend rejection :141) | Yes; body matches backend/src/routes/payments.ts:137-151 | TZ-fragile (:93) |
| Zod form validation | composables/core/useZodFormValidation.test.ts, useFormValidation.test.ts (39 tests), packages/ui form `__tests__` | Yes for the generic composable | Domain schemas (contract/employee/coupon/payroll/performance; member auth/profile/measurement/goal/workout/review) have no tests |
| Member booking: list, book, cancel, 2h cancel rule, Taiwan end-time past split | useBookings.test.ts:101-215 (:170 end-time split), :221-355 (POST body {sessionId, contractId} :231, DELETE :304), :418-480 (canCancel 2h) | Yes; matches backend member-bookings.ts:118,141 | Idempotency-Key on DELETE (useBookings.ts:~308) not asserted; BookingCard/ClassSessionCard/pages/bookings untested; formatBookingDate TZ-fragile |
| Member QR check-in token | useCheckInQr.test.ts | Yes (expiry/regeneration) | no component/page test |
| hr-core time/leave calculations | **none**. `packages/hr-core/src/utils/time-calculations.ts` and `leave-calculations.ts` 0% | No | Moot in production (nothing imports hr-core, see 6), but if adopted, zero safety |
| Attendance late/early/overtime (what admin actually uses) | admin-web/app/composables/hr/useAttendance.test.ts:21-70+ (59 cases, `new Date('2025-01-15T09:30:00')` local) | Yes for arithmetic of the local copy | Hardcodes 9:00 and 18:00 and uses browser-local `getHours()` (useAttendance.ts:194-206): not tenant policy, not Taiwan TZ; no test pins TZ, so a browser in another zone computes different lateness silently (INFERRED) |

## 6. Weak / stale tests

VERIFIED unless marked.
- **Stale docs**: frontend/PHASE2_TEST_STATUS.md claims "930/930 tests, 43 files, admin-web 22 / member-app 15" (header lines 1-14); reality is 1808 tests in 110 files. frontend/PHASE2_TESTING_SUMMARY.md claims 100% business coverage (lines ~225-226) while measured statement coverage is 41%.
- **Smoke-only tests** (no behaviour): member-app/app/composables/useOfflineSync.test.ts:158-180, :210-238 ("should not throw", `expect(() => setupListeners()).not.toThrow()` twice, one under a different name `loadPendingCount`). `not.toThrow()/toBeDefined()` appear 134 times across app tests (grep), mostly benign. `toHaveBeenCalled()` without args 236 times.
- **Existence-only**: member-app/app/components/SkeletonLoader.test.ts:15 `expect(wrapper.exists()).toBe(true)` (the only such, but adjacent assertions are real).
- **Stale fixtures that cannot fail**: coach-app useCoachClasses.test.ts:14-55 builds classes in an old booking-centric shape (`member`, `contract`, `is_charged`, `booked_by`, `branch_name`) but the backend list returns session-centric rows (`class_name`, `session_date`, `current_count`, `bookings[{member_name,...}]`: backend/src/routes/coach-classes.ts:224-243) and the pages read `class_name` / `bookings[].member_name` (coach pages/classes/index.vue:66-67, index.vue:20,164). The composable is a pass-through, so tests pass on a shape the server no longer emits. `CoachSession` type vs fixture is not checked because fixtures are untyped.
- **Global test setup distorts reality** (vitest.setup.ts): line 86 stubs `useSessionFetch` (bypasses 401/refresh in every app's composable tests); lines 170-181 replace `computed` with a non-reactive getter, `watch` with an inert `vi.fn()`, `onMounted` with immediate call, plus `useAuth`, `useToast`, `useErrorHandler`, `useRuntimeConfig`. Watcher-driven logic (admin useTheme.ts:51, useMemberPicker.ts:21, usePermissions.ts:173) cannot be exercised in composable tests; page tests must re-stub real `computed/watch/onMounted` (contracts/new.test.ts:11-16 says so). All three apps share admin-web's alias map (`~` -> admin-web, vitest.config.ts:44-53), so member/coach tests resolve `~/...` into the wrong app if they ever use it (INFERRED: they currently use relative imports).
- **Near-duplicate**: tests/integration/auth-workflow.integration.test.ts and admin-web useAuth.test.ts share fixtures and flows; the "integration" test is just the same unit with real session-storage.
- **Dead/misplaced test helper**: admin-web/app/composables/test-utils.ts is imported by nothing (grep for `composables/test-utils`, `./test-utils`: 0 hits; the `test-utils` matches are all `@vue/test-utils`). It lives in `app/composables/`, so Nuxt auto-registers `mockApi, mockToast, mockUseState, ...` as global auto-imports (apps/admin-web/.nuxt/imports.d.ts:40) and the file imports `vitest`. Harmless today (tree-shaken, unused) but any production reference to those names would pull vitest into the bundle.
- **Typecheck blind spot**: admin-web/nuxt.config.ts:296-307 excludes `**/*.test.ts` from tsconfig, so ci.yml:97's "app + test code" is only true for member-app and coach-app (their generated tsconfig has no test exclusion). 29+19+... admin test files (the largest suite) are linted but not type-checked. Eslint-clean + vitest-green only.
- **Timezone-fragile tests**: 7, listed in section 2.
- **No coverage gate**: vitest.config.ts coverage block has no `thresholds`, no `include`; CI never runs coverage. Coverage can fall to 0 on any area unnoticed.
- **Dead code with tests nowhere**: packages/hr-core and packages/hr-composables are listed in apps/admin-web/package.json:15-16 but grep over apps/*/app, nuxt.config.ts finds no import of them; admin-web uses its own composables/hr/*. 28 files, 348 statements, untested and unused (INFERRED dead). Likewise shared/composables/useApi.ts has no importer; admin-web usePermissions.ts has only a type import (components/NoEmployeeWarning.vue:8).

## 7. Mock-data dependence (`mockApi`)

- `mockApi` is defined at admin-web/app/composables/test-utils.ts:11 as `{login, logout, request: vi.fn()}`. It is **test-only scaffolding, not production mock data**: no `.vue`/`.ts` outside tests references it (grep `mockApi` hits only that file and .nuxt/imports.d.ts), and nothing even imports test-utils (see 6). VERIFIED.
- Production code has no mock/fixture/demo data paths: grep for `mock|fixture|demo data|sample|fake|dummy|hardcod` in apps/*/app and packages (excluding tests/test-utils) returns only Sentry `...SampleRate` settings. VERIFIED. vitest coverage config excludes `**/mockData/**` but no such directory exists.
- Do tests validate mocks rather than API contracts? Mixed:
  - Composable tests mock the transport (global `mockFetchInstance` from vitest.setup.ts:35-48 for admin; `$fetch` stub for member/coach) and feed hand-written responses. The good ones assert URL, method and body, and several state that their fixtures follow backend routes (useCheckin.test.ts:11-14; payments/new.test.ts:93 "exactly the backend createPaymentSchema fields"; contracts/new.test.ts:233). These would fail if the frontend request drifted from what was recorded, but they do **not** fail if the backend changes, because no fixture is derived from backend types/schemas (no shared types, no contract test, no zod parse of responses; admin schemas/api-response.schema.ts is 0% covered and unused in tests).
  - Where fixtures were never refreshed (coach classes, see 6) the tests are pure mock verification.
  - Admin shared `useFetch` itself (the real fetch layer) is tested properly against a stubbed global `fetch` (admin core/useFetch.test.ts, `vi.unmock` at :13): URL building, body, error mapping, 404-to-null, non-JSON error.

## 8. API contract drift (static)

Method: script (drift.mjs) builds the backend route table from `backend/src/app.ts` mounts plus each route file (646 routes), then checks every literal-path call (`apiFetch/sessionFetch/$fetch/readItems/createItem/...`) in admin-web, member-app and coach-app against method+path. Result: **0 true mismatches**. The script's 13 raw hits were false positives: `leave_requests`/`makeup_requests` PATCH are registered in a loop (backend/src/routes/hr-requests.ts:161-184), shift_schedules/employee_shifts use named exports (shift-schedules.ts:250,289,329,462,506,532), `/api/data` is a JSDoc example (member-app utils/apiHelpers.ts:42,110). Collection-style `readItems('attendances'|'leave_balances'|...)` map to `/${collection}` (shared useFetch.ts:120) and all exist (hr-requests.ts:167,218,228; attendances.ts:124).

Field/shape checks (frontend reader -> backend producer), all VERIFIED:

| # | Call | Frontend | Backend | Result |
|---|---|---|---|---|
| 1 | POST /api/check-ins `{memberId, branchId, contractId, checkInMethod}` | admin useCheckin.ts:231 | check-ins.ts:133-143, response `data.contract.{remainingCounts,countDeducted}` :395-415 | OK |
| 2 | POST /api/check-ins `{qrToken, branchId?}` | useCheckin.ts:74-82 | check-ins.ts:136,141 (refine allows qrToken alone) | OK |
| 3 | GET /api/members/:id/contracts | useCheckin.ts:281, usePayments.ts:259 | members.ts:389 | OK |
| 4 | POST /api/bookings/:id/attend `{attended}` -> `data.remainingCounts` | useClassBookings.ts:141 | bookings.ts:268-287 (`strict()` schema, returns `data:{remainingCounts}`) | OK |
| 5 | POST /api/payments body | usePayments.ts:197-207 | payments.ts:137-151 | OK |
| 6 | GET /api/dashboard/overview fields | useHomeDashboard.ts:18-23 | dashboard.ts:160-204 (members/contracts/revenue/checkIns) | OK |
| 7 | GET /api/reports/revenue -> `data.total` | useHomeDashboard.ts:70,89 | reports.ts:227-298 | OK |
| 8 | GET /api/dashboard/sms-coverage | useHomeDashboard.ts:106 | dashboard.ts:205 `requireRole('super_admin','admin')` | OK (frontend comment says admins only) |
| 9 | /api/leads CRUD, /:id/convert, /stats/summary | useLeads.ts:151-306 | leads.ts:251-512 | OK |
| 10 | /api/payroll generate -> `{generated,skipped}`, batch-approve -> `approved_count` | usePayroll.ts:255,295 | hr-payroll.ts:361,402-403,547 | OK |
| 11 | PATCH /api/leave_requests/:id `{action,notes}` | hr/useLeaveRequests.ts:201 | hr-requests.ts:184 (loop-registered) | OK |
| 12 | POST /api/member/otp/refresh `{refreshToken}` -> `data.accessToken/refreshToken` | member useAuthTokens.ts:93-99 | member-otp.ts:435-495 | OK |
| 13 | POST /api/coach/auth/refresh `{refresh_token}` -> `access_token/refresh_token` | coach useCoachTokens.ts:91-101 | coach-auth.ts:57,293,351 | OK |
| 14 | GET /api/member/me nested `member/branch/contracts[].plan.type` | useAuthSession.ts:13-44 | member-profile.ts:225-283 | OK |
| 15 | GET /api/member/check-in/qr-token -> `data.expiresAt` | useCheckInQr.ts:54-56 | member-check-in.ts:309-333 (`data:{token,expiresAt,ttlSeconds}`) | OK |
| 16 | POST/DELETE /api/member/bookings | useBookings.ts:246,306 | member-bookings.ts:118,141 (`data.booking`) | OK |
| 17 | POST /api/coach/classes/:id/attendance `{attended,notes,class_record}` | useCoachClasses.ts:267 | coach-classes.ts:405-418 | OK |
| 18 | GET /api/coach/classes -> `class_name`, `bookings[].member_name` | pages/classes/index.vue:66-67 | coach-classes.ts:224-243 | OK in production code; **test fixtures stale** (section 6) |
| 19 | PUT /api/member/notifications/preferences, PATCH /api/member/push/preferences, PUT /api/member/reviews/:id | member composables | member-notifications.ts:206, member-push.ts:207, member-reviews.ts:342 | OK |

Observations (not mismatches): backend registers `/stats/summary` and `/stats` for workouts and `/progress` + `/stats` for measurements (member-workouts.ts:232,409; member-measurements.ts:231,334); frontend uses `/stats` for both: fine. Backend `/dashboard/overview` has no `draft` count; frontend derives it from `/contracts?status=DRAFT` (useHomeDashboard.ts:69): fine.
Residual risk: only path/method and a sample of response fields were checked; no full field-by-field comparison for ~40 composables, and nothing in the test suite would catch a backend rename.

## 9. Prioritised missing tests

**P0**
1. member-app and coach-app `useSessionFetch` expire wiring. Mount the real `useSessionFetch()` with fake `useAuthTokens`/`useOfflineSync`; first 401 `UNAUTHORIZED`, `refreshAccessToken` false: assert `clearTokens`, `clearNuxtState`, `clearQueue`, `clearCache` each called once and `navigateTo('/login')`. Also: refresh true + retry still 401 -> same expiry. Remove the setup.ts:86 stub for those files via `vi.unmock`/unstub.
2. sessionFetch.ts:41-44: `refreshAccessToken` resolves false and refresh cookie unchanged -> `expire()` called and original error rethrown; and when the refresh token changed meanwhile -> `expire()` NOT called.
3. Admin check-in page (pages/checkin/index.vue): mount, scan a valid QR -> member name and "remaining sessions" shown; backend refusal (`QR Code 已過期...`) renders the message and does not append to list; COUNT_BASED with 0 left disables manual check-in; branch required for staff without branch.
4. Admin mid-session 401 behaviour: decide and test (currently shared useFetch.ts has no 401 handling): a 401 from any `apiFetch` should clear session and `navigateTo('/login')`; today only navigation triggers `checkAuth`.
5. Pin `TZ=Asia/Taipei` in vitest.config.ts (`test.env`/globalSetup) and add the TZ matrix case to CI (or fix the 7 tests).

**P1**
6. Coach roll-call page (pages/classes/[id].vue): mark attended / no-show, shows queued badge when `queued: true`; plus `useCoachClasses.markAttendance` with `isOnline=false` asserts `queueMarkAttendance(bookingId, data, key)` and no `$fetch`; assert `Idempotency-Key` header present and equals the queued key.
7. Coach `useOfflineSync`: real wrapper with fake-indexeddb: `queueMarkAttendance` stores POST `/api/coach/classes/:id/attendance`, `type:'attendance'`, `optimisticId`, `Idempotency-Key`, sync replays it with `X-Coach-Token` (header from `useCoachTokens().getAuthHeader`).
8. Refresh the coach fixtures (useCoachClasses.test.ts:14-55) to the session-centric shape and type them as `CoachSession`; add one test that renders `pages/classes/index.vue` from that fixture.
9. Member booking flow page tests: pages/bookings (list, cancel disabled <2h, offline queued cancel), classes page book flow with `ClassSessionCard`; assert Idempotency-Key sent on DELETE (useBookings.ts:306-309).
10. Member and coach `middleware/auth.ts`: public `/login` passes; no token -> `/login`; SSR skip; valid token -> pass.
11. Domain zod schemas: member auth/profile/goal/measurement/workout/review/booking and admin contract/employee/coupon/payroll/performance: valid/invalid boundary tables (phone format, TW national ID, negative amounts, date order), and one test that the page shows the schema message.
12. Offline core edges: deviceRefresh `waitForRotationMs` expiry (deviceRefresh.ts:112), `navigator.onLine===false` TypeError (:89), `coach` app key; offline workout create/update/delete queue round trip (useOfflineSync.ts:48-72) with fake-indexeddb.
13. Add `thresholds` and `coverage.include` to vitest.config.ts and run `vitest run --coverage` in CI so regressions in auth/offline/contract files are gated (e.g. per-file thresholds for those).
14. Type-check admin-web tests (remove test exclusion in nuxt.config.ts:299-305 or add a `tsconfig.test.json` target) so ci.yml:97 claim holds.

**P2**
15. hr: either delete packages/hr-core and hr-composables (unused) or add `time-calculations`/`leave-calculations` tests (late with grace, overnight shift, leave across weekends, annual leave tiers, carry-over, `validateLeaveRequest`); make `useAttendance.calculateLateMinutes` use policy/Taiwan time and test with `TZ` pinned.
16. Pages with 0% and business risk: hr/leaves.vue, hr/attendance.vue, hr/payroll index/generate, leads/[leadId], members/[memberId], classes/[classId], layouts/default.vue (nav permission gating), admin/tenants/*.
17. UI package: DataTable/DataPagination/AppModal accessibility and emit tests; member AccessibleModal/ErrorBoundary.
18. Replace smoke assertions (useOfflineSync.test.ts:210-238) with observable effects (listeners registered, `pendingCount` updated after `online` event) or delete them; delete or move `test-utils.ts` out of `app/composables`; update/delete PHASE2_TEST_STATUS.md; dedupe the integration test vs useAuth.test.ts or make it span real `middleware/auth.ts` + `useAuth`.
19. Contract test layer: generate response fixtures from backend zod/Drizzle types (or add OpenAPI snapshot) so frontend fixtures cannot silently drift (coach classes already did).

## 10. Could not do / caveats
- `bun run build` (CI step) not run. Playwright e2e out of scope (other agent). No test required a live stack/DB: none were skipped for that reason; all vitest tests are fully mocked, so nothing is "needs live stack" within this suite (the contract checks were static only).
- Coverage numbers come from v8 on source `.vue` SFCs with `coverage.all/include` flags I supplied; the repo's own config would report fewer files.
- "Would it catch a regression" judgements are from reading assertions, not mutation testing (no mutation tool run): INFERRED except where noted.
- git status at end: clean (no tracked/untracked changes); `backend/coverage/` and `frontend/.nuxt`, `apps/*/.nuxt` are git-ignored and pre-existing; `nuxi typecheck` re-generated `.nuxt` (ignored). No `frontend/coverage` created.
