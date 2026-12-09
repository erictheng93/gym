# Audit P3: acceptance audit of the developer's fix batch (claims A–G plus regression sweep)

Run on 2026-12-09, about 02:45–03:15Z, against the running QA stack (served from the snapshot, DB `gym_nexus_qa`). The work was split across four auditor forks: A, BCD, EF and G. Their full sections, with evidence, are appended below as Appendices A, BCD, EF and G.
Paths:
- Scripts, logs and screenshots: `/private/tmp/claude-501/s/467711425742/scratchpad/audit-p3/{A,BCD,EF,G}/`
- Shared staff storageState: `/private/tmp/claude-501/s/467711425742/scratchpad/audit-p3/state/`. Each staff account logged in once; platform logged in once (BCD).

Labels: REPRODUCED = seen twice; SEEN ONCE; CODE-READ = code read only, not run.

Spot re-checks I made myself:
- `pg_indexes` on `members` has only `idx_members_phone_trgm` for phone, so there is no unique constraint.
- An admin cookie with `Origin: https://evil.example` on `POST /api/leads` reaches the handler: 400 on validation here, 201 with a valid body in fork A.
- `admin-web/nuxt.config.ts:122` still sets `camera=()`.

## 1. Claims verdict table

| Claim | Sub-item | Verdict | Key evidence |
|---|---|---|---|
| A | No remaining imports of csrf.ts, line.ts, hr-core, hr-composables, or the 3 payment functions | PASS (REPRODUCED) | grep is clean. Typecheck exits 0 for the backend and all 3 apps. payment-service and cors tests: 53/53 pass |
| A | No behaviour depended on them | PASS (CODE-READ) | At HEAD none of them was mounted or called; they were only re-exported |
| A | Security headers | PASS (no change) | csrf.ts's Permissions-Policy and CSP were never mounted, so the API never sent them. Hono `secureHeaders()` output is unchanged |
| A | CSRF defence for staff cookie routes | PARTIAL | The defence is the `gym_session` cookie with HttpOnly and SameSite=Lax, the CORS allowlist and JSON bodies. There is no Origin check and no token. A foreign-Origin POST with the cookie created lead `QA-P3-csrf-19381` (201). Same-site subdomains and top-level navigations are therefore unprotected |
| A | LINE dropped intentionally, nothing broken | PASS | LINE messaging was never called. LINE login (member-oauth) and the LINE Pay webhook are intact. The member app still shows a LINE notification toggle that nothing sends on (question Q3) |
| A | Docs accurate (10 spot-checks) | PARTIAL | 8 of 10 true. `SECURITY.md:140` still says the CSRF middleware is "已實作、尚未掛載", and §8 implies CORS blocks writes. README, backend/README, env docs, the runbook, `.env.example` and `MEMBER_APP.md:84` still mention LINE messaging or the deleted files |
| B | Duplicate rejected on create (4 separator formats) | PASS (REPRODUCED, API + UI) | 409 "此電話已由其他會員使用" |
| B | Duplicate rejected on edit | PASS (REPRODUCED) | 409. Re-saving your own number in another format gives 200 |
| B | `+886912345678` normalised | FAIL (gap, SEEN ONCE) | Accepted (201, M000062). `0912.345.678` is also accepted. The normaliser strips only `- ()` (`backend/src/services/member-phone.ts:6`) |
| B | Same phone in another tenant | PASS (SEEN ONCE) | 201 |
| B | Concurrent duplicate creates | PASS (SEEN ONCE) | 5 parallel creates: 1 got 201 and 4 got 409. An advisory transaction lock does this |
| B | Pre-existing duplicates preserved and editable | PASS (SEEN ONCE) | A legacy pair can be renamed and can re-save its own number |
| B | DB-level enforcement | NO, application code only | No unique index. Imports, seeds and SQL bypass the check |
| C | Phone formats in check-in search | PASS except `+886` (REPRODUCED, 9 queries) | `+886977300001` finds nothing |
| C | Distinct refusal: suspended, zero count, no contract | PASS (SEEN ONCE, UI + API) | "會員狀態無法入場" / 403 MEMBER_INACTIVE; "堂數已用完" / NO_REMAINING_COUNTS; "無有效合約" / NO_ACTIVE_CONTRACT |
| C | Paused and expired contracts | PARTIAL | Refused, but with the generic "無有效合約". Baseline bug 17 (paused message) is not addressed |
| D | Lead short phone, API | PASS (REPRODUCED) | 400 on POST and PATCH; at least 8 digits required. The error body leaks raw ZodError JSON |
| D | Lead short phone, UI | PARTIAL | Not saved, but only the toast "建立潛在客戶失敗"; the client schema still allows `12` |
| D | Future measurement date, API + UI | PASS (REPRODUCED API, UI SEEN ONCE) | 12-10 gives 400 "測量日期不可晚於今天"; 12-09 (Taipei today) gives 201. Toast shown 3 times |
| D | Taipei vs UTC midnight boundary | PASS (CODE-READ) | Compared against `localToday()` in Asia/Taipei (`member-measurements.ts:91`). Not tested live at midnight |
| D | Whitespace-only name | PARTIAL | The member-app profile API rejects `"   "`. The profile UI still closes silently without saving (baseline bug 11). `POST/PATCH /api/leads` and `POST /api/members` with `"   "` return 201/200 (REPRODUCED) |
| E | Lockout message shown | PASS (REPRODUCED, 2 accounts) | "登入失敗次數過多，帳號已鎖定 30 分鐘", then "帳號已鎖定，請 30 分鐘後再試" |
| E | Switch to phone verification | PASS | "改用手機驗證碼登入" appears only when locked. Locally SMS returns 503 and shows "簡訊服務暫時無法使用，請稍後再試或洽櫃台協助", so a locked member has no way in for 30 min (email OTP has no UI) |
| F | Error page styled (404 and 500; widths 1440, 820, 390) | PASS with S4 defects | The icon never renders, the 500 title is duplicated, and there is a hard border (new bugs 6–8) |
| F | Roles page shows real counts | PASS | UI 1/2/0/3 equals the DB count by role |
| F | Dashboard statuses in Chinese | PASS | CANCELLED shows 終止. The long name still overlaps the badge at 1000 px (baseline 20b) |
| G | History minutes are a plain number | PASS (REPRODUCED, 14 rows) | "60 分鐘". Statuses are still raw English (not claimed) |
| G | 結課 preconditions | PASS | Before end: 409. Unmarked attendees: 409, and the button is disabled. After roll call: 200 and COMPLETED. Second call: 200 with no change. Another coach's session: 403 |
| G | Cancel notifies booked + waitlisted | PASS, in-app inbox only | One `booking_cancelled` row per member; no push, email or LINE |
| G | New coach pages | PARTIAL | Notifications list and mark-read persist. Settings has nothing to save. Profile 職稱 is always "—" (new bug 9) |
| G | Coach change-password | PASS | Matches backend rules (8–72). The new password logs in; the old password, old access token and old refresh token all get 401. coach.huang is restored to coach123 |

## 2. Regression sweep (not claimed by the developer)

