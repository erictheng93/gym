# Member App exploratory QA (Gym Nexus, http://localhost:3002, API :8056, DB gym_nexus_qa)

Date 2026-12-09. Tester: Playwright/chromium, 390x844 touch, zh-TW, Asia/Taipei; one flow set re-run at 360x740. Main account MEM001 (member1), secondaries MEM002/MEM003/MEM106.
Scripts, screenshots, console/network log: `/private/tmp/claude-501/s/467711425742/scratchpad/qa-member/` (`shots/`, `log.txt`, `t*.mjs`).
No repo edits, no DB resets, backend not restarted. Side effects on QA DB: MEM003 locked 30 min (deliberate lockout test, until ~02:18Z); MEM001 got test rows (QA-MEMBER goal attempts failed; 1 workout "QA深蹲", 1 issue "QA-MEMBER <script>…", 1 review, 2 bookings made then cancelled, emergency contact set to `緊急 <b>x</b>` / 0912345678); I briefly set MEM001 full_name to "   " via API and restored it to 趙小明.

## (a) Coverage table

| Area / page | Result | Notes |
|---|---|---|
| Login: email+password (/login) | PASS (see bugs 10, 13) | wrong pw, empty, phone as account, reload persistence OK |
| Login: password lockout (UI, MEM003) | PASS | 5 wrong -> "帳號已鎖定 30 分鐘"; correct pw while locked still refused |
| Login: email OTP end-to-end | ISSUE | API works (send -> read otp_tokens -> verify 200, tokens issued; reuse -> INVALID_OTP; 3 wrong codes -> MAX_ATTEMPTS then 429 15-min lock). UI has no email-OTP entry (tab "手機驗證" is phone only) |
| Login: phone OTP | PASS | 503 path shows "簡訊服務暫時無法使用，請稍後再試或洽櫃台協助" (good message); bad format validated; unknown phone gets same message (no enumeration) |
| Social buttons LINE/Google/Apple | ISSUE (bug 9) | API 400 OAUTH_NOT_CONFIGURED, UI shows nothing |
| /auth/callback/[provider] error / bad state | PASS | "google 登入失敗" / "此瀏覽器沒有這次登入的有效憑證…重新使用 Google 登入" |
| /auth/forgot-password | NOT TESTED end-to-end | page loads; reset path broken by bug 4 |
| /auth/reset-password | ISSUE (bug 4) | code + API evidence; no real token available |
| /auth/complete-profile | PARTIAL | loads for logged-in member (step 1/2 phone entry); full flow needs SMS (503) so not completed. A new-member social path is excluded by product decision #8 |
| Protected URL while logged out | PASS | /contracts, /fitness -> /login (hydration warning, bug 17) |
| Token expiry/refresh | PASS (with bug 5) | access cookie removed or garbage -> `/me` 401 -> refresh 200 -> page loads; both bad -> clean /login, no loop |
| Logout | PASS | native `confirm()`, server revokes: old refresh 401, old access 401; back button / protected URL stay on /login |
| Home / (QR card) | PASS | QR renders, ring countdown 30->0, new token every ~25 s (4 fetches in 75 s, `exp-iat`=30), manual 重新整理 works; 365 days = DB end_date 2027-12-09 |
| Check-in history /profile/checkins (+[id]) | PASS | 14 rows = DB 14; detail shows branch/contract (question Q2) |
| /contracts | PASS | 2 contracts, 14 counts, dates, "已付清" match DB; pause/renew absent by decision #1 ("請洽櫃檯"); no detail page, no PDF, no purchase (FR-APP-002 gap, known) |
| /profile/payments | PASS | 2 payments, total NT$20,800 = DB. No online-payment entry point exists in app (nothing to fail) |
| /bookings schedule | PASS | 7-day strip, counts, seats "尚餘 19 位" = max 20 - current 1 |
| Book / cancel / double-tap | PASS | 3 rapid taps -> 1 booking (+2x 400 "您已預約此課程"), DB 1 row, current_count 1->2->1; cancel dialog; history shows 已取消 |
| Book past session (API) | PASS | 400 "無法預約過去的課程" |
| Book with expired contract (MEM106) | ISSUE (bug 12) | rejected, message misleading |
| Full class -> waitlist | NOT TESTED | no UI/API way to fill a session (no admin capacity endpoint; would need 18+ counter bookings that pollute other QA agents' data) |
| Overlapping bookings | NOT TESTED | seed has no two overlapping sessions for one branch |
| Cancel <2 h before start | NOT TESTED | nearest session was 9 h away; cannot change clock |
| Reviews (評價) | ISSUE | 5-star + comment worked earlier in seed (3 rows exist); my submit got 429 (bug 5); double-click not verifiable |
| /fitness hub | PASS | numbers consistent with data (weekly 0 because workouts are last week) |
| /fitness/workouts (+new) | ISSUE (bug 6) | online create PASS incl. emoji/`<script>` (rendered as text); offline broken |
| /fitness/goals list/detail | PASS | |
| /fitness/goals/new | ISSUE (bug 1) | every type fails |
| /fitness/goals/[id] update progress | ISSUE (bug 2) | 標記為達成 / 放棄 not exercised (to keep seed goals intact; their `status` key is identical in UI and API) |
| /fitness/measurements (+new, delete) | ISSUE (bugs 7, 8, 14) | create/delete persist; delete verified in DB |
| /profile edit | ISSUE (bug 11) | avatar upload does not exist in this app |
| /profile email/phone change | NOT TESTED | needs SMS/email OTP round trip; OTP rate limits on my main accounts |
| /profile/notifications settings + history | ISSUE (bug 16) | history loaded; push "權限已封鎖" (headless), LINE shows linked; toggles not exercised |
| /profile/security | ISSUE (bug 3) | |
| /profile/issues (+new, [id]) | PASS | empty/partial validation, long text, XSS rendered as text, detail persisted |
| /profile/support | ISSUE (bug 18) | placeholder numbers |
| Theme switch | NOT TESTED | |
| 404 page | PASS | styled, 回首頁 |
| 360px layout, all 19 pages | PASS | no horizontal overflow (only decorative login SVG rings), bottom nav clear |
| Offline indicator / queued cancel | PASS (+bug 15) | "離線模式" banner; cancel queued with Idempotency-Key, replayed once on reconnect, DB CANCELLED, no duplicate |
| PWA / service worker | NOT TESTABLE | `navigator.serviceWorker.getRegistrations()` = 0 in dev; offline hard reload/navigation fails with ERR_INTERNET_DISCONNECTED (no SW). Needs prod build |
| Isolation (member2/3 token vs member1 ids) | PASS | goals, measurements, workouts, issues, bookings, reviews -> 404/403; `?memberId=` on contracts/bookings/payments ignored (returns caller's own); no/garbage token 401. Contract/payment detail routes do not exist |
| Stored XSS (workout notes, issue title/body, goal text, emergency contact) | PASS | all rendered as escaped text, no handler fired |
| Raw-API/ZodError exposure | ISSUE | bug 10 |

## (b) Bugs

### S2

**1. Creating a fitness goal always fails (400)** -- REPRODUCED (5 goal types x UI, plus long text)
Steps: login member1 -> /fitness/goals/new -> pick any type (減重…其他) -> description "QA-MEMBER goal" -> 建立目標.
Expected: goal saved (PRD AC-007 "會員設定健身目標: 目標儲存，可追蹤進度").
Actual: stays on form, red text `[POST] "http://localhost:8056/api/member/goals": 400 Bad Request`. Request body `{"goal_type":"WEIGHT_LOSS","target_value":{"description":"…"}}`; backend `createGoalSchema` (backend/src/routes/member-goals.ts:70-77) requires camelCase `goalType`, `targetValue:{value:number,unit?}`, `startDate` (required). Response: ZodError for goalType, targetValue, startDate. `useGoals.ts:150-157` sends snake_case with no start_date and a `{description}` target.
Evidence: `log.txt` (t19/t20), shots/33-goal-xss.png (list unchanged), DB member_goals still 3 rows for MEM001.

**2. Updating goal progress returns "success" but nothing is saved** -- REPRODUCED (UI + DB)
Steps: /fitness/goals -> 春節前減重至 72kg -> 目前數值 75.5 -> 更新進度 -> reload.
Expected: current 75.5. Actual: toast OK, 200, but page and DB keep `current_value {"value":76.8}` (updated_at bumps). Frontend sends `{current_value:{unit,value}}`, backend `updateGoalSchema` expects `currentValue`; unknown key silently stripped.
Evidence: t29 output; `select current_value from member_goals where id='5211515e-…'`.

**3. Change password never works** -- REPRODUCED (UI twice + API)
Steps: /profile/security -> current member123, new `member1234` twice -> 變更密碼.
Expected: password changed. Actual: red raw `[POST] ".../api/member/auth/change-password": 400 Bad Request`. Backend `changePasswordSchema` (member-auth.ts:175-187) requires `confirmPassword` (UI never sends it, useAuthMethods.ts:332-337) and also an uppercase + lowercase + digit, while the UI checklist only advertises "至少 8 個字元 / 包含數字", so even with confirmPassword added, a user following the on-screen rules gets 400 with a raw error.
Also: short / no-digit input shows no visible message at all in my run (only mismatch shows "密碼不一致").

**4. Password reset (forgot-password link) cannot succeed** -- SEEN via code + API (UI path not completed, no live token)
`useAuthMethods.resetPassword` posts `{token, password}`; `resetPasswordSchema` (member-auth.ts:194-205) requires `confirmPassword` -> API returns 400 ZodError before token is checked (verified with curl: without confirmPassword 400, with it "重設連結無效或已過期"). Same missing-field cause as bug 3, plus the uppercase rule. Net effect: a member who forgot their password cannot recover it in-app; combined with bug 13 (no password + SMS down) such members are locked out.

**5. Rate-limit counter shared across unrelated endpoints (`rate:<ip>`): member token refresh and review submit get 429 because of staff logins** -- REPRODUCED (3 symptoms)
Cause: `rateLimiter()` default key is `rate:${ip}` (middleware/rate-limiter.ts:79). `POST /api/member/otp/refresh` (max 10/min, member-otp.ts:435), `POST /api/member/reviews` (max 5/min, member-reviews.ts:259) and staff `POST /api/auth/login` (`authRateLimiter`, 15-min window, routes/auth.ts:71) all use that same key, so they share one counter and the window of whichever created it first (15 min).
Observed: (i) removing the access cookie and reloading: `GET /me 401` -> `POST /otp/refresh 429` -> all data calls 401, user stays on `/` with an empty dashboard and is not sent to /login (t5, also 12 curl refreshes all 429 for >6 min, `retry-after: 361`, `x-ratelimit-reset` aligned with the 15-min window); same minute later, after the window passed, refresh 200 (t22). (ii) review submit -> 429 "評價過於頻繁，請稍後再試" on the very first attempt (t40). Other QA agents were logging in as staff from the same IP.
Production impact: gym Wi-Fi puts staff and every member behind one IP; 5 staff-login-budget (prod `limitMax(5)`) is consumed by members' hourly token refreshes, and staff logins/refreshes lock members out. Fix: namespace keys per limiter.
Also the app's handling when refresh is 429 (stay on broken page, no redirect/retry message) is a separate S3.

**6. Offline workout logging silently loses data** -- REPRODUCED
(a) Steps: /fitness/workouts/new, go offline, duration 21, notes, no exercises -> 儲存. UI toast "運動已記錄". IndexedDB `pending_requests` holds `{"calories":null,…}`; on reconnect replay -> `400 "calories: expected number, received null"`; nothing saved, no user notice. 
(b) With an exercise row ("QA離線") offline -> toast `Failed to execute 'add' on 'IDBObjectStore': #<Object> could not be cloned.` (reactive proxy put in IndexedDB); not queued.
Expected (PRD offline-first / product intent): queued, synced once. DB `workout_logs` count for the test notes = 0.
Evidence: t31/t32/t33 output.

### S3

**7. Measurement period tabs (7/30/90 天) only change the subtitle** -- REPRODUCED (3 tabs)
/fitness/measurements: weight card always 76.8 kg, delta -5.7 kg, chart 8/20-12/2 (all history) on every tab. API `/measurements/stats?period=7|30|90` returns correct different data (7d: 1 record delta 0; 30d: -1.3; 90d: -5). /fitness hub shows -1.3 kg (30 d) so the two pages contradict each other.

**8. Future-dated measurement accepted** -- SEEN ONCE
Form says "不能晚於今天" but only the HTML `max` enforces it; with it removed, 2027-01-05 was saved (DB id 1d688256…, later deleted via UI). Server/Vue validation missing. API range validation otherwise fine (weight <20 rejected).

**9. Social login buttons fail silently** -- REPRODUCED x3 providers
Tap LINE/Google/Apple: `GET /api/member/oauth/<p>/init -> 400 OAUTH_NOT_CONFIGURED`; page shows no message, no spinner state change (login.vue ignores useSocialAuth's `error`). Buttons are displayed although no provider is configured.

**10. Raw technical errors shown to members** -- REPRODUCED
Login with a password shorter than 8 chars (e.g. a mistyped "bad1"): API 400 ZodError, UI shows `[POST] "http://localhost:8056/api/member/auth/login": 400 Bad Request` instead of "Email 或密碼錯誤". Same for bugs 1/3 and offline measurement save (`[POST] … <no response> Failed to fetch`). API errors leak `{"name":"ZodError","message":"[…]"}` JSON text across member routes.

**11. Profile edit: clearing fields is silently ignored; whitespace name accepted by API** -- REPRODUCED
Empty 姓名 -> 儲存: no error, edit panel closes as if saved, no request (profile/index.vue:110-119 drops blank values). Same means an emergency contact/phone once set can never be cleared. API `PUT /api/member/me {"fullName":"   "}` -> 200 and stores a blank name (I restored it).

**12. Expired/suspended member: misleading messages; QR still offered** -- SEEN ONCE (MEM106, EXPIRED)
Booking -> toast "會員不存在或狀態無效" (member exists; should say membership expired). Home still shows the entry QR "掃描此 QR Code 進入健身房" with status 已到期 / 無有效合約 (see Q1).

**13. Passwordless member told to "use OTP" but UI offers no usable OTP** -- SEEN ONCE
MEM106 password login -> "尚未設定密碼，請使用 OTP 登入". The only OTP UI is phone-based (503 SMS_UNAVAILABLE here); email OTP exists in API only; there is no in-app "set first password" (known gap in app-progress.md). Such members cannot log in locally.

**14. Offline measurement save has no queue** -- SEEN ONCE: raw `Failed to fetch` toast, data not kept (workouts/cancel are queued, measurements/goals/issues are not).

### S4

15. Offline cancel: toast says "預約已取消" but the booking still shows 已確認 / 取消預約 until reconnect (no "待同步" state). REPRODUCED. Also BMI placeholder says "留白會自動計算" but the saved row has `bmi` NULL (SEEN ONCE; maybe needs height - Q4).
16. Notification history shows raw enum values: `booking_reminder`, `waitlist`, `promotions`, status `SENT` (shots/53-notif-history.png). REPRODUCED.
17. Stale validation toasts remain after success (e.g. workouts/new keeps "請輸入運動時長或至少一項運動項目" next to "運動已記錄"; issues/new, measurements/new same). `/login` hydration mismatch warning after redirect from a protected URL (SEEN ONCE). Two nested `<main>` elements on pages. Measurement delete dialog text "確定要刪除此記錄嗎？" is duplicated. Workout list rows show weekday+day only, no month.
18. /profile/support: placeholder contact data (02-1234-5678, @gymnexus, support@gymnexus.com) and inconsistent hours (phone "09:00-21:00" vs 服務時間 "09:00 – 22:00").
19. Seed data: bookings for past dates (12/3, 12/4) remain CONFIRMED in 歷史紀錄 (cron disabled on this stack, so probably environmental).

## Questions (not bugs)
- Q1: Should an EXPIRED/PAUSED member get a check-in QR at all, or is scan-time validation the intended gate (decision #6)? Same for the "掃描此 QR Code 進入健身房" copy.
- Q2: /profile/checkins/[id] for 12/3 shows 剩餘次數 13 while /contracts shows 14 and DB `remaining_counts` = 14. Snapshot-at-check-in or inconsistency? Also 12/7 attended booking has count_deducted=true.
- Q3: Group-class booking was attached to the 年費會員 (TIME_BASED) contract, not the 20堂課程包; count is deducted at attendance only. Intended?
- Q4: Should BMI auto-compute from height (member profile has no height field)?
- Q5: Wrong-credential message says "Email 或密碼錯誤" even when logging in by phone number.
- Q6: Password policy: UI advertises 8 chars + digit; backend demands upper+lower+digit. Which is canonical?

## (c) What works well
Login/lockout/OTP security (single-use, 3 attempts per code, per-identifier 15-min lock, enumeration-safe "如果此帳號存在", per-account 30-min password lockout); token refresh/expiry handling and clean return to login; logout revokes server-side; QR token cadence (30 s signed, auto-refresh at ~25 s, countdown ring); double-tap booking guarded by unique constraint + server message; cancel confirm dialog; past-session booking rejected; offline banner + idempotent queued cancel; isolation of member data (all probes 404/403, `memberId` params ignored); stored-XSS safe everywhere tested; 360px layout clean with fixed nav not overlapping content; 404 and OAuth-callback error pages are friendly; Traditional Chinese copy consistent (only enum leaks in bug 16); phone-OTP 503 message is clear.

## (d) Not tested / limits
Waitlist promotion, overlapping bookings, <2 h cancel rule (no data/clock control); online payment entry (does not exist in the app: no Stripe/ECPay/LINE Pay UI), contract PDF/purchase (absent); push notifications and 測試推播 (headless permission blocked); real PWA/service worker, install, offline hard reload, `push-events.js` (dev server registers no SW: 0 registrations; needs `bun run build` + preview); email/phone change flows and complete-profile completion (need SMS/email OTP round trip, SMS 503, per-member OTP send limited to 1/min); forgot-password end-to-end (no token source); avatar upload (feature not present); social unlink; theme switch; goal 標記為達成/放棄; scanning the QR in admin /checkin; Safari/iOS safe-area (chromium only). The dev server shows a Nuxt devtools badge over the bottom nav, ignored as dev-only. MEM003 password login is locked until ~02:18Z.
