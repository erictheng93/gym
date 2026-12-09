# R5 ops acceptance audit: HR, bookings, coach-app, PWA

Scripts, logs, screenshots: `/private/tmp/claude-501/s/467711425742/scratchpad/r5-ops/` (`hr*.mjs`, `b*.mjs`, `d5*.mjs`, `cu*.mjs`, `ws*.mjs`, `pwa/`, `shots/`).
Labels: R = reproduced (2+ runs or 2 paths), S = seen once, C = code-read only.

## Setup and what I inserted
- NOTHING was written to the shared stack (8256 / 3201-3203 / `gym_nexus_qa`). Everything ran on my own backend `127.0.0.1:8530` (tsx from the snapshot, `ENABLE_CRON=false`, CORS for 3502/3503, first without VAPID keys, later with throwaway VAPID keys) and my own database `gym_nexus_r5_ops` (db:push + db:seed).
- Production builds of COPIES `member-app-qa` / `coach-app-qa` (API_BASE_URL=8530) served with `wrangler pages dev` on 3502 / 3503. The coach UI tests also ran on that build, not on the dev server 3203.
- Inserted by API (admin / manager): employees `QA-OPS-R5-*` (E00001 to E00010), users `qa-ops-r5-{peer,hr,vice,front}@qa.test` (roles manager / hr / vice_manager / staff, password `OpsQa12345`), employee `QA-OPS-R5-薪資手算` (hand-computation).
- Inserted by SQL (scenario building only): base salary 40,000 / 48,000 on those employees, `custom_permissions {hr: all}` on the hr user, shift `QA-OPS-R5-平日班` (Mon-Fri 09:00-18:00, OT after 18:00) + `employee_shifts`, attendances for Dec 2026, 2 approved `leave_requests`, ~60 members `QA-OPS-R5-*` with `member_credentials` and contracts (`notes='QA-OPS-R5'`), classes `QA-OPS-R5-團課` / `QA-OPS-R5-台中團課`, ~50 class sessions, past-dated bookings, INCOME payment rows for refund tests.
- Side effects inside my own DB only: `allowCrossBranchEntry` toggled off and on; manager self-RESIGNED (restored by SQL); coach.lin password changed twice and restored to `Coach123x` (my DB, dropped).