| # | Item | Status | Evidence (details in appendices) |
|---|---|---|---|
| 1 | Branch manager reads/modifies other branches' members, contracts, payroll | STILL OPEN (REPRODUCED, UI + API) | manager.taipei opens Taichung member, contract (action buttons offered) and payroll (底薪 58,000). Renamed a Taichung member via the API |
| 2 | Coach staff account sees salaries/payments, extends contracts | STILL OPEN (REPRODUCED) | Salary NT$58,000 is visible. /payments lists all rows. Extended a QA-P3 contract by 1 day in the UI |
| 3 | Overpayment accepted | STILL OPEN (REPRODUCED) | A 1,500 contract now has 19,501 paid |
| 4 | Payment on a CANCELLED contract | STILL OPEN (REPRODUCED) | 123 and 77 accepted |
| 5 | Shared IP-keyed rate-limit counter | STILL OPEN (REPRODUCED) | `rate:${ip}` default key (`middleware/rate-limiter.ts:79`). Member refresh got 429 on its first call, with a reset time equal to the staff-login window |
| 6 | `/member/check-in/qr` trusts the client timestamp | STILL OPEN (SEEN ONCE + CODE-READ) | `member-check-in.ts:99-145`. A self-made payload checked in at 台中店 remotely |
| 7 | Coach cancels after attendance; the deduction stays | STILL OPEN (REPRODUCED) | Remaining count 4 → 3 stays after cancel |
| 8 | Coach edits/deletes another coach's library resource | STILL OPEN (REPRODUCED) | lin PATCH/DELETE on chen's resource returns 200. Soft-deleted rows can still be PATCHed |
| 9 | Member goals create/update | FIXED (SEEN ONCE, UI + DB) | 201 and PUT 200; DB `current_value` 75.5 |
| 10 | Member change/reset password | STILL OPEN, message changed (REPRODUCED) | confirmPassword is still not sent. On-screen rules give "密碼需包含大寫字母"; a valid password gives "欄位格式有誤". Reset has the same missing field |
| 11 | Roll-call notes dropped | STILL OPEN (REPRODUCED) | `class_records` count = 0 |
| 12 | Note types 回饋/一般 return 400 | FIXED | Types are now 進度/目標/傷病/偏好/一般, mapped to the backend enum; all 5 save |
| 13 | Lesson-plan rest seconds; all students 副教練 | FIXED, both | — |
| 14 | Admin settings save simulated | STILL OPEN (SEEN ONCE) | No API request; the value reverts after reload |
| 15 | ≤1024 px menu items lead to 404 | STILL OPEN (REPRODUCED, 1024 and 820) | `layouts/default.vue:239-241` navigates to /marketing and /admin |
| 16 | Admin camera blocked by Permissions-Policy | STILL OPEN (REPRODUCED) | `nuxt.config.ts:122` `camera=()`; "Permission denied" on /checkin |
| 17 | Offline workout logging loses data | STILL OPEN (REPRODUCED) | Replay gives 400, or an IndexedDB clone error. Nothing is saved and the user is not told |

Summary: 3 of 17 fixed (9, 12, 13), all unclaimed. The 14 still open include every S1 item (1, 2, 3, 4, 6).

## 3. New bugs and gaps found during this audit

