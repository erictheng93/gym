# QA report: coach-app (http://localhost:3003) against real backend (:8056, DB gym_nexus_qa)

Tester: manual exploratory, headless Playwright chromium, 390x844 touch zh-TW Asia/Taipei (spot checks at 360x740 and 820x1180). Date of run: 2026-12-09 ~09:40-10:00 CST.
Scripts and screenshots: /private/tmp/claude-501/s/467711425742/scratchpad/qa-coach/ (t1..t25 *.mjs, shots/).
Repo untouched. DB changes made only through UI/API (list at the end).

Stack caveat: coach-app ran as `nuxt dev`, so the PWA service worker is not active (offline reload could not be tested).

## (a) Coverage table

| Area / flow | Result | Notes |
|---|---|---|
| Login: empty (button disabled) | PASS | submit disabled until both fields filled |
| Login: wrong password / unknown user | PASS | inline "帳號或密碼錯誤", same text for both (no user enumeration) |
| Login: correct (email, employee code EMP004) | PASS | |
| Login: rate limit (429) | ISSUE | BUG-9; backend limit works (100/15 min with RELAX_RATE_LIMITS), UI text wrong |
| Reload persistence, protected URLs logged out | PASS | all 8 protected URLs redirect to /login |
| Visit /login while logged in | ISSUE | BUG-13 (shows login form) |
| Token: garbage access + valid refresh | PASS | /me 401 -> refresh -> retry, no loop |
| Token: access cookie missing + valid refresh | ISSUE | BUG-3 |
| Token: both invalid | ISSUE (minor) | clean return to /login, but PAGEERROR in console (BUG-14) |
| Old refresh token reuse (coach.huang) | PASS | reuse -> 401 and the whole session family revoked (new access/refresh also 401) |
| Concurrent refresh with the same token (API) | PASS/Question | one 200, one 401 (Q4) |
| Logout (UI) | PASS | cookies cleared, old access AND refresh tokens 401 server-side, back button stays on /login |
| Schedule: week view, prev/next week, today, empty weeks/days, tap block | PASS | times match DB (18:30 etc.), no TZ shift; no day view exists (week only) |
| Schedule across branches | PASS | chen (Taipei) and huang (Taichung) each see only own sessions |
| Schedule stats "已完成" | ISSUE | BUG-8 (sessions never become COMPLETED) |
| Classes list: date strip, status chips, empty state | PASS/ISSUE | strip is current week only (BUG-15) |
| Roll call: mark attended / absent (UI, real backend) | PASS | DB booking_status, attended_at correct, persists after reload |
| Roll call: change mark after saving (both directions) | PASS | ATTENDED -> NO_SHOW -> ATTENDED correct |
| Roll call: COUNT_BASED deduction/refund (coach.lin session, MEM001 20-class pack) | PASS | 14 -> 13 on attend, back to 14 on no-show, 13 on re-attend; one CLASS_USED/CLASS_REFUND log per change, no duplicates |
| Roll call: "late" status | NOT IMPLEMENTED | only 已出席/未到 exist (Q1) |
| Roll call: notes field | ISSUE | BUG-1 |
| Roll call: double-tap save | PASS | only one request sent; repeated identical API call is idempotent |
| Roll call: past session | PASS | works (session stays "待上課", see BUG-8) |
| Roll call: future session | PASS | UI hides buttons; API 400 "未來課程尚未開放點名" |
| Roll call: zero-booking session | PASS | "尚無學員預約" / "尚無學員" |
| Roll call: cancelled session | PASS | buttons gone; API rejects (400 generic "無效的參數") |
| Cancel session (UI) | ISSUE | BUG-2, BUG-6, BUG-7 |
| Roll call offline (setOffline) | PASS | toast + "點名待同步" badge + "離線模式" indicator; one request on reconnect, UI refreshed, DB correct, no duplicate |
| Students: list, search (name/phone), role + status chips, empty state | ISSUE | BUG-4, BUG-12 |
| Student detail: contracts, goals, body data, notes, history tabs | ISSUE | BUG-4, BUG-5, BUG-10 |
| Add coach note (UI) | ISSUE | BUG-5; no edit/delete note in UI (Q2) |
| Students: only own students | PASS | list = assignments only; see isolation |
| Lesson plans: list, search, create, edit, copy template, delete (confirm dialog), reload persistence | PASS/ISSUE | works; BUG-11 (rest field lost), BUG-12, whitespace title |
| Lesson plan attach to a session | NOT AVAILABLE in UI | API accepts session_id; no UI (Q3) |
| Library: list, search, filters, detail, create, edit | ISSUE | BUG-16; filters stack (combined with the active difficulty chip) |
| Library file upload | NOT TESTED / not in UI | UI only has video_url/thumbnail_url text fields; no upload control, so R2 failure path never reachable |
| Home (today, next class countdown, stats) | PASS | counts match DB |
| Profile / notifications / settings / change-password | NOT EXISTING | /profile, /settings, /notifications are 404; there are exactly 14 pages (home, login, schedule, classes x2, students x2, lessons x3, library x4 incl. edit). Hamburger menu has 6 links + logout. Change-password exists only as an unused composable |
| 404 page | ISSUE | BUG-17 |
| Isolation (sessions, roll call, cancel, students, notes, lesson plans, session link) | PASS | all cross-coach access returned 403/404, see (c) |
| Isolation: library resources | ISSUE | BUG-18 / Q5 |
| Coach token on staff/member endpoints | PASS | /api/members, contracts, payments, bookings, employees, classes, auth/me, member/* all 401 |
| Stored XSS (notes, plan title/notes, library name, roll-call notes) | PASS | rendered as text everywhere; javascript: URL stored in video_url (BUG-19, not executable) |
| Layout 360px / 820px | PASS | no horizontal page overflow on 10 pages; tab bar does not overlap content (96px bottom padding). Chip rows scroll horizontally (intended) |
| Refresh mid-form | PASS (expected) | form data is lost (no draft) |
| Back button | PASS | |
| Browser in another timezone (LA) | Q6 | week strip uses device date |

## (b) Bugs

### BUG-1 (S2) Roll-call notes are silently discarded
Repro: login coach.chen@gym.com / coach123 -> 課程 -> tap "8" in the date strip -> open 動感單車 18:30 -> 已出席 -> type "QA 出席備註" in 備註 -> 確認.
Expected: note saved and visible (PRD FR-CLASS-003 / 執課紀錄; the sheet label is 備註 "課程記錄或備註...").
Actual: toast "已標記出席", but the note is stored nowhere. Request body `{"attended":true,"notes":"..."}`; backend (`backend/src/routes/coach-classes.ts` ~418-436) only persists notes inside `class_record`, which the UI never sends. DB: `select count(*) from class_records where booking_id='e9f20adc-a1a0-4ec1-ae91-0cafada29ff4'` = 0; `bookings` has no notes column. The student "歷史" tab therefore never shows coach notes for real sessions either (matches app-progress item 25).
Evidence: shots/roll-3-sheet.png, roll-4-after.png; REQ/RES in t5_roll.mjs / t6_roll2.mjs output. REPRODUCED (3 times).

### BUG-2 (S2) A session can be cancelled after attendance was recorded: contract count stays deducted and cannot be corrected
Repro: as coach.lin, session 流動瑜珈 12/7 (id b00b4c1f-...) with MEM001 ATTENDED (20-class pack, 1 deducted). POST /api/coach/classes/<id>/cancel {reason}. (Same path in UI: open session -> 取消課程 -> reason -> 確認取消. UI shows the cancel button for any SCHEDULED session, including past ones.)
Expected: cancelling should refund or at least refuse when attendance already deducted a class; PRD AC-004 (class cancelled by coach should not cost the member).
Actual: HTTP 200; DB: session_status CANCELLED, booking ATTENDED, count_deducted t, deducted_counts 1, contract remaining_counts stays 13. Cancelled sessions then reject roll-call, so the deduction cannot be corrected from the coach app. Route comment says "Keep finalized attendance records" but no refund is made.
Evidence: t21.mjs output, query in t21. SEEN ONCE (API call; UI path identical per code). Note: this mutated lin's seed session b00b4c1f (now CANCELLED, MEM001 contract 380c0215 at 13 instead of 14 after my earlier test also).

### BUG-3 (S3) Cold start with expired access cookie but valid refresh token sends the coach to /login
Repro: login as coach.chen; delete only cookie `coach_access_token` (it has the same 24 h lifetime as the access JWT, so this is what every coach has when opening the app the next day); open /schedule.
Expected: silent refresh, schedule shows (refresh token is valid for 7 days).
Actual: `POST /auth/refresh` succeeds (new tokens are set in cookies, old refresh token spent) but the user lands on /login. A manual reload then works because the new cookies exist. Cause: `useCoachAuth.checkAuth` calls `fetchCoach()` right after refresh, which reads the stale (null) access-token ref and returns false (`composables/useCoachAuth.ts` ~100-112, `useCoachSession.fetchCoach`). Effect: the 7-day refresh token is effectively unusable for the normal "open app next day" case.
Evidence: t2_tokens.mjs scenario `no-access-cookie` (final url /login, cookies rotated), shots/tok-no-access-cookie.png. REPRODUCED (2 runs, each with a fresh login). Garbage access cookie (present but invalid) works correctly.

### BUG-4 (S3) Every student is labelled 副教練 (role badge wrong everywhere)
Repro: coach.chen -> 學員. DB: chen is PRIMARY for MEM001,002,003,007,009 and SECONDARY only for MEM013.
Expected: 主教練 for those five.
Actual: all 6 rows and the detail hero badge say 副教練 and use the lavender avatar. API returns `role`; UI reads `student.coach_role` (`pages/students/index.vue:58-63`, `[id].vue` hero; `types/coach.ts:41`). The role filter chips (主教練 = 5, 副教練 = 1) are right server-side, so the filter and the labels contradict each other.
Evidence: shots/tour-students.png, shots/stu-detail.png. REPRODUCED.

### BUG-5 (S2) Two of five note types fail to save: 回饋 and 一般
Repro: coach.chen -> 學員 -> 趙小明 -> 筆記 tab -> 新增筆記 -> choose 回饋 (or 一般), type text -> 儲存.
Expected: note saved.
Actual: toast "新增筆記失敗"; HTTP 400 ZodError. UI sends FEEDBACK/GENERAL; backend enum is PROGRESS, INJURY, PREFERENCE, GOAL, OTHER (`coach-students.ts:162`). 進度, 目標, 傷病 work. The note-type labels/colours for FEEDBACK/GENERAL cannot occur on read either.
Evidence: t13_notes.mjs output (POST 400 x2), shots/stu-note-types.png. REPRODUCED (2).

### BUG-6 (S4) Cancel reason accepts whitespace only; session cancelled with blank reason
Repro: open a future session -> 取消課程 -> type three spaces -> 確認取消. Result: 200, DB cancel_reason "教練取消: ". Empty text is blocked by `required`, whitespace is not (backend `min(1)` without trim). Same for lesson-plan title (whitespace-only title accepted: POST 201 earlier check showed button enabled) and student note content (stored " "). SEEN ONCE each.

### BUG-7 (S3) Coach cancellation gives no member notification and no confirmation of impact
Backend has `// TODO: Send notifications to members about cancellation` (`coach-classes.ts` cancel handler). Cancelling a session with a booked member (tested: 12/11 session with MEM002) only flips the rows; nothing tells the member, and the sheet has no "N 位學員將被取消" warning. Cancel is irreversible from the app. SEEN ONCE (code + DB). FR-CLASS-001 reminders also absent (known in app-progress A5).

### BUG-8 (S3) Sessions never move to COMPLETED; "已完成" is always 0 and past sessions stay "待上課"
After marking every booking of the 12/8 session ATTENDED, session_status remains SCHEDULED; the week summary shows 已完成 0 / 待上課 3, and the 已完成 chip on 課程 can never list anything for real data. PRD FR-CLASS-002 lists 已完成 as a class state. SEEN (3 sessions). Related: roll call is allowed any time on the same day, e.g. 9 h before class starts (lin 19:00 today), which also deducts counts early (Q7).

### BUG-9 (S3) Rate-limit response shows generic "登入失敗" instead of the server message
Repro: send ~80 bad logins (limit counts per IP, total 100/15 min under RELAX_RATE_LIMITS; got 429 at attempt 80 because of earlier logins), then log in in the UI with correct credentials. Server: 429 `{"error":"登入嘗試過多，請 15 分鐘後再試"}` with Retry-After 588. UI: red box "登入失敗" only. Coach cannot tell that waiting helps. Evidence: shots/ratelimit-ui.png. SEEN ONCE. Lockout started 01:58:27Z (09:58 CST), lasts ~15 min (coach logins blocked until ~10:13 CST).

### BUG-10 (S3) Student "歷史" tab shows raw/ugly values and future/waitlist bookings
Duration renders "60.0000000000000000 分鐘" (numeric string from SQL avg/cast, no rounding). Statuses shown raw in English: WAITLIST, CONFIRMED, ATTENDED (UI map expects BOOKED/COMPLETED). Future and waitlisted bookings are listed in "history". Evidence: t12_stu.mjs output "TAB 歷史". REPRODUCED.

### BUG-11 (S3) Lesson-plan exercise "休息秒數" is silently dropped
Create a plan, add an exercise with 休息秒數 = 60 -> saved. DB `warmup_exercises` = `{"name","reps","sets","notes","weight"}`, no rest. UI field `rest_seconds`; backend schema uses `rest` and zod strips unknown keys. Detail page never shows rest. Evidence: t14_lesson.mjs DB row. REPRODUCED (create + edit path same schema).

### BUG-12 (S4) Empty state is wrong for "no search results"
Students search "zzzz" shows "尚未有指派的學員 / 當有學員指派給您時…"; lessons search shows "尚未建立教案 / 點擊右上角新增教案". Should say no matches. Evidence: shots/stu-search-none.png. REPRODUCED.

### BUG-13 (S4) Logged-in coach opening /login sees the login form
No redirect to home when already authenticated. SEEN ONCE (t1_login).

### BUG-14 (S4) Console error when the session is cleared after failed refresh
`PAGEERROR: TypeError: Cannot read properties of undefined (reading 'timeSsrStart')` plus "Unhandled error during execution of watcher callback" when both tokens are invalid (redirect to /login still happens). Also dev-mode "Hydration completed but contains mismatches" on /login after redirects (dev only?). REPRODUCED (garbage-both, no-refresh-valid-access in first polluted run).

### BUG-15 (S4) 課程 page can only show the current week
Date strip is fixed to this week (6-12); no way to look at next week's classes from this page (schedule page can). SEEN.

### BUG-16 (S3) Creating a library resource without 類別 fails with generic error
類別 is not marked required in the form; submitting 名稱 only -> POST 400 (backend `category min(1)`) -> toast "建立教學資源失敗". Evidence: t17_lib.mjs. REPRODUCED (2 submits).

### BUG-17 (S4) 404 page is English and unstyled
"404 | Page not found: /nope/xyz | Go back home" in an otherwise zh-TW app (see shots/404-authed.png). Also visible "忘記密碼？" on login is a dead link (`href="#"`, tap does nothing); the footer "聯繫系統管理員" has no contact info. SEEN.

### BUG-18 (S3) Any coach can edit or delete any library resource of the tenant, including ones created by other coaches and seed data
lin PATCHed and DELETEd (soft) a material created by chen (200 both). `PATCH/DELETE /api/coach/teaching-materials/:id` check tenant only. The delete page warns "其他教練也將無法再使用此資源" so a shared library is intended, but ownership checks are absent (PRD: coaches edit only their own records; see Q5). Also a soft-deleted material can still be PATCHed (200). REPRODUCED.

### BUG-19 (S4) javascript: URLs accepted for video_url / thumbnail_url
`z.string().url()` accepts `javascript:alert(...)`; stored and rendered as `<video src="javascript:...">`. Not executable in that element, but scheme should be restricted to http(s). Raw ZodError JSON is also returned to clients as `error` for any validation failure (visible only in network tab). SEEN ONCE.

## (c) What works well
- Roll call against the real backend: status, attended_at, correction both ways, COUNT_BASED deduct/refund with contract_logs, no duplicate deductions, double-tap guarded client-side and idempotent server-side, future-session and cancelled-session guards.
- Offline roll call: queued, user informed twice (toast + per-student badge + indicator), synced exactly once with an Idempotency-Key, UI refreshed.
- Isolation is solid. As coach.chen: GET/attendance/cancel on lin's and huang's sessions all 403; lin's students 403 (detail, notes list, create note); lin's lesson plans 404 for GET/PATCH/DELETE/copy; attaching a plan to lin's session 403; lin's note PATCH/DELETE 404 even via own student path. No cross-coach data in lists (huang sees none of chen's).
- Coach token rejected (401) by staff and member APIs; refresh-token reuse revokes the whole session; logout revokes server-side.
- Stored XSS strings render as text in all fields tried.
- Schedule/classes/home times match DB exactly (Taipei), no overflow at 360/390/820, loading/empty/not-found states present on every detail page, delete confirmations present.
- Lesson plan CRUD, template copy, library create/edit work; validation errors for resource-not-found are friendly.

## (d) Not tested / could not test
- Roll call on a session "today" with a contract-backed booking owned by chen: class sessions cannot be created through any API/UI (app-progress A1), so I used coach.lin's past session for deduction checks.
- Zero-booking session was seen on the schedule (before I added bookings) and via the cancelled session list; I did not re-open one directly as its own page.
- File upload / R2 failure path: the coach UI has no upload control and no coach upload endpoint (404); /api/files/upload is a staff endpoint (401 with coach token).
- Offline reload / PWA shell / service worker (dev server).
- Multi-tab concurrent refresh effect on the surviving session (API shows one of two parallel refreshes gets 401).
- Real device keyboard/safe-area behaviour, dark mode, accessibility audit.
- Attendance after contract expiry / insufficient counts (no suitable seed data; MEM013 contract is ACTIVE with end_date 2026-11-08, a seed inconsistency since expiry cron is off).
- Coach-initiated booking, clock-in, execution record form (not implemented in the app).

## Questions (intended or not?)
1. Roll call has only 出席 / 未到; the task mentions "late". PRD FR-CLASS-002 lists 已預約/已完成/學員取消/教練取消/缺席, so is late intentionally absent?
2. Coach notes: no edit/delete in the UI although the backend has PATCH/DELETE; PRD says deletion needs manager approval (AC-005). Is edit/delete deliberately hidden?
3. Lesson plans cannot be attached to a session from the UI (backend `session_id` supported); sessions only show a plan if one was linked elsewhere. Planned?
4. Two parallel refreshes with the same refresh token: one gets 401. Acceptable for multi-tab use?
5. Is the library meant to be fully shared and editable by every coach (BUG-18)?
6. Classes page week strip and "today" follow the device timezone, while roll-call enabling uses Taipei date. Fine for a gym in one timezone?
7. Should roll call be allowed hours before the class starts (same date), given counts are deducted on "出席"?
8. Login rate limit is per IP: 100 failed attempts block all coaches behind the same gym Wi-Fi.

## Data created or changed in gym_nexus_qa (for cleanup / awareness)
- Bookings (via admin API): e832bd81-502a-4769-ada2-5039eb9abfc0 (MEM007 on chen 12/10 session 3420c386), 8f349fee-9d54-4714-bfce-fa91c1b5ef31 (MEM002 on chen 12/11 session e27fd32d, now cancelled). Not labelled (booking has no label field).
- chen 12/11 session e27fd32d: CANCELLED (reason blank). lin 12/7 session b00b4c1f: CANCELLED (BUG-2); MEM001 booking 53c285be ATTENDED, contract 380c0215 remaining 13 (was 14). chen 12/8 booking e9f20adc (MEM003): toggled, finally ATTENDED, no count (no contract linked).
- Lesson plans: QA-COACH-lin-plan (lin), copy "上肢推拉模板 (副本)" (chen); QA edit plan deleted. Student notes on MEM001: ~6 notes with "QA-COACH" text (incl. XSS probe) and a blank note; lin note on MEM006.
- Teaching materials: QA-COACH 影片 (soft-deleted), QA-COACH js-url (soft-deleted).
- coach.huang sessions revoked by the reuse test; huang/lin/chen logged in many times; coach login rate limit active until ~10:13 CST.
