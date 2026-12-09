# Gym Nexus E2E audit (Playwright, chromium headless, local dev servers)
Environment: backend tsx :8056 (ENABLE_CRON=false RELAX_RATE_LIMITS=true) on fresh seeded DB gym_nexus_qa; frontends = `nuxt dev` :3001/2/3; non-CI mode (config: retries 0, fullyParallel, default workers = 5 on this 10-core Mac). No tests or app code were modified. Raw output: /private/tmp/claude-501/s/467711425742/scratchpad/qa-stack/pw/ (run 1), pw22/ (run 2), pw3/ (admin re-run); each has *.json, *.log, html-*/ reports.

## 1. Run results per project (VERIFIED, from JSON stats)
| Project | Run 1 (clean DB) | Run 2 (same DB, <15 min later) | Re-run after reset |
|---|---|---|---|
| admin-web | 62 passed, 0 failed/flaky/skipped, 24.2 s | 40 passed, **22 failed**, 164.6 s (rate-limit artefact, below) | 62 passed, 0 failed, 21.2 s |
| member-app | 57 passed, 0 failed/flaky/skipped, 20.9 s | 57 passed, 23.0 s | -- |
| coach-app | 48 passed, 0 failed/flaky/skipped, 15.8 s | 48 passed, 14.7 s | -- |
Not run (CI-only extras, need a production build / webkit): frontend/e2e/device-refresh.mjs, e2e/member-app/offline-production.mjs, e2e/member-app/oauth-production.mjs (.github/workflows/ci.yml:193-206). So "offline cold start" and "OAuth against a real DB" claims in CI are unverified here.

## 2. Failures
Run 1 and the post-reset re-run: none. Hence no flaky tests observed in 3 admin runs / 2 member / 2 coach runs (VERIFIED for those runs only).

Run 2 admin-web: 22 failures = 03-page-smoke.spec.ts:52 (x8: /leads, /leads/new, /leads/analytics, /marketing/coupons(+/new), /marketing/campaigns(+/new), /marketing/reports/roi), 14-dashboard-war-room.spec.ts:11,16,27,31,40, 15-bi-reports.spec.ts:9,18,29,40,67,80,90, 16-reception-checkin-flow.spec.ts:18,24. Verbatim (identical for all):
```
Test timeout of 30000ms exceeded while running "beforeEach" hook.
Error: expect(page).not.toHaveURL(expected) failed
Expected pattern: not /\/login/
Received string: "http://localhost:3001/login"
```
Screenshot/context e.g. qa-stack/pw22/results-admin-web/03-page-smoke-admin-web-頁面載入-leads-顯示「潛在客戶管理」-admin-web/{test-failed-1.png,error-context.md} (no trace: trace is only on-first-retry and retries=0).
Root cause (VERIFIED): backend log shows 10x 429 at 01:32, 10x at 01:33, 2x at 01:34 on POST /api/auth/login after 96 successful staff logins in <15 min. Limit = backend/src/middleware/rate-limiter.ts:70-72 (100/window when RELAX_RATE_LIMITS=true) applied by authRateLimiter 15 min window (:124-128). Deterministic given conditions, not flaky; it is an environment/limit constraint: admin-web alone needs ~62 logins (every test logs in in beforeEach), so two back-to-back runs exceed 100. A UI weakness too: the login page shows no obvious reason to the test (only stays on /login). Mitigation: restart backend (in-memory store) or wait 15 min. CI is unaffected (one run per fresh job).

## 3. Journey coverage per app (precision: S = strong, M = medium, W = weak)

### admin-web (frontend/e2e/*.spec.ts, 62 tests)
- Auth (01-auth-flow.spec.ts): login success + sidebar + email shown (:8-14, S); empty submit message (:16-22, S); wrong credentials (:24-32, M: only `.error-banner` visible, text not asserted); native email validation (:34-43, M); logout clears gn_sess_ctx (:45-54, S); logged-in /login redirects home (:56-61, S); reload keeps session (:63-71, M, see weak list); cleared cookies -> redirect (:73-80, S).
- Members (02-members.spec.ts): search filters by name (:12-19, S); required-field validation (:21-29, M); create member then find by search (:31-43, S but leaves data, unique per run).
- Page smoke (03-page-smoke.spec.ts:9-57): 34 routes each assert only the exact `<h1>` (W by design, documented :4-8) + unauthenticated redirect for 3 routes (:60-66, S).
- War room (14-dashboard-war-room.spec.ts): 4 KPI card titles (:11-14, W titles only), period toggle aria-pressed (:16-25, W), expiry section heading (:27-29, W), JSON export download filename (:31-38, S), HQ branch selector exists (:40-44, M).
- Reports (15-bi-reports.spec.ts): section headings (:9-16, W), expiry link href with mocked API (:18-27, M mocked), period toggle aria only (:29-38, W), stale-response race with mocked revenue (:40-65, S regression test but fully mocked), member analytics labels (:67-78, W), system analytics shows for admin (:80-87, M), non-admin (coach staff) gets 權限不足 (:89-97, S RBAC).
- Reception check-in (16-reception-checkin-flow.spec.ts): page shell (:18-22, W), search 趙小明 -> preview with MEM001 + CON\d{6} contract (:24-36, M; stops before confirm).