| # | Sev | Bug | Repro / evidence | Label |
|---|---|---|---|---|
| 1 | S2 | Admin member edit cannot save any member whose stored phone has dashes. This covers all seed members. The client form allows digits only, so the save fails before any request is sent. Pre-existing (the edit form has the digit-only rule independent of this change), not in the baseline reports | /members/<seed id>/edit → change the name → 儲存 → validation error on the phone, and no request | REPRODUCED (Appendix BCD #4) |
| 2 | S3 | `+886…` and `.` separators are not normalised (gap in claims B and C) | Create `+886912345678` next to `0912-345-678` → 201. Check-in search `+886…` → 0 results | SEEN ONCE |
| 3 | S3 | Member phone login uses a different normalisation from the uniqueness check, so `0912 345 678` and `(09)12345678` members cannot log in with `0912345678` | `member-auth.ts:228-233` | CODE-READ |
| 4 | S3 | 結課 cancels waitlisted bookings without notifying those members (cancel does notify) | Complete a session that has a WAITLIST booking → the booking is CANCELLED and no notification row is created | SEEN ONCE (Appendix G N2) |
| 5 | S3 | Docs misstate the CSRF posture after deleting csrf.ts (SECURITY.md §8 and :140), and several docs still reference LINE messaging and deleted files | See Appendix A | CODE-READ |
| 6 | S4 | Admin error page `<Icon>` is not registered: no icon, plus a Vue warning and hydration mismatch on every 404 | `error.vue:76`; admin-web has no icon module | REPRODUCED |
| 7 | S4 | The 500 page shows "伺服器錯誤" twice | Force a 500 | SEEN ONCE |
| 8 | S4 | The error card has `border: 1px solid` (design system says no hard borders) | `error.vue:100-104` | CODE-READ |
| 9 | S4 | Coach profile 職稱 is always "—": the page reads `job_title.name`, but the API returns a string | /account as chen | REPRODUCED |
| 10 | S4 | Staff routes still return raw ZodError JSON, and malformed JSON gives 500. The new `utils/member-validator.ts` wrapper was applied only to member and coach routes | `POST /api/leads {"phone":"12"}` | REPRODUCED |
| 11 | S3 (pre-existing) | Parallel member creates with different phones → 500 with raw SQL in the body (member-code counter collision) | 5 parallel POST /api/members | REPRODUCED |
| 12 | S4 | The future-date measurement toast appears 3 times | member-app measurements/new | SEEN ONCE |

No changed API shape was found that another app still calls the old way. Typecheck is clean for all apps, and the coach/member composables were updated together with their routes.

## 4. Questions

1. CSRF: is SameSite=Lax plus CORS the accepted defence? Any same-site origin (another `*.yourdomain` app) can make authenticated staff writes. Is an Origin check or a custom-header requirement wanted?
2. Is `+886` phone input expected? If so, should it be normalised to the `09…` form before storing and checking?
3. LINE: the member app still shows a LINE notification channel toggle, but no LINE sender exists. Hide it, or is LINE messaging planned?
4. Phone uniqueness is enforced only in application code. Is a DB index on the normalised phone wanted, given existing legacy duplicates (a partial or deferred index)?
5. Coach cancel and complete notify by in-app inbox only. Is push or email expected for cancellations?
6. A coach password of 8 spaces passes validation. Is that intended?
7. Should paused and expired contracts get their own check-in refusal messages (baseline bug 17)? The claim lists only suspended, count and no-contract.

## 5. Data created and processes

All rows are tagged QA-P3 (full lists in the appendices):
- Members in tenant A, plus tenant `QA-P3-租戶B` with one member
- Contracts and payments on QA-P3 members
- Lead `QA-P3-csrf-19381`
- Coach fixtures: a Taichung class for coach.huang, 4 sessions and members
- Library resources
- Member goals

SQL writes were made only on QA-P3 rows: signatures (no R2), counts and status, a legacy duplicate, a tenant-B member, and coach sessions. Locked test members ef1 and ef2 unlock at about 03:18Z. The coach.huang password was restored. No seed session or booking was mutated. No long-running processes were started; nothing needed stopping.

---

# Appendix A

# Section A — dead-code removal, headers, CSRF, LINE, docs (+ regression 5 and 16)

Tested 2026-12-09 ~02:45–02:52Z against the running QA stack (backend PID from the snapshot, `gym_nexus_qa`).
Scripts and logs: `/private/tmp/claude-501/s/467711425742/scratchpad/audit-p3/A/` (`camera.mjs`, `shots/camera-qr.png`, `tc-backend.log`, `tc-frontend.log`, `docs-added.txt`).
No staff logins were made by this fork. Rows created: one lead `QA-P3-csrf-19381` (id b1bf29c8-6c96-4607-8278-0ee974f430a0), created by the CSRF probe.

## Claim A verdicts

| # | Sub-item | Verdict | Evidence |
|---|---|---|---|
| A1 | Nothing still imports the removed code (csrf.ts, line.ts, hr-core, hr-composables, `createPayment`/`processRefund`/`getPaymentStatus` in services/payment.ts) | PASS | `grep` over the snapshot's backend/src, backend/tests, frontend apps/packages, tsconfig, vitest config and .github finds no import. The only `createPayment` hits are admin-web's own `usePayments().createPayment` (an unrelated function). `bun run typecheck`: backend `tsc --noEmit` exit 0. Frontend: all 3 apps exit 0. The only noise is a non-fatal volar plugin warning (`ERR_PACKAGE_PATH_NOT_EXPORTED vue-router/volar/sfc-route-blocks`). `vitest run tests/payment-service.test.ts tests/cors.test.ts`: 53/53 pass. REPRODUCED. |
| A2 | Removed code had no production caller, so no behaviour silently depended on it | PASS | At HEAD, `csrfProtection`, `getCsrfToken`, `extraSecurityHeaders` and `requestId` were only re-exported from `middleware/index.ts`. No `app.use`/import existed elsewhere (`git grep HEAD`). `lineService`/`sendLineMessage`/`sendMulticast` were only re-exported from `services/index.ts`. The three payment functions had no caller at HEAD outside `services/payment.ts`. CODE-READ ONLY. |
| A3 | Security headers still sent by the API (csrf.ts set CSP + `Permissions-Policy`) | PASS (no change) | `extraSecurityHeaders` was never mounted, so the API never sent `Permissions-Policy`/CSP. It still doesn't. Current API headers come from Hono `secureHeaders()` (`backend/src/app.ts:176`): `x-frame-options: SAMEORIGIN`, `referrer-policy: no-referrer`, `x-content-type-options: nosniff`, HSTS, COOP/CORP, `x-permitted-cross-domain-policies: none`, `x-xss-protection: 0` (curl `/health` and `/api/auth/login`). The browser-facing `Permissions-Policy`/CSP is set by each Nuxt app (`admin-web/nuxt.config.ts:122`). REPRODUCED. |
| A4 | Some CSRF defence exists for cookie-authenticated staff routes | PARTIAL | The defence is: (1) `gym_session` is `HttpOnly; SameSite=Lax` (`backend/src/auth/lucia.ts:15`; Set-Cookie seen); (2) CORS allowlist with credentials (`app.ts:120-139`); (3) staff write routes parse JSON only, so a cross-site JSON POST needs a preflight. There is **no server-side Origin/Referer check and no token**. Probe with the admin cookie and `Origin: https://evil.example`: `POST /api/leads` (application/json) → **201, lead created** (the CORS response simply omits ACAO, which only stops the attacker from *reading* the response). `POST /api/leads/<uuid>/convert` with `text/plain` and no body → reached the handler (404 "潛在客戶不存在"), so body-less state-changing routes (`/contracts/:id/activate`, `/resume`, `/renew`, `/notifications/read-all`, `DELETE /leads/:id`, …) have no protection besides SameSite=Lax. Effective in a normal browser cross-site, but any same-site origin (another subdomain of the deployment's registrable domain, or any localhost port in dev) is not covered. REPRODUCED (curl, once per variant). |
| A5 | LINE features intentionally dropped vs broken | PASS (messaging) / see note | LINE Messaging (`line.ts`) was never called at HEAD, so no notification path broke. LINE **login** is intact: `member-oauth.ts:65,113-118` still uses it; `GET /api/member/oauth/line/init` → 400 `OAUTH_NOT_CONFIGURED` (same as baseline; not configured locally). LINE Pay webhook is intact (`payment-webhooks.ts:252`). Leftovers: the member app still offers a LINE notification channel (`member-app/pages/profile/notifications.vue:300-320`, tip "建議開啟 LINE 通知以獲得最佳體驗" at :504), and nothing in the backend ever sends on that channel (no consumer of the `line` preference: grep). Pre-existing, now more visibly orphaned. CODE-READ + 1 API probe. |
| A6 | Docs updated and accurate (10 spot-checks) | PARTIAL | 8 of 10 changed-doc statements are true; 2 are false or stale (see the table below). Several unchanged docs still describe the removed code. |

### Docs spot-check

| # | Statement (doc) | Result | Code |
|---|---|---|---|
| 1 | `frontend/packages/ → ui/, shared/` (CLAUDE.md:35, CLAUDE_TW.md:46) | TRUE | Only ui/ and shared/ have files. Empty `hr-core/`, `hr-composables/` dirs remain in the snapshot tree; git does not track empty dirs, so this is harmless. |
| 2 | "後端接收 Stripe、ECPay 與 LINE Pay 的付款回呼" (PRD.md:817) | TRUE | `payment-webhooks.ts:37,127,252` |
| 3 | "約課、取消、點名扣堂與教練結課" (PRD Phase 3) | TRUE | `POST /api/coach/classes/:id/complete` at `coach-classes.ts:554` |
| 4 | "教練取消課程時，向已預約與候補會員發送站內通知" (PRD Phase 3; MEMBER_APP.md) | TRUE (code) | `coach-classes.ts:529-537` selects CONFIRMED + WAITLIST and inserts `notifications` type `booking_cancelled`. Runtime check is in section G. |
| 5 | "[ ] 後台建立課程場次" left unchecked (PRD Phase 3) | TRUE | No `insert(classSessions)` in routes/services/cron. Sessions are created only by seed and test fixtures (`backend/tests/e2e-coach-fixture.ts:29`). |
| 6 | "Workspace 套件: `@gym-nexus/shared`" (ADMIN_WEB.md) | TRUE | `admin-web/package.json:15` |
| 7 | E2E: `S3_COMPATIBLE_ENDPOINT`, MinIO on :29000 with bucket `gym-nexus-files` (frontend/e2e/README.md) | TRUE | `services/files.ts:29`, `.github/workflows/ci.yml:162-171` |
| 8 | `bun run test / test:coverage / typecheck / test:e2e` (PHASE2_TEST_STATUS.md) | TRUE | `frontend/package.json:18-25`; typecheck ran clean |
| 9 | §8 CSRF: "SameSite=Lax cookie；跨來源 API 存取受 CORS 允許清單限制" (SECURITY.md:89) | TRUE but overstated | CORS restricts reading responses, not sending requests: the evil-origin POST was executed (A4). The previous text's explicit "not mounted, relies on SameSite" caveat was deleted. |
| 10 | Checklist "[ ] CSRF 中介層（已實作、尚未掛載）" (SECURITY.md:140) | FALSE | The middleware was deleted in this change set. Line 140 was not updated. |

The following docs were not touched by the change set and are now stale:
- `backend/README.md:77` (`line.ts # LINE Messaging API`) and `:103` (`csrf.ts # CSRF protection, security headers, request ID`) list deleted files.
- `README.md:35` ("整合…LINE Messaging API") and `README.md:224` ("LINE 推播 (`LINE_CHANNEL_ACCESS_TOKEN`)") are in a file that was changed in this set. They still advertise the removed LINE messaging integration.
- `docs/environment-variables.md:99` and `docs/deployment-runbook.md:89` still have a LINE Messaging section.
- `backend/.env.example:53-57` still has `LINE_CHANNEL_ACCESS_TOKEN` / `LINE_MESSAGING_CHANNEL_SECRET`, and no code reads them.
- `docs/MEMBER_APP.md:84` still lists "LINE 訊息" as a notification channel.

Vestigial code (S4): CORS `allowHeaders` still includes `X-CSRF-Token` (`app.ts:152`), and `tests/cors.test.ts:45` asserts it. `exposeHeaders` lists `X-Request-Id`, but no middleware sets it (`requestId` was never mounted). `backend/tests/member-payments.test.ts:79` has a comment that refers to the removed `processRefund`.

## Regression sweep items owned by this fork

| # | Item | Status | Evidence |
|---|---|---|---|
| 5 | Shared IP-keyed rate-limit counter (staff login, member refresh, review submit) | STILL OPEN, S2 | `rateLimiter()` default key is `` `rate:${getClientIp(c)}` `` (`middleware/rate-limiter.ts:79`). Three limiters use that default and so share it: `authRateLimiter` (staff login, 15-min window, `rate-limiter.ts:124-128`, used at `routes/auth.ts:71`), `POST /api/member/otp/refresh` (`member-otp.ts:437-440`, max 10/min), and `POST /api/member/reviews` (`member-reviews.ts:259-263`, max 5). Live: two `POST /api/member/otp/refresh` calls with a bogus token both returned **429** on the first attempt, with `x-ratelimit-limit: 10` and `x-ratelimit-reset: 1796785198`. That reset is exactly the reset of the staff-login window returned by `/api/auth/login` at 02:46:41Z. The counter is therefore shared, and member token refresh is locked out by staff logins. REPRODUCED (2 calls). The other limiters (member/coach login, OTP send/verify, check-in, push test, phone/email change) now use namespaced keys. |
| 16 | admin camera blocked by `Permissions-Policy: camera=()` | STILL OPEN, S2 | `curl -I localhost:3001/checkin` → `permissions-policy: camera=(), microphone=(), geolocation=(self)` (`admin-web/nuxt.config.ts:122`). Playwright (fake camera, camera permission granted, admin state) on /checkin → click "QR Code": `document.featurePolicy.allowsFeature('camera') === false`. Console: "Permissions policy violation: camera is not allowed in this document." and "Failed to start scanning: NotAllowedError: Permission denied". The page shows "Permission denied". Screenshot `A/shots/camera-qr.png`. REPRODUCED (curl + browser). |

## New bugs

1. **S3: SECURITY.md now misstates the CSRF posture.** Deleting csrf.ts also deleted the doc's caveat. The doc now implies CORS limits cross-origin writes, while the checklist (`docs/SECURITY.md:140`) still says the middleware is "implemented, not mounted". Repro: compare SECURITY.md §8 and :140 with A4 above.
2. **S4: Stale references to removed code in docs and config.** Listed under the docs table above: backend/README.md, README.md, environment-variables.md, deployment-runbook.md, .env.example, MEMBER_APP.md.
3. **S4: CORS and tests still carry CSRF/request-id leftovers** (`app.ts:152,153,167`; `tests/cors.test.ts:45`).

Not a new bug, but out of scope for this fork: `coach-classes.ts:563`. Calling `/complete` on a session that is already COMPLETED returns "此課程已取消" (409). The message is wrong for the second-completion case; section G should confirm it at runtime.

## Questions

1. Is a server-side Origin check for cookie-authenticated non-GET staff routes wanted? It would be one middleware comparing `Origin` with the CORS allowlist. Or is SameSite=Lax accepted as the only CSRF control? Will admin-web and the API share a registrable domain in production?
2. Should the member-app LINE notification channel toggle be hidden, now that LINE messaging has no sender?

## Impact note for other forks

The shared `rate:<ip>` counter is near or over its limit. While it is, member-app token refresh (`/api/member/otp/refresh`) and review submit return 429 for everyone on this machine, until the staff-login window resets at epoch 1796785198 (2026-12-09 02:59:58Z) and again after each new staff login burst.

# Appendix BCD

# Section BCD: claims B, C, D and regressions 3 and 4

Tested 2026-12-09 02:46–02:56Z (10:46–10:56 Asia/Taipei) against the running QA stack.
- Evidence folder: `/private/tmp/claude-501/s/467711425742/scratchpad/audit-p3/BCD/` (`*.log`, `shots/`, scripts `api.sh`, `ci.mjs`, `lead.mjs`, `mem.mjs`, `meas.mjs`). `$E` below means that folder.
- Staff calls reused the shared admin cookie. I logged in once as platform@gym.com to create a second tenant, `QA-P3-租戶B` (slug `qa-p3-tenant-b`).

## Verdicts

| # | Item | Verdict | Evidence |
|---|---|---|---|
| B1 | Duplicate rejected on create, same tenant: `0912 345 678`, `(09)12345678`, `0912345678`, ` 0912-345-678 ` against an existing `0912-345-678` | **PASS**, REPRODUCED (API ×4 formats; admin UI) | API returns 409 "此電話已由其他會員使用" (`$E/b-create.log`). Admin UI create shows the same message under the field (`$E/mem-ui.log`, `shots/mem-new-0.png`). |
| B2 | `+886912345678` against `0912-345-678` | **FAIL (gap)**, SEEN ONCE | Accepted with 201 (M000062). `normalizeMemberPhone` only strips `- ()` (`backend/src/services/member-phone.ts:6`). Also not normalised: `0912.345.678` (201) and `0912-345-678#1` (201). Full-width `０９１２…` returns a raw ZodError JSON. |
| B3 | Duplicate rejected on edit | **PASS**, REPRODUCED (API ×2 formats; admin UI) | Changing B2's phone to `(09)12-345-678` or `0912 345 678` returns 409. Re-saving its own number in another format (`0922 000 111`, `(09)22000111`) returns 200. In the UI the edit page shows "此電話已由其他會員使用" (`$E/mem-edit-ui.log`). |
| B4 | Same phone in a different tenant is allowed | **PASS**, SEEN ONCE | Tenant B has a member with `0966-123-456`. I inserted that member with SQL, because tenant B has no staff user. Tenant A then created `0966123456` and got 201 (`$E/b-xtenant-legacy2.log`). The lock key and the query are tenant-scoped (`member-phone.ts:18-27,32`). |
| B5 | Concurrent duplicate creates (race) | **PASS**, SEEN ONCE | 5 parallel POSTs with `0933-777-888`: 1×201 and 4×409. Only one row exists (`$E/b-edit-race.log`). Protected by `pg_advisory_xact_lock(hashtext('member-phone:tenant:normalized'))` inside the insert transaction (`member-phone.ts:30-35`, `routes/members.ts:325-330`). |
| B6 | Pre-existing duplicates preserved | **PASS**, SEEN ONCE | The fresh seed has no duplicates, so I inserted one legacy duplicate (`QAP3LEG1`, phone `0912345678`) with SQL. Both holders can still be renamed, can re-save their own number, and can switch format (200). Nothing is merged or deleted (`$E/b-xtenant-legacy2.log`). This works through the "keep own number" exception at `member-phone.ts:20-22`. |
| B7 | Enforced by a DB constraint? | **NO: application code only** | `\d members` has no unique index on phone. The only indexes are the trigram `idx_members_phone_trgm` and `members_member_code_unique`. Any direct insert, import or seed bypasses the check. Observed live: another agent's SQL insert `QP3G1` (02:49:31Z) shares `0977-300-001` with my API-created M000072 (02:49:19Z). |
| B8 | Other write paths | PASS, CODE-READ ONLY | The check is also called from lead convert (`leads.ts:445`) and the member-app phone change (`member-profile.ts:404,476`). |
| C1 | Check-in search, all formats | **PASS**, REPRODUCED (9 queries, 2 members, UI) | `0977300001`, `0977-300-001`, `0977 300 001`, `(09)77300001` and `0977-300001` all find the dashed-stored member. For the member stored as `0922-000-111`, `0922000111` and `(09)22-000-111` work (`$E/ci-fmt.log`). `+886977300001` finds 0 results (same normalisation gap as B2). |
| C2 | Refusal: suspended member | **PASS**, SEEN ONCE (UI + API) | Panel shows "會員狀態無法入場 請確認此會員的資格是否有效。" with the confirm button disabled. API returns 403 `MEMBER_INACTIVE` (`$E/ci-refusal.log`, `ci-api.log`, `shots/ci-ref-susp-0.png`). |
| C3 | Refusal: insufficient class count | **PASS**, SEEN ONCE (UI + API) | Panel shows "堂數已用完 此合約的剩餘堂數為 0". API returns 400 `NO_REMAINING_COUNTS`. |
| C4 | Refusal: no contract | **PASS**, SEEN ONCE (UI + API) | Panel shows "無有效合約". API returns 400 `NO_ACTIVE_CONTRACT`. |
| C5 | Refusal: paused contract | **PARTIAL** (refused, but not distinguished) | Refused, but the panel shows the generic "無有效合約 此會員目前沒有生效中的合約" and the API returns `NO_ACTIVE_CONTRACT`. Baseline Bug 17 asked for a paused-specific message. The claim did not promise one, so the paused case remains generic. |
| C6 | Refusal: expired (ACTIVE with past end_date, and status EXPIRED) | **PARTIAL** (same as C5) | Both are refused with "無有效合約" / `NO_ACTIVE_CONTRACT`. |
| C7 | Valid member still checks in | PASS | QA-P3-C-ok shows "可以入場" with confirm enabled. |
| D1 | Lead short phone, API | **PASS**, REPRODUCED | `12`, `1234567`, `abc0912345678` and a 19-digit number are 400 on POST. PATCH to `12` is also 400. The minimum is 8 digits, so `12345678` is accepted (`$E/d-lead-api.log`). An error **leaks raw ZodError JSON** (see N3). |
| D2 | Lead short phone, UI | **PARTIAL** | Rejected (no row saved), but the only feedback is the generic toast or banner "建立潛在客戶失敗", with no field error. The client schema still accepts `12` (`schemas/lead.schema.ts`: regex without a length), so the user learns nothing about why (`shots/lead-0.png`, `$E/lead-ui.log`). |
| D3 | Future measurement date, API | **PASS**, REPRODUCED | Results: 12-08 → 201, 12-09 (Taipei today) → 201, 12-10 → 400 "測量日期不可晚於今天", 2027-01-05 → 400, 2026-02-30 and `2026-12-9` → 400 "請輸入有效日期" (`$E/d-meas-api.log`). This is the only insert path for body measurements (grep). |
| D4 | Midnight boundary, Taipei vs UTC | PASS, CODE-READ ONLY | The server compares against `localToday()`, which is `Intl` en-CA in `Asia/Taipei` (`utils/report-dates.ts:9-31`, `member-measurements.ts:91`). Between 16:00 and 24:00 UTC, Taipei "tomorrow" (the UTC date + 1) is accepted, which is correct for a Taiwan gym. The client `:max` uses the device's local date (`shared/utils/date.ts:6`). A device ahead of Taipei (for example NZ) can pick a date the server refuses; the server message is then shown. I could not move the clock to test live. |
| D5 | Future measurement date, UI | **PASS**, SEEN ONCE | With the `max` attribute removed, 2027-01-05 → POST 400, and the toast shows "測量日期不可晚於今天" (`$E/meas-ui.log`, `shots/meas-future.png`). The toast appears 3 times (cosmetic). |
| D6 | Whitespace-only name, member-app profile API | **PASS**, REPRODUCED | `PUT /api/member/me` with `"   "` or `" A"` → 400 "姓名至少 2 個字元". `"  QA-P3-D-trim  "` is stored trimmed. |
| D7 | Whitespace-only name, member-app profile UI | **FAIL** (unchanged), SEEN ONCE | Blank name + 儲存: no request and no message, and the panel closes as if saved. `pages/profile/index.vue:110-112` drops blank values. This is baseline Bug 11 and is unchanged. |
| D8 | Whitespace-only name, leads and admin members | **FAIL** (not covered by the fix), REPRODUCED | `POST /api/leads {"fullName":"   "}` → 201 (twice). `PATCH /api/leads/:id {"fullName":"   "}` → 200. `POST /api/members {"fullName":"   "}` → 201 (M000083). In `leads.ts:20` and `members.ts:104` the name has `min()` without `trim()`. The lead UI trims first, so its form gets 400 (generic toast). The raw API accepts it. I renamed these rows to `QA-P3-ws-*` afterwards. |
| R3 | Overpayment accepted | **STILL OPEN**, REPRODUCED | Contract C2026000001 (total 1,500): paid 1,500, then 18,000 → 201, then 1 → 201. Now `paid_amount` = 19,501 (`$E/reg-pay.log`). |
| R4 | Payment on a CANCELLED contract | **STILL OPEN**, REPRODUCED | C2026000003 was cancelled through the API. Payments of 123 and 77 both → 201, and `paid_amount` = 200 on a CANCELLED contract (`$E/reg-pay.log`). |

## New bugs and gaps found in this scope

1. **S3. `+886` and other separators are not normalised (claim B and C gap). SEEN ONCE.** `+886912345678` creates a second member next to `0912-345-678`, and `+886977300001` finds nothing at check-in. `0912.345.678` is the same problem.
   - Repro: `POST /api/members {"fullName":"x","phone":"+886912345678",…}` while `0912-345-678` exists → 201.
2. **S3. Member-app password login by phone uses a different normalisation from the uniqueness check. CODE-READ ONLY.** `member-auth.ts:228-233` matches the exact string, the `dddd-ddd-ddd` form, or digits with only `-` removed.
   - A member stored as `0912 345 678` or `(09)12345678` cannot log in with `0912345678`. The admin API now accepts and stores those formats verbatim.
   - The admin edit form also cannot save them (see item 4), so they reach the DB through the API, lead convert or the member app.
3. **S4. Staff routes leak raw ZodError JSON.** Seen on `/api/leads` and `/api/members` (full-width digits). The `utils/member-validator.ts` wrapper was applied only to member and coach routes. The lead UI therefore shows only "建立潛在客戶失敗". REPRODUCED. This predates the change, but the new phone validation makes it visible.
4. **S2. Pre-existing and not previously reported: the admin member edit form cannot save any member whose stored phone has dashes.** That includes all seed members (`0911-111-111` …) and members created through the API in this format. REPRODUCED in UI.
   - Repro: open `/members/7b8f31b6-d591-4113-8e14-b7f29bc1d43b/edit` (phone `0977-300-001`), change any field, click 儲存變更.
   - Result: "請輸入有效的電話號碼（8-15 位數字）" and no request is sent (`shots/mem-edit-dashed-notes.png`).
   - Cause: `admin-web/app/schemas/member.schema.ts:10` `^[0-9]{8,15}$`, while the backend and the new normalisation accept dashes. The create form also refuses `0912-345-678`, the format its own emergency-phone placeholder suggests.
5. **S3. Pre-existing: concurrent creates with different phones return 500 with raw SQL in the body. SEEN twice.**
   - Repro: 5 parallel `POST /api/members` with distinct phones → 1×201 and 4×500 `"Failed query: insert into \"members\" …"`.
   - Cause: `memberCode` is `count(*)+1`, computed outside the transaction (`members.ts:314-320`, the same as HEAD), so it collides on `members_member_code_unique`. Not introduced by this change. The new phone lock is per phone, so it does not serialise code generation.
6. **S4. Pre-existing: malformed JSON on staff routes returns 500** "Malformed JSON in request body". Member routes now return 400 `VALIDATION_ERROR`.
7. **S4.** On the measurement form, the future-date toast is shown three times (`$E/meas-ui.log`).

## Questions

- Should `+886…` be treated as the same number as `09…`? Taiwanese members often register with the international form, for example through OAuth providers.
- Should a paused or expired contract get its own refusal text at the desk (baseline Bug 17)? The claim covers only suspended, insufficient-count and no-contract refusals.
- Which name fields did "whitespace-only name rejected" mean? Only the member-app profile API was fixed. Leads and admin member create still accept `"   "` through the API.
- Is a DB-level guarantee wanted? Possible forms are a unique index on `(tenant_id, translate(phone,'- ()',''))` with legacy duplicates grandfathered, or a partial index. The current guarantee holds only for writes that go through the API.

## Data created (all tagged)

- Tenant `QA-P3-租戶B`. Its branch was created by the API. One member `QAP3T2-1` was inserted with SQL.
- Tenant A members:
  - QA-P3-B1, Bdup, Bodd×2, B2, Brace4, Bpar3, Bpar6, Bxt, Bxt2, B-ui*.
  - Legacy duplicate `QAP3LEG1`, inserted with SQL.
  - QA-P3-C-ok / susp / zero / D-trim (formerly C-none) / paused / expired / expstat.
  - QA-P3-ws-member.
- Contracts C2026000001–C2026000006:
  - `digital_signature` was set with SQL on my own contracts (no R2).
  - `remaining_counts=0` was set with SQL on C2026000003, which I then cancelled.
  - Status EXPIRED was set with SQL on C2026000006.
  - C2026000004 was paused through the API.
- Payments with notes `QA-P3 …`.
- Leads `QA-P3-D-*` and `QA-P3-ws-lead`.
- 2 body measurements for M000075.

# Appendix EF

# Section EF: claims E and F, regressions 1, 2, 6, 9, 10, 14, 15, 17

Scripts: `/private/tmp/claude-501/s/467711425742/scratchpad/audit-p3/EF/*.mjs`. Screenshots: `/private/tmp/claude-501/s/467711425742/scratchpad/audit-p3/EF/shots/` (called `$X` below).
Staff sessions: I reused the cookies in `audit-p3/state/` and made no staff logins of my own.

Data I created (all tagged QA-P3):
- Members: QA-P3-EF會員1 M000058 (qa-p3-ef1@example.com), QA-P3-EF會員2 M000059 (ef2), QA-P3-EF會員3 M000060 (ef3). All are in 台北總店, and each has the password `Qap3Pass1`, set through email OTP and then `set-password`.
- Member QA-P3-EF台中會員 (20502c66…, 台中店). Its name was later changed by the Taipei manager.
- Contract C2026000007 (0674caf7…): ACTIVE. To activate it, I set `digital_signature` by SQL on this one contract, because R2 is not configured. A coach then extended it by 1 day.
- Contract C2026000008: CANCELLED.
- One goal for ef3, and one check-in for ef3 at 台中店 (the forged QR in item 6).
- ef1 and ef2 are locked for 30 minutes from about 02:48Z. No seed member was touched.

## Claim verdicts

| Item | Verdict | Evidence |
|---|---|---|
| E1: the lockout shows its reason | **PASS**, REPRODUCED (email account ef1, then phone account 0977030022 for ef2) | After 4 wrong passwords: "Email 或密碼錯誤" (401, `attemptsRemaining` 4→1). The 5th attempt gives 403 ACCOUNT_LOCKED, shown as "登入失敗次數過多，帳號已鎖定 30 分鐘". The 6th attempt, and the correct password while locked, show "帳號已鎖定，請 30 分鐘後再試" (the remaining minutes come from `lockedUntil`). `$X/e1-locked.png`, `$X/e1-locked-correctpw.png` |
| E2: switch to phone verification | **PASS**, REPRODUCED | A "改用手機驗證碼登入" button appears only when the code is ACCOUNT_LOCKED (`frontend/apps/member-app/app/pages/login.vue:265`). Clicking it switches to the 手機驗證 tab (aria-pressed). `$X/e1-switched.png` |
| E3: what the user sees with no SMS provider | Informational, REPRODUCED | `POST /api/member/otp/send` returns 503 SMS_UNAVAILABLE. The red box reads "簡訊服務暫時無法使用，請稍後再試或洽櫃台協助" (`$X/e1-phone-otp.png`). A second send for the same phone within 1 minute shows "發送過於頻繁，請 1 分鐘後再試", which is expected per-identifier limiting. The phone field is not prefilled when the member logged in with a phone number. In this stack a locked member has no way in for 30 minutes, because email OTP exists in the API but not in the UI (see Questions). |
| F1: admin error page, 404 | **PASS** (cosmetic issues in N1–N3), REPRODUCED at 1440, 820 and 390, logged in and anonymous | A styled card with "GYM NEXUS · 404 / 找不到頁面 / 您要找的頁面不存在或已被移動", plus pill buttons 返回首頁 and 返回上一頁. No horizontal overflow at any width. The English line "Page not found: /…" is still shown, but only in dev (`v-if="isDev && error.message"`, `frontend/apps/admin-web/app/error.vue:81`). That is CODE-READ: I could not test a prod build. Shots: `$X/f-404-{1440,820,390}.png`, `$X/f-404-anon.png` |
| F2: admin error page, 500 | **PASS** (N2), SEEN at 3 widths | I forced the error state client-side (`$nuxt.payload.error = {statusCode:500}`, the same state `showError` sets). It shows "GYM NEXUS · 500 / 伺服器錯誤 / 伺服器錯誤". `$X/f-500-{1440,820,390}.png`. I found no real server path that produces a 500. |
| F3: roles page shows real user counts | **PASS**, SEEN ONCE (UI) plus API | UI (`$X/f-roles-admin.png`): 管理員 1, 經理 2, 教練 0, 員工 3. `GET /api/users/role-counts` returns `{"admin":1,"manager":2,"staff":3,"super_admin":1}`. The DB (`select role,count(*) from users group by role`) has admin 1, manager 2, staff 3, super_admin 1: they match. Before the fix the page showed hard-coded 2/5/12/8. The endpoint returns 403 "需要管理員權限" for a manager or coach. See Q2. |
| F4: dashboard statuses in Chinese | **PASS**, SEEN ONCE | No English enum appears anywhere in the dashboard text (regex check). My CANCELLED contract C2026000008 shows "終止", and members show "有效". `$X/f-dashboard-1440.png`, `$X/f-dashboard-1000.png`. The other part of baseline bug 20 is **still there**: at 1000 px a long member name overlaps the status badge (`f-dashboard-1000.png`, "QA-P3-EF台中會員-被台北店長改名"). |

## Regression sweep (my items)

| # | Status | Evidence |
|---|---|---|
| 1 | **STILL OPEN**, REPRODUCED (API and UI) | As manager.taipei, in the UI: `/members/b3dbb7e7…` (鄭雅文, 台中店) loads fully. `/contracts/8a604217…` (CON000117, 台中) offers 延期合約 / 續約 / 終止合約. `/hr/payroll/feaacfa5…` shows 底薪 NT$58,000 and 實發金額 NT$57,404. No permission message appears. Shots: `$X/r1-mgrTPE-txg-{member,contract,payroll}.png`. Through the API, the same reads return 200, including `GET /api/payroll/salary-records/feaacfa5…` and `/api/employees/7bbbd213…`. `PATCH /api/members/20502c66…` (a 台中 member) returns 200, and the DB name became `QA-P3-EF台中會員-被台北店長改名`. `/api/members?limit=100` returns 82 members across 4 branches. |
| 2 | **STILL OPEN**, REPRODUCED | As coach.chen (role staff): `/hr/employees/7bbbd213…` shows 基本薪資（月） NT$58,000 and 年薪約 NT$696,000 (`$X/r2-coach-txg-emp.png`). `/payments` lists 20 rows with 淨收款 NT$214,593 (`$X/r2-coach-payments.png`). On `/contracts/0674caf7…` I clicked 延期合約, entered 1 and confirmed: DB `end_date` went 2027-01-09 → 2027-01-10 (`$X/r2-coach-extend.png`). Salary records do return 403 "權限不足" for the coach. |
| 6 | **STILL OPEN**, SEEN ONCE (API) plus CODE-READ | The handler checks `Date.now() - qrPayload.t` against 30 s, and `t` comes from the client (`backend/src/routes/member-check-in.ts:99-145`). It has no signature, nonce or staff scan. ef3 sent its own payload `{m:"M000060", t:<now>}` with branchId = 台中店 and got 200 "入場成功". `check_ins` now has a QR_CODE row at Gym Nexus 台中店, so a member can check in remotely at any branch. |
| 9 | **FIXED**, SEEN ONCE (UI and DB) | `/fitness/goals/new` → 減重 → "QA-P3 目標減重" → 201 "目標已建立". DB: `WEIGHT_LOSS`, `{"description": …}`, `start_date` 2026-12-09. On the detail page, 目前數值 75.5 → 更新進度 → PUT 200, and DB `current_value` = `{"value": 75.5}`. The cause was fixed through the shared contract `backend/src/api-contracts/member-goals.ts`. This was not in the developer's claim list. Shots: `$X/r9-goal-create.png`, `$X/r9-goal-update.png` |
| 10 | **STILL OPEN**, REPRODUCED (UI and API). The message changed. | In the `/profile/security` UI with new password `qap3pass22`, which meets the on-screen rules (8 characters plus a digit): 400 "密碼需包含大寫字母". So the shown rules and the server still disagree, but the user now gets a readable reason. With `Qap3Pass22`, which meets the server rules: 400 "欄位格式有誤，請檢查輸入資料", because the composable still sends no `confirmPassword` (`frontend/apps/member-app/app/composables/useAuthMethods.ts:326-333`). The same call through the API without `confirmPassword` gives 400 VALIDATION_ERROR. Reset password: `{token,password}` without confirm gives 400 VALIDATION_ERROR. With confirm it gives "重設連結無效或已過期", meaning it reaches the token check. `resetPassword` also omits the field (`useAuthMethods.ts:296-301`). Shots: `$X/r10-pw-lower.png`, `$X/r10-pw-strong.png` |
| 14 | **STILL OPEN**, SEEN ONCE | `/admin/settings`: I changed the first field to "QA-P3-設定測試" and clicked 儲存. The toast said "設定已儲存", but no API request was made during the save. After reload the field was back to "Gym Nexus". Shot: `$X/r14-settings-saved.png` |
| 15 | **STILL OPEN**, REPRODUCED (1024 and 820) | The collapsed rail's parent buttons 行銷管理 and 系統管理 call `navigateTo('/marketing' / '/admin')` (`frontend/apps/admin-web/app/layouts/default.vue:239-241`), and neither page exists, so both show the 404 page. 人資管理 → `/hr` works. Shots: `$X/r15-1024-行銷管理.png`, `$X/r15-820-系統管理.png` (and the other combinations) |
| 17 | **STILL OPEN**, REPRODUCED (2 runs) | (a) Offline, duration 21 with no exercises → toast "運動已記錄". On reconnect the replay gets `POST /api/member/workouts 400 VALIDATION_ERROR`, nothing is saved and the user is not told. (b) Offline with an exercise row → toast "Failed to execute 'add' on 'IDBObjectStore': #<Object> could not be cloned." and nothing is queued. `workout_logs` for ef3: 0 before and 0 after. There is also a pageerror during replay: "Failed to fetch dynamically imported module …/pages/fitness/workouts/index.vue". Shots: `$X/r17-offline-a.png`, `$X/r17-offline-b.png` |

## New bugs

1. **N1 (S4): the admin error page's icon never renders.** `error.vue:76` uses `<Icon name="heroicons:…">`, but admin-web has no icon module (`nuxt.config.ts:51` modules are `@vite-pwa/nuxt` and `@nuxt/eslint`). That is the only `<Icon>` use in the app. As a result `qa-stack/admin.log` shows "[Vue warn]: Failed to resolve component: Icon" and "expected on client: Icon", and the browser logs "Hydration completed but contains mismatches" on every 404 page (seen at 1440, 820 and 390). Repro: open `/does-not-exist` and look at the console. The card shows no icon.
2. **N2 (S4): the 500 page shows its title twice.** It reads "伺服器錯誤 / 伺服器錯誤", because `MESSAGES.ERRORS.SERVER` = '伺服器錯誤' is used as the description. Repro: force a 500 (F2).
3. **N3 (S4, CODE-READ): the error panel has a hard border.** It uses `border: 1px solid var(--color-border)` (`error.vue:100-104`). The design system says "NO hard borders" for cards.

## Questions

- Q1: A locked member is offered only phone OTP. Email OTP works in the API (I used it to set up these members) but has no UI. Should the lock screen also offer email OTP or 忘記密碼, given that 忘記密碼 itself is broken by item 10?
- Q2: The roles page counts by `users.role`. The three coaches have role `staff`, so 教練 shows 0 and 員工 shows 3. The super_admin user is not shown. Is that the intended meaning of 教練 and 員工?
- Q3: On the dashboard, member status SUSPENDED shows "停權" and BANNED shows "已停權", and contract CANCELLED shows "終止" (the baseline expected 已終止). Are these labels intended?

I did not stop any process: I started none besides short-lived Playwright browsers, which closed. ef1 and ef2 stay locked until about 03:18Z.

# Appendix G

# Section G: coach-app claim, plus regressions 7, 8, 11, 12 and 13 (fork G)

Method: API calls with real coach JWTs (`X-Coach-Token`), plus headless Chromium on coach-app :3003 at 390×844 (zh-TW, Asia/Taipei) and spot checks at 360×740.
Scripts, outputs and screenshots are in `/private/tmp/claude-501/s/467711425742/scratchpad/audit-p3/G/` (`api1.sh`, `t1`–`t6*.mjs`, `shots/`). Each coach logged in once (chen, lin, huang). huang logged in again after each password change, as the test requires.

Precondition still true: class sessions cannot be created through the product. The only insert into `class_sessions` is in `backend/src/db/seed-demo.ts:238`. So I inserted my own fixtures by SQL (`G/setup.sql`, listed under "Data" below).

## Claim G verdicts

| # | Sub-item | Verdict | Evidence |
|---|---|---|---|
| G1 | Student 歷史 tab shows minutes as a plain number | **PASS** (REPRODUCED: 14 rows) | `/students/<MEM001>` → 歷史 shows "60 分鐘" on every row (`shots/t3-3-history.png`). Cause fixed with `Number(h.durationMinutes)` at `backend/src/routes/coach-students.ts:462`. The rest of baseline BUG-10 was not claimed and is still open: statuses show raw `WAITLIST` / `CONFIRMED` / `ATTENDED`, because the UI map expects `BOOKED` / `COMPLETED` (`pages/students/[id].vue:218-227`). |
| G2a | 結課 refused before the session ends | **PASS** (SEEN ONCE) | Session S2 is today 21:00–22:00. `POST /api/coach/classes/S2/complete` → 409 "課程結束後才能完成課程". The end time is compared with a hard-coded `+08:00` (`coach-classes.ts:566`). The UI shows 完成課程 on any SCHEDULED session; it is disabled only while CONFIRMED rows exist (`pages/classes/[id].vue:93-95`). Before the end time, the click is refused by the API (CODE-READ for the UI toast). |
| G2b | 結課 refused while attendees are unmarked | **PASS** (API + UI) | S1 with 2 CONFIRMED: API → 409 "請先完成所有已確認預約的點名". In the UI the button was `disabled=true` before roll call and `false` after it (`t1` output). |
| G2c | 結課 after the end, once roll call is done | **PASS** (UI) | After roll call of both rows, clicking 完成課程 → 200, toast "課程已完成", page shows 已完成 (`shots/t1-3-after-complete.png`). DB `session_status=COMPLETED`. The week view now counts 已完成 1 for huang (baseline BUG-8 resolved). |
| G2d | 結課 twice | **PASS** (idempotent) | Second and third `POST …/complete` → 200 "課程已完成". Afterwards attendance → 400 "此課程已取消或已結束" and cancel → 400 "課程已完成，無法取消". |
| G2e | 結課 on another coach's session | **PASS** | chen on huang's S1 → 403 "無權完成此課程". |
| G2f | Side effect: waitlisted members on 結課 | **Gap** (see new bug N2) | Completing S1 set QP3G3's WAITLIST booking to CANCELLED ("課程已結束，候補未遞補") and created **no** notification. Cancel does notify waitlisted members. |
| G3 | Cancel notifies booked AND waitlisted members | **PASS, in-app channel only** (UI, SEEN ONCE) | Cancelled S3 (QP3G1 CONFIRMED, QP3G3 WAITLIST) in the UI. The `notifications` table got exactly 2 rows: `target_member_id` = each member, `notification_type=booking_cancelled`, title 課程已取消, message "2026-12-10 10:00 的課程已由教練取消。原因：QA-P3 教練臨時請假", `reference_type=booking` with that member's booking id, and `tenant_id` set. The member inbox reads them via `notifications.targetMemberId` (`member-notifications.ts:60`). Channel: in-app inbox row only. No push, email or LINE is sent (`coach-classes.ts:533-543`). ATTENDED members get nothing, which is reasonable. The cancel sheet still gives no "N 位學員將受影響" warning (`shots/t2-1-cancel-sheet.png`). |
| G4a | New page /account (profile) | **PARTIAL** (SEEN ONCE) | Loads real data: 陳建宏, EMP004, 台北總店, email, phone 0945-678-901. **職稱 shows "—"** (new bug N1). The page is reachable from the hamburger menu (我的帳號). |
| G4b | New page /account/notifications | **PASS** | Empty state "目前沒有通知". With 2 notifications I created (admin `POST /api/notifications`, targetEmployeeId=chen), both list in Taipei time. 標記已讀 persists after reload: DB `is_read=t, read_at` set, and the button disappears. lin cannot mark chen's notification (404) and lin's list is empty. No overflow at 360 px. No coach-facing flow writes these rows, though (see Questions). |
| G4c | New page /account/settings | **PASS, nothing to save** | The page holds only a 變更密碼 link and 登出. There are no settings, so "saves persist" does not apply. |
| G4d | New page /account/change-password: rules | **PASS** | Backend: min 8, max 72 (`coach-auth.ts:60-65`). UI: `minlength=8` plus a mismatch check. Results: wrong current password → "目前密碼錯誤", and the 401 did not log the user out. Mismatch → "兩次輸入的新密碼不一致". 6 chars → blocked by the browser. API checks: 7 chars → 400 "密碼至少 8 個字元"; 73 chars → 400 "密碼最多 72 個字元". 8 spaces passes validation (Questions). Minor: after the native short-length block, the earlier "不一致" message stays on screen (S4). |
| G4e | Change-password really changes the password; token handling | **PASS** (REPRODUCED: change and change back) | huang coach123 → QaP3newpass9 in the UI, then 200 "密碼變更成功". Then: login with the old password → 401; with the new one → 200. Old access token `/auth/me` → 401. Old refresh token → 401 "請重新登入" (tokenVersion bump). The new tokens returned and stored in cookies work: `/me` 200, refresh 200, and /schedule loads without re-login. **Password restored to coach123 through the same UI; login verified 200.** Not checked: whether huang's admin-web (Lucia) staff sessions survive the change. |

## Regression sweep (coach items)

| # | Item | Status | Evidence |
|---|---|---|---|
| 7 | Coach can cancel a session after attendance was recorded; the deduction stays | **STILL OPEN** (REPRODUCED twice) | Run 1 (UI, S4 yesterday): QP3G2 CLASS10 marked 已出席, so remaining went 4→3. 取消課程 → 200, session CANCELLED, booking stays `ATTENDED, count_deducted=t, deducted_counts=1`, contract stays at 3. Run 2 (API, S2 today 21:00, not yet started): attend (3→2), then cancel → 200, contract stays at 2. The cancel handler only skips finalized rows ("Keep finalized attendance records", `coach-classes.ts:516-531`), with no refund and no refusal. Roll call is also still allowed hours before the start time (run 2). |
| 8 | Any coach can edit or delete another coach's library resource | **STILL OPEN** (REPRODUCED twice) | chen created "QA-P3-G chen資源". lin `PATCH` → 200 (renamed), lin `DELETE` → 200 (`is_active=f`, `created_by`=chen). Second resource: lin DELETE → 200, then PATCH on the soft-deleted row → 200. Side note: invalid `type` still returns a raw `{"name":"ZodError",…}` body on `/api/coach/teaching-materials` (baseline BUG-19). |
| 11 | Roll-call notes are dropped | **STILL OPEN** (REPRODUCED: 2 notes) | UI roll call on S1 sent `{"attended":true,"notes":"QA-P3 出席備註一"}` and got 200 "已標記出席". `select count(*) from class_records where booking_id in (S1 bookings)` = 0. The backend writes notes only inside `class_record` (`coach-classes.ts:421-440`), and the UI never sends one (`pages/classes/[id].vue:227-230`). |
| 12 | Note types 回饋 / 一般 return 400 | **FIXED** (UI, 5 types) | The UI types now match the backend enum: 進度/目標/傷病/偏好/一般 map to PROGRESS/GOAL/INJURY/PREFERENCE/OTHER (`types/coach.ts:49-55`). All 5 saved with 200 and are in `coach_notes`. 回饋 no longer exists; it was replaced by 偏好. |
| 13a | Lesson-plan rest seconds dropped | **FIXED** | Created a plan in the UI with 休息秒數 60. DB `warmup_exercises` = `[{…,"rest_seconds":"60"}]`, and the detail page shows "休息 60 秒" (`shots/t4-0-lesson-detail.png`). The value is stored as a string. The contract accepts number or string (`api-contracts/coach-lesson-plans.ts:11`). |
| 13b | Every student labelled 副教練 | **FIXED** | The list shows 主教練 for MEM001/002/003/007/009 and 副教練 for MEM013, matching the API `role`. The detail hero shows 主教練 (`shots/t3-1-students.png`). |

## New bugs

**N1. S4. The coach profile page always shows 職稱 "—". REPRODUCED (UI chen; API shape checked for chen and huang)**
- Steps: log in to coach-app, open 我的帳號 (`/account`).
- `pages/account/index.vue:8` reads `coach.value?.job_title?.name`.
- But `/api/coach/auth/me` and login both return `job_title` as a string ("教練"; `coach-auth.ts:483`). The type `types/coach.ts:13` declares it as an object, so typecheck cannot catch this.
- Evidence: `t4` output `職稱 —`; `/me` body `"job_title":"教練"`.

**N2. S3. 結課 silently cancels waitlisted bookings without notifying them. SEEN ONCE**
- Steps: a session with one WAITLIST booking, all CONFIRMED rows marked, after its end time → 完成課程.
- Result: the booking becomes CANCELLED "課程已結束，候補未遞補" and no `notifications` row is created (`coach-classes.ts:573-576`).
- This is inconsistent with the new cancel behaviour, which notifies waitlisted members. The member only finds out from booking history.

## Questions
1. Coach notifications: nothing in the backend writes `notifications.target_employee_id` except the staff `POST /api/notifications` (admin). Rows created that way have `tenant_id` NULL, and the coach inbox accepts NULL-tenant rows. In practice the new inbox is always empty. Is a producer (booking or cancel events for coaches) planned?
2. A coach password of 8 spaces passes validation. Should whitespace be trimmed or rejected?
3. Changing the coach password bumps `users.token_version`. Should it also end the same user's admin-web (Lucia) sessions? Not tested, to save staff logins.
4. 完成課程 is enabled before the end time when no CONFIRMED rows remain, and the click then fails with 409. Should it be hidden until the end time?

## Data created or changed (all tagged QA-P3; Taichung or my own fixtures)
- Members QP3G1–3 "QA-P3-G會員1..3" (Taichung, phones 0977-300-001..003) with contracts QAP3G-1/2/3. QAP3G-2 (CLASS10) went 5 → 2 through my tests.
- Class "QA-P3-G課" (coach.huang) with 4 sessions in room `QA-P3-S1..S4`:
  - S1 COMPLETED
  - S2 CANCELLED
  - S3 CANCELLED
  - S4 CANCELLED
- 7 bookings, all on those sessions. No seed session or seed booking was touched.
- 2 `booking_cancelled` notifications to QP3G1/QP3G3.
- 2 coach notifications "QA-P3-G 教練通知1/2" for chen (one read).
- Seed member MEM001 (chen's student): 5 coach notes "QA-P3-G 筆記 …".
- chen lesson plan "QA-P3-G 教案 rest".
- Teaching materials "QA-P3-G chen資源" (renamed, soft-deleted) and "QA-P3-G 刪除後再改" (soft-deleted).
- coach.huang password changed and **restored to coach123** (login verified). huang's token_version went 0 → 2, so any other huang coach-app sessions were logged out.
- No processes started that are still running.
