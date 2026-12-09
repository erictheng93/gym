# R4 ops acceptance audit: HR, bookings, coach-app, PWA

Scripts, logs, screenshots: `/private/tmp/claude-501/s/467711425742/scratchpad/r4-ops/` (`*.mjs`, `pwa/`, `shots/`). Labels: R = reproduced (2+ runs / 2 paths), S = seen once, C = code-read only.
Shared stack 8256/3201-3203 + DB `gym_nexus_qa` for HR, bookings and the coach UI; own backends 8430 (cancel-deadline test) and 8431 (PWA, throwaway VAPID keys) on own DB `gym_nexus_r4_ops`; production builds of COPIES `member-app-qa` / `coach-app-qa` on 3402 / 3403.

## Rows I inserted (all `QA-OPS-R4-`)
- Via admin API: employees 員工甲 E00026 (COACH title, 48,000, user qa-ops-r4-a), 乙 (FRONT), 丙 (Taichung), 丁, 戊, 己, 店長 (role manager), 人資 (role hr), 店長中 (Taichung manager); users with password `OpsQa12345`.
- SQL: shift `QA-OPS-R4-平日班` Mon-Fri 09-18 (OT after 18:00) + `employee_shifts`; attendances Dec 2026 for those employees; 2 approved leave_requests for 甲; `custom_permissions` {hr: all} on 人資 (an `hr` role with a FRONT title gets 403 on payroll and performance, so I granted it); 25 members `QA-OPS-R4-T1..X5` + `member_credentials` (copied seed hash), ~30 contracts, class `QA-OPS-R4-團課`, ~40 class_sessions and bookings, 6 coach_member_assignments for 甲, notes / lesson plans / materials (including whitespace-only ones).
- Side effects on other agents' rows: my manager "generate for all employees" call created 14 and recalculated 6 PENDING Dec-2026 slips of other employees (this was before the coordinator's notice; fields preserved by design). Coach 甲's password was changed to a pure-digit one and back (own account). Tenant setting `cancelBeforeHours` was changed only on my own DB (8430 / `gym_nexus_r4_ops`), never on the shared one.
- Coordinator notice (security auditor recalculated slips ~14:45): my table below is from a fresh employee 己 built AFTER 15:00 (script `r4-ops/hr8.mjs`). The first run on 甲 / 戊 gave the same numbers.