### member-app (frontend/e2e/member-app/, 57 tests)
- Login (member-login.spec.ts): form renders (:10-17, W), invalid creds shows error (:19-28, M), forgot-password link (:30-36), success -> / (:38-42, M), phone format validation on OTP tab (:46-54), Google/LINE/Apple callbacks with fully mocked provider + backend, checks verifier hand-off and sessionStorage cleanup (:57-99, S for client logic but 100% mocked), social buttons visible (:100-105, W), unauthenticated / -> /login (:108-114).
- Home/QR (member-entry.spec.ts): QR img visible + MEM001 (:13-16), countdown a11y name (:18-20, W), refresh button exists (:22-24, W), 有效會員 status (:26-30), 3 quick-action navigations (:32-47).
- Contracts (member-contracts.spec.ts): heading, 年費會員 card shows labels 合約編號/有效期間/付款狀態 (:21-28, W labels not values), pause/resume replaced by "see front desk" message (:32-35).
- Bookings (member-booking.spec.ts): tabs render (:15-19, W), my-bookings empty state with mocked API + switch back (:21-31, M mocked).
- Profile (member-profile.spec.ts): header/details seed values (:14-25, S), stats labels (:27-32, W), enter/cancel edit mode (:34-46), phone-change form opens, rejects invalid number client-side, cancel (:48-62), theme buttons exist (:64-68, W), menu links exist (:70-74, W), nav (:76-80), logout button only visible (:82-84, W).
- Complete-profile (member-complete-profile.spec.ts:10-29): no-session guidance; refuses phone owned by another member (real API 409, S).
- Notifications (member-notifications.spec.ts:13-29): sections render; history empty state (both W; no toggle/save).
- Goals / issues / measurements / workouts (member-goals.spec.ts, member-issues.spec.ts, member-measurements.spec.ts, member-workouts.spec.ts): list pages with real seed rows (goals :32-42, issues :21-40, measurements :19-27), tab/period switching, empty states via mocked API (goals :24-30, issues :27-32, measurements :29-36, workouts :28-35), navigation to "new" forms and that their fields are visible (goals :49-56, issues :56-63, measurements :52-61, workouts :60-68). No create/delete/submit anywhere.