## Verdict table
| Item | Verdict | Evidence |
|---|---|---|
| Dec 42 manager approves single (own-branch, other's slip) | FIXED | manager.taipei approves a peer slip 200; own slip 200 (`approved_by` = own employee, `approved_by_user_id` = own user). R |
| Dec 42 batch approve includes own slip | FIXED | `batch-approve [own(PENDING), peer, hr-slip]` approved_count 3, own row APPROVED (`hr2.mjs`). R |
| Dec 42 manager pays own-branch slip, incl. own | FIXED | pay own 200, pay front 200; `paid_by`, `paid_by_user_id`, `paid_at` set. R |
| Dec 42 other branch refused | FIXED | TC manager approve / pay TP slip 404 "找不到薪資記錄"; TP manager approve / pay TC slip 404; TP manager batch with a TC slip id: 200 `approved_count 0`, row untouched; admin approving the same slip works |
| Dec 42 hr cannot approve own slip | FIXED | single 403 "不能核准自己的薪資"; batch own only `approved_count 0`; hr batch own + other approves only the other. R |
| Dec 42 vice-manager / front desk | FIXED (cannot reach payroll at all) | both get 403 "權限不足" on list and approve (`staffPermissions` has no `payroll` for those roles) |
| Dec 42 hr pays | refused (as designed) | hr pay 403 |
| Dec 42 pay before approve / pay twice | FIXED | PENDING pay 400 "只能標記已核准的記錄為已發放"; second pay 400 |
| Dec 42 edit after APPROVED / PAID | FIXED | PATCH 400 "僅待核准的薪資可修改" both; recalculation returns `skipped:1`, row unchanged |
| Dec 42 who approved / paid and when | PARTLY (stored and in the API, not shown in the UI) | Migration `0023_salary_audit` adds `approved_by_user_id`, `paid_by`, `paid_by_user_id` to `salary_records`; `approved_by`, `approved_at`, `paid_at` already existed. Written by `hr-payroll.ts:546-551, 606-616`; returned by list and detail as uuids (`approved_by`, `approved_by_user_id`, `approved_at`, `paid_by`, `paid_by_user_id`, `paid_at`), no names. No admin-web page prints them (grep of `pages/hr/payroll/*`: only the `usePayroll.ts` / schema types). Rows from the seed have `approved_by` but no user id (legacy). Joined by SQL I get "李美玲 approved 2026-12-09 08:25 UTC, 李美玲 paid 08:25 UTC, user manager.taipei@gym.com" |
| Dec 47 export leave cell | FIXED | CSV (UTF-8 BOM, opens in Excel) and xlsx (read back with exceljs) both show `病假 0.5 天、事假 1 天`; no JSON. R |
| Dec 47 manager's DIRECT correction changes OT of a PENDING slip | FIXED | `PATCH /api/attendances/:id {corrected_check_out}` (or `work_hours`, which now moves check_out) by the manager: 200; recalculation: OT 1.5 -> 2.0 h (pay 300 -> 400, net 47,800 -> 47,900); `work_hours: 10.5` restores 1.5 h. See the table below. R |
| Dec 47 coach can file 補打卡 | FIXED (new) | coach-app `/account/makeup` (UI submit "已送出補打卡申請", list shows 待審核) and `POST /api/coach/me/makeup_requests` 201; manager approves via `PATCH /api/makeup_requests/:id` 200 and the attendance row is created. R |
| Dec 47 amounts other than base are manual | CONFIRMED | generate fills only work days, leave days, OT hours; OT pay = hours x the typed rate (0 when no rate typed); commission / bonus / deductions stay 0 until the manager PATCHes them; they survive recalculation |
| G1 manager creates employees, 3 sequential + 5 parallel | FIXED, with one condition (bug 2) | 8 x 201, codes E00001-E00008 unique, no 500 (`hr1.mjs`). R. The create works only WITHOUT `basicSalary`: with it the manager gets 403 "權限不足" |
| G3 manager sets admin / peer manager to RESIGNED | FIXED | PATCH status RESIGNED on admin and on a peer manager: 403 "只能修改較低職級的員工"; PUT and DELETE 403; other-branch manager 403. R |
| G3 side effect: manager resigns SELF | NEW BUG | see bug 1 |
| D5 (a) desk back-fills, then the session's coach completes | FIXED | session ended 3 h ago with 2 CONFIRMED: coach complete 409 "請先完成所有已確認預約的點名"; coach roll call 400 (window text); admin desk `/attend` present 200 (deducts 1, `CLASS_USED`), manager desk absent 200 (no deduction); coach complete 200 "課程已完成", session COMPLETED; the old 2-hour deadline on `complete` is gone. Coach UI repeated: 完成課程 disabled, desk back-fill, reload, enabled, "課程已完成" (`cu4.mjs`). R. Front desk (`staff`) gets 403 on `/attend`; vice-manager 200 (see questions) |
| D5 coach full flow (UI) | PASS | login (forgot-password panel) -> schedule -> class (ended 30 min ago) -> 已出席 sheet -> 未到 -> 完成課程 -> status 已完成 (`cu2.mjs`). R with `d5` API run |
| Dec 49 automatic NO_SHOW + completion at the deadline | NOT IMPLEMENTED | see decisions table. I ran every cron function (billing, analytics, contract-expiry, member-reminders) from a scratch tsx script against my DB with an unmarked booking on a session ended 6 h earlier: still CONFIRMED / SCHEDULED. Setting "no-show deducts" does not exist |
| Dec 48 plan flag "includes group classes" | NOT IMPLEMENTED | no column on `membership_plans` (schema.ts:186-202); `POST /api/membership-plans` with `includesGroupClasses` 400; TIME_BASED is always preferred for booking |
| Dec 48 earliest-expiring pack first | NOT FIXED (reversed) | member with packs exp 2027-09 and 2027-03, booking without choice: the 2027-09 pack was charged (5 -> 4) in BOTH creation orders; cause `booking.ts` `.orderBy(desc(contracts.endDate), contracts.id)` (~line 214). R |
| Dec 48 explicit choice respected | FIXED | explicit EARLY pack charged EARLY; explicit LATE charged LATE; TIME + pack: auto leaves the pack at 5, explicit pack 5 -> 4, explicit TIME 5 |
| r4 contract-selection cases | HOLDS | TIME preferred over pack; explicit pack honoured; other member's / expired contract id 400 "此合約無法用於預約" (r4 results; the TIME / pack / explicit cases re-run above) |
| Dec 50 overlapping bookings refused | NOT IMPLEMENTED | member app booked S1 (+300 min) then S2 (+330 min, overlapping): 201; waitlist of an overlapping session 201; no coach-side booking route exists (`/api/coach/classes/:id/bookings` 404). The desk refusal "您已預約此課程" in my run was a duplicate of the same session, not an overlap rule |
| Dec 50 cross-branch booking follows the setting | NOT IMPLEMENTED | `allowCrossBranchEntry` is read only by `check-ins.ts:286,336`. Member app: TP member books a TC session 201 with the setting ON and OFF. Desk: TP manager 404 "課程場次不存在" (branch scope, independent of the setting); admin 201 |
| Dec 50 earliest booking N days before class | NOT IMPLEMENTED | no setting (`bookingSettings` = `cancelBeforeHours`, `attendanceOpenMinutes`, `attendanceCloseHours`; 14 settings in total); member booked +30 d and +60 d sessions 201; a PATCH with `earliestBookingDays` / `noShowDeducts` 400 "設定格式或範圍錯誤" |
| Dec 44 full refund -> CANCELLED | PARTLY | (a) `POST /api/payments` REFUND for the full amount (2 x 500 of 1,000): contract stays ACTIVE and PAID, 2 future bookings stay CONFIRMED, waitlister not promoted, new booking 201 and desk entry 201 afterwards. (b) `POST /api/contracts/:id/cancel` with refund 1,000: contract CANCELLED, new booking 400 "沒有有效合約", desk entry 400 "會員無有效合約", BUT `payment_status` stays PAID (not REFUNDED), the member's 2 future bookings stay CONFIRMED and keep the seat, the waitlister is not promoted, no notification. R (`b3.mjs`, `b4.mjs`) |
| Regression: capacity / FIFO / 10-parallel race | HOLDS | capacity 3: 10 x 201, 3 CONFIRMED, 7 WAITLIST (positions unique), counts 3 / 7; three cancels promoted queue positions 1, 2, 3 in order, counts 3 / 4 |
| Regression: deduct once | HOLDS | roll call then desk ENTRY and CLASS: 5 -> 4, one `CLASS_USED`; entry first then roll call: 5 -> 4, one log; roll call twice 1 log; desk attend then coach attend 1 log |
| Regression: refund on session cancel | HOLDS | 2 attended + 1 no-show, coach cancels: packs 4,4,5 -> 5,5,5, 3 bookings CANCELLED, session CANCELLED |
| Regression: free cancel at 15 min (defaults) | HOLDS | member and desk cancel 200, pack untouched, no log; default `cancelBeforeHours` 0 |
| Coach 忘記密碼 | FIXED | now a `<details>` "忘記密碼？" that expands "請向所屬場館的管理員提供員工編號，由管理員重設密碼。" (`login.vue:79-82`); no navigation |
| Coach `/login` while logged in | NOT FIXED | stays on the login form (R, `cu1.mjs`) |
| Coach 404 page | FIXED | "找不到頁面 您開啟的頁面不存在或已移除。 回到教練首頁" (`error.vue`) |
| Whitespace note / lesson-plan title | FIXED | note create and edit 400 "請輸入內容"; lesson title create and edit 400 "請輸入標題"; UI: 儲存教案 disabled for "   " |
| Whitespace material name | NOT FIXED | API create `name:"   "` 201 and edit to "   " 200 (schema `z.string().min(1)` without trim, `coach-teaching-materials.ts:120`); category "   " also 201; UI form with name "   " + category "QA": toast "教學資源已建立". R (2 paths) |
| Pure-digit password / rules shown | FIXED | page shows "新密碼長度為 8–72 個字元，須含大小寫字母與數字"; `12345678` and `abcd1234` rejected "密碼需包含大寫字母"; 7 chars blocked by `minlength`; `Coach12345` accepted |
| Roll-call buttons outside the window | NOT FIXED (API still guards) | 已出席 / 未到 enabled for a class +3 h away and one that ended 3 h ago; clicking shows the toast "點名開放時間為開課前 30 分鐘至課後 2 小時…". R |
| History statuses | FIXED | class detail shows 已出席 / 未到 / 已取消 / 候補 |
| Account pages styling | PARTIAL | `/account` and `/account/change-password` are in the card style; `/account/settings`: "聯絡電話" label wraps and the 儲存聯絡電話 button sits on the card edge, back link in default browser blue; `/account/makeup`: native unstyled date / time / select / textarea, underlined default link (`shots/cu-acc_*.png`). S4 |
| Offline cold start, coach, 6 pages | FIXED (Chromium + WebKit iPhone) | students / lessons / library list and detail offline: "目前離線，請連線後重新載入。 重新載入" + 離線模式; after reconnect the button reloads real data on all 6 in both browsers. R |
| Member home + `/profile/notifications` with `Notification` undefined | FIXED (both engines) | `/`, `/profile/notifications` ("推播通知 不支援"), `/profile`, `/bookings` render. R |
| `/entry` cold start | FIXED | online and offline, both engines: "會員入場 請在櫃台出示會員入場碼…" |
| Offline replay once | FIXED | offline: 2 workouts + 1 measurement + 1 booking cancel queued ("已排入待同步"); on a fresh online open each replayed once with an `Idempotency-Key` (workouts 201, measurement 201, DELETE 200); DB: 2 rows per workout note and 2 measurement rows = once per browser; both bookings CANCELLED. R (Chromium and WebKit) |
| Staleness indicator | NOT FIXED | with the cache aged 2 h and offline, the page shows only the 離線模式 badge, no "last updated" text; `lastSyncAt` is only used as a refetch trigger (`bookings.vue:25`, `workouts/index.vue:18`). Offline `/profile` with expired cache shows "姓名 - 手機 -" |
| Inputs below 16 px | NOT FIXED | still 15 px: member `/login` (2), `/profile/security` (3), `/fitness/measurements/new` (5), `/fitness/goals/new` (5); coach `/account/change-password` (3), `/account/settings` (1). Both engines. R |
| Escape clears coach search | PARTIAL | Chromium cleared; WebKit iPhone value stays "孫". R |
| Push: stubbed subscribe / unsubscribe | FIXED, real delivery UNVERIFIED | member: subscribe 200 (FCM and Mozilla endpoints), unsubscribe `DELETE` 200, `subscription.unsubscribe()` called; coach: subscribe 200 / unsubscribe 200; evil endpoint 400 with "請提供有效的推播端點" on both |
| Push: missing VAPID message | FIXED (live) | backend without keys: `GET /api/member/push/vapid-public-key` 503 `PUSH_NOT_CONFIGURED`, toast "推播服務尚未設定，請聯絡管理員。" on member and coach |

## Payroll hand computation (employee 薪資手算, base 48,000, period 2026-12)
Inputs: shift 09:00-18:00, OT after 18:00; punches 12-01 09:00-18:00, 12-02 09:00-19:30, 12-03 09:00-18:00, 12-08 09:00-18:00; approved leave 12-07 personal 1 day (full), 12-03 sick half day.
| Step | Hand computation | System (DB) | Match |
|---|---|---|---|
| Work days | 4 distinct punch days | 4 | yes |
| Leave | personal 1 + sick 0.5 | `{"sick":0.5,"personal":1}`, export "病假 0.5 天、事假 1 天" | yes |
| S1 generate, rate 200 | OT 12-02 18:00-19:30 = 1.5 h; pay 1.5 x 200 = 300; net 48,000 + 300 = 48,300 | OT 1.50, pay 300.00, net 48,300.00 | yes |
| S2 manager PATCH commission 500, bonus 1,000, deductions 2,000 | 48,000 + 300 + 500 + 1,000 - 2,000 = 47,800 | net 47,800.00 | yes |
| S3 manager DIRECT correction 12-02 check-out to 20:00, recalc without rate | OT 2.0 h; pay 400 (rate kept); net 48,000 + 400 + 500 + 1,000 - 2,000 = 47,900 | OT 2.00, pay 400, net 47,900, manual 500 / 1,000 / 2,000 kept | yes |
| S4 correction via `work_hours: 10.5` (check_out = check_in + 10.5 h = 19:30), recalc | OT 1.5 h; net 47,800 | OT 1.50, pay 300, net 47,800 | yes |
| Export csv / xlsx row | 4, leave text, 48,000, 1.5, 300, 500, 1,000, 2,000, 47,800, 待審核 | identical in both files | yes |

## Decisions table
| # | Status | Evidence |
|---|---|---|
| 16 per-class QR (coach shows, member scans) | not yet | no per-class QR route, page or composable in coach-app or backend (grep `qr` in `coach-*.ts` and coach-app: nothing) |
| 22 public / private materials | partly | `teaching_materials` has no visibility column (19 columns checked); coach lin lists coach chen's materials (200, 1 row); but only the creator can edit / delete: lin PATCH and DELETE chen's material 404 |
| 23 coach clock-in in coach-app (IP + GPS) | not yet | no coach attendance route, page or GPS code in coach-app. The new 補打卡 page (see table) is only the correction path, so a coach still cannot clock in |
| 42 manager approves / pays own-branch payroll incl. own slip, audit | implemented (audit not visible in the UI) | rows above; stored in `salary_records` columns of `0023_salary_audit` |
| 44 full refund -> CANCELLED, REFUNDED, bookings cancelled | partly | only the contract-cancel-with-refund path sets CANCELLED and stops entry / booking; REFUNDED never set, future bookings and seats kept, waitlist not promoted; the ordinary payments REFUND path changes nothing |
| 47 payroll phase 1 | implemented | export cell readable, direct correction flows into OT, coach can file 補打卡, amounts manual. Gap: bug 2 (base salary) |
| 48 plan decides class coverage; earliest-expiring pack first | not yet | no plan flag; pack order is latest-expiring first |
| 49 automatic NO_SHOW + completion; no-show deducts setting | not yet | no job and no setting (all cron jobs run, no effect) |
| 50 overlap, cross-branch setting, N days earliest | not yet | none of the three exists |
| 43 (extra, not asked) | partly | manager: users 201; membership-plans, classes, job-titles, tenant settings 403 |

## New bugs
1. (S3) A manager can set THEIR OWN employee record to RESIGNED and is locked out. Repro: log in as `manager.taipei@gym.com`; `PATCH /api/employees/<own employee id> {"status":"RESIGNED"}` -> 200; every later call (e.g. `GET /api/members`) -> 403 "權限不足" (`staffPermissions` rejects non-ACTIVE employees). Same for decision 45 (nobody may deactivate themselves). R (twice, `hr5.mjs`, `hr6.mjs`).
2. (S3) Base salary of a manager-created employee cannot be set by the manager, so the slip is 0. Repro: manager `POST /api/employees` without `basicSalary` -> 201 (`basicSalary` null); with `basicSalary` -> 403 "權限不足" (`employees.ts:261`); manager `PATCH /api/employees/:id {basicSalary}` 403; `POST /api/payroll/generate` for that employee -> base 0.00, net 0.00. With decision 47 ("amounts typed by the manager") and decision 43/40 the manager has no way to enter the base; only admin / hr can. R (`hr9.mjs`, `hr8.mjs`).
3. (S3) Decision 44 incomplete: after `POST /api/contracts/:id/cancel` with a full refund the member's future bookings stay CONFIRMED and keep the seats, waitlisters are not promoted, `payment_status` stays PAID. Repro: member with CONFIRMED booking on a cap-1 session and a waitlister; cancel the contract with refund 1,000 of 1,000; check `bookings`, `contracts.payment_status`. R (`b4.mjs`). Plain `POST /api/payments` REFUND of the full amount changes nothing (`b3.mjs`).
4. (S3) Auto pack selection charges the LATEST-expiring pack (decision 48 wants the earliest). Repro: member with packs exp 2027-03-01 and 2027-09-01, 5 credits each, book without `contractId`, roll call -> the 2027-09 pack 5 -> 4. R (`b2.mjs`).
5. (S3) Coach material name / category accepts whitespace-only (UI and API, create and edit). Repro: coach-app `/library/new`, name "   ", category "QA" -> "教學資源已建立"; or `POST /api/coach/teaching-materials {type:"EXERCISE",category:"QA",name:"   "}` 201. R.
6. (S4) Coach roll-call buttons are enabled outside the window (only an error toast). `/login` does not redirect when logged in.
7. (S4) Coach account pages: `/account/settings` label wrap + button on the card edge; `/account/makeup` native unstyled controls and default-blue links.
8. (S4) Payroll approver / payer is stored but only as uuids in the API; no screen shows who approved or paid and when (decision 42 asks for a record; the record exists).
9. (S4) 15 px inputs and Escape in WebKit are unchanged from r4.

## Questions
- Front desk (`staff`) gets 403 on `POST /api/bookings/:id/attend`, so only manager, admin and vice-manager can back-fill. Is "the desk back-fills" meant to include the front desk?
- A vice-manager can mark attendance (deducts credits) but cannot see payroll. Intended?
- Decision 48 asks for the earliest expiry; should an explicit TIME_BASED preference stay as is when the plan excludes classes?

## Not tested
- Admin-web UI (payroll pages, desk back-fill screen, employee form, settings page): all HR / bookings checks used the API on my backend; the dev admin-web is bound to the shared API. The "approved / paid by" display claim is code-read only.
- Real push delivery (FCM, APNs): only stubbed `PushManager`. Real offline behaviour on iOS Safari; update flow.
- Decision 49 job: there is none to run; the scratch script only proves the existing cron functions do nothing to bookings. Decision 50 "waitlist" overlap beyond the single case above.
- Payroll window edges, other period months, and the 3-month stuck-slip risk from r4 (not re-run).
- Decision 45 / 46 and the rest of the member / coach regression outside the list.

## Cleanup
- Stopped by recorded PID (`r5-ops/final-pids.txt`): backend 25152 / 25154 (an earlier backend 1285 / 1312 and 21822 / 21871 stopped when restarted with / without VAPID), wrangler 11937 / 11939 with children 11941 / 11942 and workerd 12032-12035. Ports 8530, 3502, 3503 no longer listen; 8256, 3201, 3202, 3203 still return 200. Other agents' processes untouched.
- Deleted `frontend/apps/member-app-qa` and `coach-app-qa` from the snapshot (`ls frontend/apps` = admin-web, coach-app, member-app). A temporary `backend/r5-ops-cron.ts` in the snapshot was removed right after the cron run.
- Dropped database `gym_nexus_r5_ops`. No rows were created in `gym_nexus_qa`.