## Verdict table
| Item | Verdict | Evidence |
|---|---|---|
| R3 / decision 40 manager read own-branch payroll | FIXED | list / detail / export 200; list shows only 台北總店 (TC manager only 台中店); `?branch_id=<other>` 403 "無法存取此分店"; other branch's slip GET/PATCH 404 (R) |
| Manager generate / edit / export own branch | FIXED (the manager CAN write) | generate 200, PATCH commission / bonus / deductions 200, xlsx + csv 200 (R). Contradiction settled by `backend/src/routes/hr-payroll.ts:194,471`: reads, generate and PATCH allow `HR_READ_ROLES` incl. manager; only approve / batch-approve / pay are restricted. The "payroll writes restricted" report refers to money actions only |
| Batch with other-branch employee | FIXED | `generate {employee_ids:[own, other-branch]}` as manager: 404 "無效的員工", no row created for either (R). Single other-branch employee 404, `branch_id` of other branch 403. Admin gets 400 for an unknown employee |
| Manager approve / batch approve / pay | 403 as claimed (owner decision still open) | approve, batch-approve, pay all 403 "權限不足" (R). The UI shows no 核准 / 發放 for a manager |
| Who can approve / pay | | Approve: admin, `hr` role (needs `hr` module permission in the job title), `super_admin` is blocked at the tenant gate. Pay: admin only (hr 403). Nobody can approve their own slip: single 403 "不能核准自己的薪資", batch silently skips (`approved_count:0`). PATCH own slip 403, own overtime rate 403 |
| Admin's own slip | Works only via a second approver | admin 403 on own; `hr` approved it (200); admin then PAID it (200). There is no self-pay check, so one other person is enough. With no hr / second admin the GM's slip can never be approved |
| B14 recalculation while PENDING | FIXED (via 產生薪資, see table) | OT 1.5 -> 2 h at 200/h: net 47,800 -> 47,900; commission 500, bonus 1,000, deductions 2,000 preserved |
| B14 APPROVED / PAID rows | FIXED | recalc returns `skipped:1`, row unchanged; PATCH on APPROVED 400 "僅待核准的薪資可修改" |
| B14 correcting attendance | PARTIAL | `PATCH /api/attendances/:id` only edits `work_hours` (0-24) and `check_out` only by the employee on an open row (manager 403 "只能替自己打卡"). Payroll OT is computed from check_in / check_out (`services/attendance-timing.ts`), so a `work_hours` fix changes nothing (R: 9 -> 10.5 h, recalculated, OT stayed 1.5). The only supported way to change punches is an approved 補打卡 request (`hr-requests.ts:152-166`): 戊 filed 09:00-20:00, manager approved, recalc OT 0 -> 2, net 42,000 -> 42,400, manual 300 / 700 / 1,000 kept (R). A coach cannot file one: coach login to admin-web is 403 `COACH_APP_REQUIRED` and coach-app has no attendance / makeup page (see bug 3) |
| B14 where is "recalculate" in the UI | | `/hr/payroll/generate` ("產生或重算薪資", also reached from the list button 產生薪資). No per-row button. Toast "已新增 0 筆、重算 1 筆，略過 0 筆". Manager sees it too (UI test, rate 300 -> OT 2 h pay 600) |
| Overtime rate (migration 0018) | | `drizzle/migrations/0018_payroll_overtime_rate.sql` adds `salary_records.overtime_rate numeric(8,2)`. It is a flat NT$ per hour (NOT a 1.5x multiplier), typed on the generate page "本次適用的每小時加班費（元，選填）" (`generate.vue:300`), sent as `overtime_rate`. Blank keeps the slip's own rate / manual amount. A new rate replaces it (OT 2 h x 250 = 500, net 48,000). Not stored per employee or in settings; `hourly_rate` (salary / 240) is stored but never used for pay |
| Excel export | PARTIAL | xlsx 200, opens with exceljs; every figure equals the DB (OT hours, OT pay, commission, bonus, deductions, net, status). Leave cell is STILL raw JSON with English keys, `{"sick":0.5,"personal":1}` (and `{}` when none); csv same |
| A12 period window | FIXED | 2026-10 / 11 / 12 accepted; 2026-09, 2025-12, 2027-01, 2099-12 400 "薪資期別限當月與前兩個月"; 2026-13, 2026-00, 26-1 400 (zod, generic message). Window = Taipei month and two before via `localToday()`; evaluated at boundaries: 2026-12-31T15:59:59Z -> 2026-10..12, 16:00:00Z (Taipei 01-01) -> 2026-11..2027-01, same for 03-01 and 04-01 (C-run of the real function, not a live clock change). Approve / pay use the same window (see Questions). UI period dropdown uses the browser's local date (`generate.vue` `new Date()`), not Taipei (C) |
| A13 own attendance correction | FIXED | QA manager: clock in / out own 201 / 200; own `work_hours` correction 403 "不可更正自己的考勤記錄"; another manager corrects it 200; employee corrects own closed record 409; other-branch manager 404 |
| A13 hours bounds / errors | PARTIAL | 24 OK; 24.01, 25, -1, "abc" all 400, but the message is the generic "欄位格式有誤，請檢查輸入資料" without naming the field or the 0-24 limit (S4) |
| A14 performance self-approval | FIXED | manager reviewing self 403 "不可考核自己"; subject approving own review 403 "不能核准自己的績效考核" (hr with permission); manager approve 403; hr (not subject) approves 200 |
| Decision 31 manager approves OWN leave | FIXED | QA manager filed + approved own leave: 200, `approver_id` = self, log rows SUBMIT + APPROVE by self (R). Admin / hr / staff approving their own: 403 "權限不足". Manager cannot approve own 補打卡 (403). Cross-branch (TC manager on TP request) 404. TP manager approved the HQ admin's leave (200, see Questions) |
| B16 contract choice | FIXED | member with unlimited TIME + pack, auto: booked on TIME, attended, pack 5 -> 5, no log. Pack only: 5 -> 4, 1 `CLASS_USED`. Explicit pack despite TIME: pack charged. Explicit TIME: no charge. EXPIRED TIME and PAUSED TIME: falls to the pack (charged). Other member's contract / expired contract chosen: 400 "此合約無法用於預約". The R3 `end_date DESC` ordering bug is gone (TIME preferred, `booking.ts:~214`) |
| B16 reserved credits | FIXED | 1 credit: 1st booking 201, 2nd 400 "合約可預約堂數不足" (member and desk); after cancelling the 1st, 2nd 201; 3rd 400 |
| B17 / decision 21 default | FIXED | member and desk cancel at 119 and at 15 min: 200, contract credits and logs untouched, first waitlister promoted `CONFIRMED` with `waitlist_promoted` notification (4 scenarios, R) |
| B17 with deadline setting (own backend 8430) | FIXED | `cancelBeforeHours=2`: member and desk at 119 min 400 "本館須於課前 2 小時取消正式預約"; at 121 min 200 + promotion; waitlisted member can still leave inside the window (200); value 99 rejected 400. Member UI text `BookingCard.vue:138` shows the hour count (C, not rendered). FAQ now says "取消不扣堂" (R3 bug 9 fixed) |
| D5 coach back-fill + complete | PARTIAL | Inside the 2 h window (ended 30 min ago): complete with unmarked 409 "請先完成所有已確認預約的點名"; back-fill 已出席 200, back-fill 未到 200 (no deduction); complete 200; credits and logs correct (attended -1 + `CLASS_USED`, absent 0). UI: 完成課程 disabled until all marked, back-fill via the confirm sheet works. PAST the window (ended 3 h ago, the R3 bug 1 scenario): coach attendance 400 "點名開放時間為開課前 30 分鐘至課後 2 小時"; coach complete 409 "已超過課後 2 小時的結課期限"; desk `/attend` works (200) but the session stays SCHEDULED, nothing can complete it, no cron (bug 1) |
| Capacity / FIFO / race | HOLDS | 10 parallel MEMBER bookings, capacity 3: 10 x 201, 3 CONFIRMED, WAITLIST positions 1-7, counts 3 / 7; three cancels promote in queue order (R) |
| Deduct-once | HOLDS | roll call then desk ENTRY and CLASS entry: 5 -> 4, 1 log; entry first then roll call: 5 -> 4, 1 log; desk attend then coach attend: 1 log; roll call twice: 1 log |
| Refund on session cancel | HOLDS | 2 attended + 1 no-show, coach cancels: 4,4,5 -> 5,5,5, `CLASS_REFUND` rows, all bookings CANCELLED, 3 `booking_cancelled` notifications, session CANCELLED |
| Coach flow (UI, real backend) | PASS | login (employee code), home, schedule, class detail, roll call confirm sheet, back-fill, complete, students (search Escape clears in Chromium), lessons, library, account, notifications |
| Coach roll-call buttons outside window | PARTIAL | 已出席 / 未到 stay enabled for a class +3 h away and one ended 3 h ago; the API refusal shows as a toast with the readable window text (R). 完成課程 is disabled while unmarked |
| Coach history statuses | FIXED | class detail: 已出席 / 未到 / 已取消 / 候補; status badges 待上課 / 已完成 / 已取消 |
| Coach notes / lesson plan / material whitespace | NOT FIXED | note content "   " 201 (and edit to "   " 200); lesson plan title "   " 201 via API and via the UI save button; material name "   " 201. Empty string is rejected (400 "請輸入內容" / "請輸入標題") (R) |
| Coach change password | PARTIAL | page shows "新密碼長度為 8–72 個字元", `minlength` from `password_min_length` of the settings (`coach-profile.ts:126`); API rejects 7 chars 400 "密碼至少 8 個字元"; but `coach-auth.ts:63-65` zod hard-codes `min(8)` besides the settings check; pure-digit "12345678" accepted (200); old token revoked (401). No complexity rule |
| 忘記密碼 link | NOT FIXED | `<a href="#">` (`coach-app/app/pages/login.vue:48`), dead link |
| `/login` while logged in | NOT FIXED | stays on the login form, no redirect |
| 404 page | NOT FIXED | default Nuxt English "404 Page not found: /nope-404 ... Go back home" (no `error.vue`), same inside the PWA |
| Decision 22 public / private materials | NOT IMPLEMENTED | `teaching_materials` has no visibility column; every coach sees every material (list as coach 甲 shows chen's materials); only the creator edits (R3) |
| Decision 23 coach clock-in in coach-app | NOT IMPLEMENTED | no coach attendance route, page or composable; admin-web clock-in only, and coaches cannot log into admin-web (decision 13 is implemented: 403 `COACH_APP_REQUIRED`) |
| B10 offline cold start, coach, 6 pages | FIXED (Chromium + WebKit iPhone) | students / lessons / library list and detail offline show "目前離線，請連線後重新載入。 重新載入" + 離線模式 badge, not "0 students" / "not found". After reconnect, clicking 重新載入 loads data on all 6 pages in both browsers (R). Remaining wart: coach home offline says "今日課程 13堂" and "今天沒有排定的課程" together (S3); previously visited detail data is not shown offline, only the message |
| D2 Notification undefined | FIXED | `delete window.Notification` in Chromium and WebKit iPhone: `/`, `/profile/notifications` ("推播通知 不支援"), `/profile`, `/bookings` all render (R) |
| D1 `/entry` | FIXED | online and offline cold start in both browsers: page "會員入場 請在櫃台出示會員入場碼，由櫃台人員掃描。 開啟會員入場碼" (static page, token in `#hash` ignored, by design after decision 14/15) |
| B8 regression | FIXED | Chromium and WebKit: offline workout x2 (one with exercise), measurement, booking cancel all queued ("已排入待同步"; cancel moves to 歷史 as 已取消); replayed exactly once after opening online (workouts 2 rows per browser, measurement 1 per browser, DELETE with `Idempotency-Key` 200, booking CANCELLED) |
| B11 member push (stubbed PushManager) | FIXED, real delivery UNVERIFIED | subscribe 200 + row; disable -> `DELETE /push/unsubscribe` 200, row gone, `subscription.unsubscribe()` called; evil endpoint -> 400 and the toast now says "請提供有效的推播端點" (specific) |
| B11 coach push | NEW, works (stub) | coach `/account/notifications` button 開啟此裝置推播 -> `POST /api/coach/notifications/push/subscribe` 200, row, toggle -> DELETE 200, row gone; bad endpoint shows "請提供有效的推播端點" |
| B11 missing VAPID reason | C only | `packages/shared/composables/useWebPush.ts:95,143` map `PUSH_NOT_CONFIGURED` to "推播服務尚未設定，請聯絡管理員。". Not run: I did not restart a backend without keys |
| Staleness indicator | NOT FIXED | `isOfflineData` / `lastSyncAt` are set in composables only; no page or component reads them (grep); only the 離線模式 badge exists |
| Inputs below 16 px | NOT FIXED | still 15 px in Chromium and WebKit: member `/login`, `/profile/security`, `/fitness/measurements/new`, `/fitness/goals/new`; coach `/account/change-password`, `/account/settings` (workouts/new, students search, lessons/new are 16) |
| Escape clears coach search | PARTIAL | cleared in Chromium; WebKit iPhone value stays "孫" (R, same as R3) |

## Payroll before / after recalculation (fresh employee 己, base 48,000, period 2026-12, taken after 15:00)
| Step | Status | OT h | Rate | OT pay | Commission | Bonus | Deductions | Net |
|---|---|---|---|---|---|---|---|---|
| S1 generated by manager, rate 200 (OT 1.5 h = 12-02 19:30) | PENDING | 1.50 | 200 | 300 | 0 | 0 | 0 | 48,300 |
| S2 manager PATCH manual amounts | PENDING | 1.50 | 200 | 300 | 500 | 1,000 | 2,000 | 47,800 |
| S3 check_out 12-02 moved to 20:00 (SQL), recalculated without a rate | PENDING | 2.00 | 200 | 400 | 500 | 1,000 | 2,000 | 47,900 |
| S4 approved, check_out moved to 21:00, recalc | APPROVED | 2.00 | 200 | 400 | 500 | 1,000 | 2,000 | 47,900 (unchanged, `skipped:1`) |
| S5 paid, recalc | PAID | 2.00 | 200 | 400 | 500 | 1,000 | 2,000 | 47,900 (unchanged) |
Same numbers earlier for 甲 (47,800 -> 47,900) and for 戊 with a punch change by an approved 補打卡 (42,000 -> 42,400). Recalc with `overtime_rate:250` on 甲: OT pay 500, net 48,000.

## New bugs
1. (S2) A session whose roll call was missed past the window can never be completed. Repro: session ended >2 h ago (SQL), booking CONFIRMED. Coach `POST /api/coach/classes/<booking>/attendance` -> 400 "點名開放時間為開課前 30 分鐘至課後 2 小時"; `POST /api/coach/classes/<session>/complete` -> 409 "已超過課後 2 小時的結課期限"; desk `POST /api/bookings/<id>/attend {attended:false}` -> 200, session still SCHEDULED (`coach-classes.ts:~584`, `booking.ts` markBookingAttendance). R3 bug 1 only half fixed (works inside the window). Script `r4-ops/d5.mjs`.
2. (S3) Overtime cannot be corrected from the UI for a closed punch: manager `PATCH /api/attendances/:id` edits only `work_hours`, which payroll ignores; changing `check_out` needs the employee. Only a 補打卡 request moves payroll (see table). Repro: `r4-ops/hr3.mjs`.
3. (S3) Coaches cannot request a punch correction at all (no admin-web login, no coach-app page), so the largest overtime earners cannot use bug 2's only path; same root as decision 23.
4. (S3) Excel / CSV 各假別天數 still raw JSON with English keys (`hr-payroll.ts:~722`, `leaveDays` passed through).
5. (S3) Whitespace-only coach note, lesson plan title, material name accepted (UI and API).
6. (S4) Coach app: `忘記密碼？` is `href="#"`; `/login` does not redirect when logged in; English default 404 page.
7. (S4) Generic "欄位格式有誤，請檢查輸入資料" for out-of-range `work_hours`, period format and negative amounts.
8. (S4) Coach home offline shows "今日課程 13堂" with "今天沒有排定的課程".
9. (S4) 15 px inputs; Escape in WebKit; no staleness indicator (carried over).
10. (S3) A PENDING or APPROVED slip older than the 3-month window can no longer be approved or paid (`validPayroll()` is applied to approve and pay), so an unattended slip gets stuck once the window moves (C, not run: no old row exists).

## Deltas versus decisions
- 16 (per-class QR shown by coach, scanned by member): not implemented, not tested (claim already says so).
- 21: matches by default and with a configured deadline (limit applies, message states it).
- 22: not implemented. 23: not implemented.
- 31: matches (manager self-approves own leave with approver = self; nobody else; cross-branch refused). Open: TP manager approved the HQ admin's leave.
- 40: matches for read, generate, edit, export own branch; approve / pay stay admin (and `hr` for approve) only.

## Questions
- Should a branch manager approve the general manager's (HQ admin) leave? Today yes (200). The admin cannot approve their own.
- Should the admin be able to pay their own slip once someone else approved it (no self-pay check)?
- Should the 3-month window also bind approve / pay for existing slips?
- Overtime rate is typed per generate call; should it live in employee data or settings?

## Not tested
- Real push delivery (desktop Chrome / FCM, iOS, Android): only stubbed `PushManager`; headless cannot subscribe for real. Missing-VAPID reason (code-read only).
- Real offline queue on iOS; real Safari; update flow; member-app UI text for the cancel deadline (code-read); manager-vs-admin approve UI buttons (code-read from `useHrAccess.ts`).
- Midnight edge of the payroll window with a live clock (evaluated the function at the boundary instants instead).
- Decision 16 flow; B3 signing.
- A WebKit console line `access control checks` for `/api/member/oauth/providers` on the member login page (S, one run, not analysed).

## Cleanup
- Deleted `frontend/apps/member-app-qa` and `coach-app-qa` from the snapshot (`ls frontend/apps` = admin-web, coach-app, member-app).
- Stopped by PID (`r4-ops/final-pids.txt`): backends 8430 (84146, 84148) and 8431 (85824, 85827), both wrangler servers and their workerd children (3402, 3403). Ports 8430, 8431, 3402, 3403 no longer listen; 8256, 3201-3203 still answer 200.
- Dropped DB `gym_nexus_r4_ops`. QA-OPS-R4 rows remain in `gym_nexus_qa`.