### coach-app (frontend/e2e/coach-app/, 48 tests)
- Login (coach-login.spec.ts): form (:14-21), submit disabled until both fields filled (:23-32, S), invalid creds alert (:34-41, M), real login lands on 今日課程 (:43-48, S), persistence on reload (:50-57, S), logout (:59-66, S), 6 routes redirect to /login when unauthenticated (:69-78, S).
- Schedule (coach-schedule.spec.ts): title, nav controls, 7 day cards, today highlighted, "N 堂課" per day, stat labels (:18-46, W/M: structure only, no session content on real data), week prev/next/today navigation (:55-79, S).
- Classes (coach-classes.spec.ts): date strip + status filter pills toggle aria-pressed (:18-47, W: no check that list content changes); roll call: mark 學員乙 attended -> confirm dialog -> UI shows 已出席, then 503 shows 點名待同步 queued state that survives reload (:50-83, S for client offline-queue logic but entirely mocked with fake cookie `coach-test-token` and mocked /api/coach/*); roster text on home and schedule with mocked data (:85-102, M mocked).
- Lessons (coach-lessons.spec.ts): list shell, add link href, segmented control, templates toggle (:15-45, W/M), navigate to /lessons/new and form fields visible (:53-67, W).
- Library (coach-library.spec.ts): shell, filters toggle aria-pressed, add link, form fields (:15-81, W/M).
- Students (coach-students.spec.ts): shell, filter pill aria, Escape clears search (:15-45, W).

## 4. Weak / skipped / risky tests (file:line + why)
Counts (VERIFIED by grep over e2e/*.spec.ts e2e/*/*.spec.ts): test.skip / test.fixme / test.fail = 0; waitForTimeout = 0; `if (await x.isVisible())` conditionals = 0 (README rule honoured). The only `if`s are mock bookkeeping (15-bi-reports.spec.ts:48,50) and the apple/other provider branch (member-login.spec.ts:77).
Weak ones:
1. 03-page-smoke.spec.ts:51-57 - 34 tests assert only an `<h1>`; a page with broken data/API calls/blank body still passes. No console/network error check anywhere.
2. 16-reception-checkin-flow.spec.ts:35 - `/確認入場|今日已入場/` accepts both outcomes; test title (:24) claims "並可入場" but never clicks 確認入場 (file header :6-9 admits read-only). The core check-in write path is untested.
3. 14-dashboard-war-room.spec.ts:11-14,27-29 and 15-bi-reports.spec.ts:9-16,67-78 - labels/headings only; values (revenue, member counts) never asserted, so wrong numbers or an empty dashboard still pass. 14:16-25 and 15:29-38 assert only aria-pressed after click, not that data re-fetched.
4. Mock-heavy tests that bypass the backend: 15-bi-reports.spec.ts:18-27,40-65; coach-classes.spec.ts:50-102 (fake token, all /api/coach/* mocked); member-login.spec.ts:57-99; empty states member-booking.spec.ts:22, member-goals.spec.ts:25, member-issues.spec.ts:28, member-measurements.spec.ts:30, member-workouts.spec.ts:29. They prove UI logic, not contract with the API (the roll-call endpoint is never hit for real).
5. `.or()` either-state assertions that pass with data OR empty state: coach-lessons.spec.ts:31-33,42-44; coach-library.spec.ts:38-40; coach-students.spec.ts:48-50.
6. Filters never verify results: coach-classes.spec.ts:28-47, coach-library.spec.ts:43-59, coach-students.spec.ts:29-35 check aria-pressed only.
7. Display-only "new form" tests (never submit): member-goals.spec.ts:49-56, member-issues.spec.ts:56-63, member-measurements.spec.ts:52-61, member-workouts.spec.ts:60-68, coach-lessons.spec.ts:61-67, coach-library.spec.ts:75-81. member-profile.spec.ts:34-46 edit mode never saved; :82-84 logout button never clicked (admin-web and coach-app do test logout).
8. member-login.spec.ts:46-54 - the "OTP Login" suite only validates phone format; OTP send/verify, resend, wrong/expired code are never exercised. member-login.spec.ts:100-105 and member-entry.spec.ts:18-24, member-profile.spec.ts:64-74 - existence-only checks. member-entry.spec.ts:14 checks QR `<img>` visible, not that it encodes the member/token.
9. 01-auth-flow.spec.ts:24-32 asserts a banner exists but not its text (any error, even a 500, passes). 01-auth-flow.spec.ts:66-67 uses a non-retrying `expect(page.url()).not.toContain('/login')` right after `domcontentloaded` (can pass before a client redirect; the following toHaveURL('/') is what really guards it).
10. 15-bi-reports.spec.ts:60 `waitForLoadState('networkidle')` (discouraged by Playwright; the only wait-ish call).
11. Seed-coupled assertions (break if seed changes; README says so): 趙小明/MEM001/年費會員 (member-contracts.spec.ts:9, 02-members.spec.ts:16-18, member-profile.spec.ts:14-25), goal title '十月每週至少運動 3 次' (member-goals.spec.ts:36), issue titles (member-issues.spec.ts:24,39), measurement date 2026年12月2日 (member-measurements.spec.ts:26) - these come from seed-demo's fixed Dec-2026 data; 16:34 CON\d{6} depends on contract numbering. member-notifications.spec.ts:28 expects an EMPTY history for member1 (INFERRED seed has none; passes today). Stale docs: frontend/e2e/README.md says seed has no class sessions/bookings, but gym_nexus_qa has 43 sessions/74 bookings (psql) and member-booking.spec.ts:3 header says member1 has bookings, so a real booking test is now possible.
12. Timezone inconsistency (INFERRED): coach-classes.spec.ts:56 builds "today" in Asia/Taipei, :90 uses the runner's local date (`en-CA`); would diverge near midnight on a non-Taipei machine.
13. Not idempotent: 02-members.spec.ts:31-43 creates a member every run and never cleans up (re-seed needed for a clean DB; E2E data accumulates).
14. Each of the 62 admin tests logs in via UI in beforeEach (03:46-49, etc.): slow and consumes the 100/15min login budget (see section 2); no storageState reuse.

## 5. Uncovered journeys (no spec found; grep of e2e/ for contracts/payments/booking write calls returns only headings) - priority
### admin-web
P0 (revenue/ledger and the product's core flow)
- Create member (full form incl. detail/edit page) is covered only at 02-members.spec.ts:31-43; member detail/edit/archive: none.
- Create contract: /contracts/new only loads (03-page-smoke.spec.ts:12). No TIME_BASED vs COUNT_BASED creation, no DRAFT -> ACTIVE activation.
- Take payment: /payments/new only loads (03:14); no payment create, partial/refund, receipt/PDF.
- Check-in confirm (16:35 stops before it): QR/barcode check-in, COUNT_BASED decrement, expired/paused/no-contract rejection, double check-in same day.
- Contract status transitions: pause -> resume (end_date auto-extends), renew, transfer, cancel, expiry.
- RBAC/branch isolation: only one role test exists (15-bi-reports.spec.ts:90-97). Manager can't see other branch's data, front-desk permissions, platform admin tenant management (/api/admin/tenants): none.
P1
- Membership plans CRUD (/plans/new load only 03:16-17); class/schedule creation, class bookings management (/classes/new, /classes/bookings load-only 03:19-21).
- Leads: create/convert-to-member (03:36-38 load-only); coupons/campaigns create + apply coupon at payment (03:39-43).
- HR: employee create, attendance, leave approval, payroll generate/export (03:22-35 load-only).
- Change password, session expiry mid-use, report exports other than JSON KPI (14:31-38).
P2
- Branch CRUD, performance reviews, KPI templates, promotions, ROI report data correctness, i18n/theme.

### member-app
P0
- OTP login end to end (send -> read code -> verify; wrong/expired code; rate limit): only phone-format validation at member-login.spec.ts:46-54. Local recipe in STACK.md (email OTP via DB).
- Book a class -> appears in my bookings -> cancel (waitlist, capacity, requires ACTIVE contract; COUNT_BASED deduction at attendance): member-booking.spec.ts:15-31 covers only tab rendering and a mocked empty state; real sessions now exist in the seed.
- Check-in QR actually usable: QR content/refresh rotation/expiry (member-entry.spec.ts:13-24 only visibility) and being accepted by the admin /checkin scanner (cross-app: no spec at all).
- Contract view with real values (remaining sessions, end date, payment status) and after staff pause/resume/transfer (member-contracts.spec.ts:21-28 labels only).
P1
- Registration / forgot-password flow (link click only: member-login.spec.ts:30-36), password change, real social login (only mocked), complete-profile success path (member-complete-profile.spec.ts only the refusal).
- Offline behaviour: Playwright projects never go offline; only CI-only .mjs (offline-production.mjs) which I did not run. No test for offline QR, queued mutations, install/PWA, push permission.
- Create/edit/delete workout, measurement, goal, issue report (all forms display-only, see weak list #7); payment history and entry history pages (linked at member-profile.spec.ts:71 but never opened).
- Logout and session expiry/refresh (member-profile.spec.ts:82-84 visibility only; device-refresh.mjs CI-only).
P2
- Notification preference toggles and history with data (member-notifications.spec.ts:13-29), theme switch, reviews of classes, contact support, multi-tenant slug scoping.

### coach-app
P0
- Roll call against the real backend (coach-classes.spec.ts:50-83 is mock-only; no test proves POST /api/coach/classes/:bookingId/attendance persists and the member's contract/count updates, or that admin sees it).
- Schedule shows the coach's real sessions and session detail page (coach-schedule.spec.ts:35-38 only checks "N 堂課" counts exist; no real session opened).
P1
- Lesson plan create -> list -> edit -> delete, template copy (coach-lessons.spec.ts:53-67 form display only); teaching material create/upload (coach-library.spec.ts:62-81 display only).
- Student detail page, coach notes, search/filter results actually filtering (coach-students.spec.ts:29-51), assigned-student list correctness vs coachMemberAssignments.
- Availability/leave management (the schedule mock includes `availability: []`, coach-classes.spec.ts:95, never tested for real), profile edit, change password, offline/queued roll call end-to-end beyond the mock (:76-82).
P2
- Class review/feedback, home dashboard stats, multi-branch coach (coach.huang Taichung) scoping, token refresh.

### Cross-cutting
P0: no end-to-end test chains apps (admin creates member+contract -> member logs in and sees it -> member books -> coach rolls call -> admin sees count/payments). P1: no console-error/network-5xx guard in the fixture; no accessibility or mobile-viewport project (all three use `Desktop Chrome`, playwright.config.ts:44-62, though member/coach are mobile-first PWAs). P1: login-per-test cost (see #14).
