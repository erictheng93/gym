# R3 ops acceptance audit: HR, class booking, coach-app

Auditor: r3-ops. Stack: QA stack (API 8256, admin 3201, member 3202, coach 3203), DB `gym_nexus_qa`. Scripts, outputs and screenshots: `/private/tmp/claude-501/s/467711425742/scratchpad/r3-ops/` (`*.mjs`, `*.out`, `shots/`).
Labels: R = reproduced (run at least twice or via two paths), S = seen once, C = code-read only.

## Rows I created (all tagged QA-OPS)
- 3 employees + staff users via the admin API: 員工甲 (Taipei, COACH title, 48,000, `ops.a@qa.test`, code E00008), 員工乙 (Taipei, FRONT, 36,000), 員工丙 (Taichung). Password `OpsQa12345`.
- SQL inserts: `leave_balances` ANNUAL 10 for 員工甲; 3 shift_schedules (QA-OPS-平日班 Mon-Thu 09-18, 夜班 Fri 22-06, 週末班 Sat/Sun 10-14, with `overtime_start_after`) + `employee_shifts`; 7 attendance rows and 6 leave_requests for 員工甲 in Nov 2026; payroll rows 2026-11 and 2099-12 (via API).
- 16 members QA-OPS-M1..R10 (member_codes QAO001-016) with `member_credentials` copied from the seed password hash, 18 ACTIVE contracts `QA-OPS-C*` (COUNT 5 credits, TIME unlimited, mixes), class `QA-OPS-團課`, about 30 class_sessions and bookings at times relative to now, 1 coach_member_assignment (chen -> M1), 1 notification row for 員工甲, 2 performance reviews.
- Extra: scratch DB `gym_nexus_r3_ops` (copy of QA DB, **dropped**), SMTP sink :8331 and hang server :8332 (both stopped). Seed login accounts were not modified; coach.chen / managers / admin were only used to log in and to file/approve QA-OPS-tagged requests (manager.taipei and admin each filed one QA-OPS leave).

## Verdict table
| Item | Verdict | Evidence (short) |
|---|---|---|
| B13 leave/makeup approval | FIXED | Manager Taipei approved/rejected own-branch leave and makeup (API R, admin UI S); Taichung manager and Taipei manager each got 404 on the other branch's request; peer staff 404; self-approval 403; double cancel 409. Approver = role + same branch, not `supervisor_id` (`backend/src/routes/hr-requests.ts:49-65` `canReview`: admin/super_admin anywhere; manager/hr role or HR title in the employee's branch; vice_manager/AMGR only with `hr.update` permission; never self). |
| B13 cancel restores balance | FIXED | ANNUAL 10: file 2 days p2 -> approve u2 -> cancel u0/p0; second cancel 409 "申請已處理" (R). |
| B13 no balance row, sick leave | FIXED | 員工乙 (no balance rows) filed SICK: 201, no balance touched, rejected/approved fine. ANNUAL with no row: 409 "找不到請假餘額". Own-request approval 403 for manager and admin. |
| B14 hours aggregated | FIXED (as specified) | See hand-computed table: work days, OT hours and per-type leave days match. 1.33 gone. |
| B14 amounts | PARTIAL (known) | Net = base salary. Late/early/absence/leave never reduce pay; overtime_pay stays 0 although hourly_rate and OT hours are stored; no insurance/pension; commission never computed. All typed by hand. |
| B14 regenerate | NOT FIXED | Second `generate` returns skipped:1; record keeps old OT even though attendance changed (R). No delete/recompute route. |
| B14 Excel export | FIXED | xlsx 200, opens with exceljs, cells = DB (OT 6.5, 1300, 500, 1000, 2000, 48800). Leave-days cell is a raw JSON string `{"sick":1.5,...}` (S4). |
| A12 payroll | PARTIAL | Edit after APPROVED/PAID: API 400, UI shows no 調整 button on APPROVED (seed record) and no buttons on PAID. Negative bonus/deductions 400, net<0 400, 3 decimals 400, `2026-13`, `2026-00`, `26-1` 400 (UI period is a dropdown). `2099-12` ACCEPTED (record created, no delete route). UI negative entry shows only the generic "欄位格式有誤". |
| B15 late/early both weekday and weekend | FIXED | Mon-Thu, Fri night (cross-midnight), Sat, Sun all as hand-computed (R). |
| B15 timezone | FIXED | Browser in Asia/Taipei, UTC and America/Los_Angeles (20:12 Dec 8 local) all show 12:12 and 2026年12月9日; past rows show 08:05/16:10 (S). |
| B15 IP + GPS | FIXED | Admin-web clock-in and clock-out: `location_ip/gps` and `checkout_ip/gps` stored (`::1`, `25.033,121.5654`) (S via UI). |
| B15 coach-app clock-in | NOT PRESENT | No attendance route in `coach-*.ts`, no page in coach-app. Clock-in exists only in admin-web `/hr/attendance`. |
| A13 | FIXED | B/manager/admin punching for another employee 403; client `check_in` / `check_out` ignored (server time); X-Forwarded-For ignored; check-out of someone else's record 403; staff work_hours edit 403, manager correction 200 (R). |
| A14 performance | FIXED | Edit after submit and after approval 404 for manager and admin; cross-branch manager 404 on read/edit/submit/create; non-reviewer manager 404 on edit; manager approve 403. Message is "找不到" rather than "locked" (S4). |
| B16 0-credit waitlist | FIXED | 0-credit member joining a full class 400 "合約可預約堂數不足". |
| B16 promotion failure notice | FIXED | Waitlister with 0 credits: not promoted, keeps place, `waitlist_credit` notification; expired contract: booking cancelled + `waitlist_cancelled`; success: `waitlist_promoted`. |
| B16 position identical | FIXED | Admin list and member list both 1/2, 2/2, then 1/1 after promotion. |
| B16 credit release after class | FIXED but unmanaged | Not a cron: `reservedClassCounts` (`backend/src/services/booking.ts:63-71`) ignores CONFIRMED bookings once `session_date+end_time` has passed. Verified: ended-class unmarked booking does not block a new booking (remaining stays 1). No job needed or exists. Booking stays CONFIRMED forever (see new bug 1). |
| B16 contract order | NOT FIXED (declared) | `createBooking` orders `end_date DESC` (`booking.ts:~213`). Member with unlimited TIME ending 2027-12-31 + COUNT ending 2027-03-31 gets TIME (no charge); with TIME ending 2027-01-31 + COUNT ending 2027-12-31 gets the COUNT pack (charge) (R). |
| B17 waitlist leave | FIXED | Waitlisted leave 60 min before start 200; after start 400 "課程已開始，無法退出候補". |
| B17 confirmed cancel | PARTIAL / conflicts with decision 21 | 121 min: 200; 119 min: 400 "課程開始前 2 小時內無法取消" for member API and staff API (R). |
| B17 UI text | PARTIAL | Member page shows only "已過線上取消期限，請洽櫃台。" (no deadline time, no reason). Support FAQ (`frontend/apps/member-app/app/pages/profile/support.vue:47`) says late cancel "會計入已使用堂數"; backend never deducts. |
| A7 / decision 14 | FIXED | COUNT member: roll call then entry (and CLASS entry) = remaining 5 -> 4, 1 CLASS_USED log. Entry first then roll call = 4, 1 log. Entry alone: TIME member and COUNT member 0 deducted, no log (R). `/api/member/check-in/qr` no longer exists (401 unauthenticated). |
| A8 | FIXED | Attended x2 + no-show x1, coach cancel: both charged members refunded (CLASS_USED:1 + CLASS_REFUND:1), no-show untouched, all bookings CANCELLED, 3 `booking_cancelled` notifications, session CANCELLED with reason; double cancel 400 ALREADY_CANCELLED; roll call after cancel 400. Roll call window: 45 min before start 400, 25 min before 200; closes 2 h after end (`booking.ts` markBookingAttendance). |
| Capacity / FIFO / race | HOLDS | 10 parallel staff bookings on capacity 3: 3 CONFIRMED, 7 WAITLIST positions 1-7, counts 3/7; cancels promote in position order (R). |
| B12 roll-call notes | FIXED | Coach UI note -> reload shows "教練筆記" -> `class_records.coach_notes` (R, 3 notes). Note: the coach_notes of the latest mark overwrites the previous one for that booking. |
| B21 job title | FIXED | `/account` shows 職稱 教練. |
| B21 settings page | FIXED, rough | Phone field + save, change-password link, logout. Back link is default blue, label wraps, logout not full width (S4). |
| B21 logout warning | FIXED | Offline roll call queued; 登出 shows confirm "目前沒有網路，還有 1 筆資料尚未上傳…"; dismiss keeps session (S). |
| B21 waitlist on complete | FIXED | Complete: waitlisted booking CANCELLED + notification "候補未遞補" (S). |
| Coach core flow | PASS | Login -> class -> attended / absent / change mark -> complete (UI, real backend); students list; 5 note types create, edit, delete; unassigned coach 403; lesson plan `rest_seconds` 90 round-trips; change password (wrong current 401, new works, old token 401); `coach-notifications` list + mark read (other coach 404). |
| Library ownership | PARTIAL vs decision 22 | Only creator can edit/delete (other coach 404). There is no public/private flag (no column), every coach in the tenant sees every material, no manager publish path. |
| B18 reminders | FIXED (30/14/7, 24h/2h) | Own scratch DB + SMTP sink, function `runMemberReminders` (`backend/src/cron/reminders.ts`). Sent by email: contracts ending in 30, 14, 7 days; booking 24 h (booked >=24 h before) and 2 h. NOT sent: contracts ending in 3, 1, 0 days (SQL `IN (30,14,7)`), opt-out members (contract_expiry / booking_reminder false), class 30 h away, booking made <24 h before. Sink down: row stays `pending`, data null, 1 failed send logged; next run sends and marks `active` with `["email"]`; further runs send nothing (6 -> 6 messages). Channels only email here (no push subscriptions, SMS default off, SMS path not exercised). |
| B19 timeouts | FIXED | Mitake `sendSms` against a never-answering server returned `SMS service error` after 10,078 ms; LINE Pay call threw TimeoutError after 10,001 ms (S). OAuth token exchange has `AbortSignal.timeout(10_000)` (`routes/member-oauth.ts:191`, C, not run). SMTP 10 s, push 10 s, R2 30 s in code (C). |

## Hand-computed payroll comparison (員工甲, 2026-11, base 48,000, hourly 48000/240 = 200)
Shifts: Mon-Thu 09:00-18:00 (grace 10, early 10, OT after 18:00); Fri 22:00-06:00 (grace 10, early 10, OT after 06:00); Sat/Sun 10:00-14:00 (grace 5, early 5, OT after 14:00). Punches in Taipei time:

| Day | In -> Out | Hand: late / early / OT | API timing | DB/other |
|---|---|---|---|---|
| Mon 11/2 | 09:25 -> 18:00 | 25-10=15 / 0 / 0 | 15 / 0 / 0 | |
| Tue 11/3 | 08:55 -> 17:35 | 0 / 25-10=15 / 0 | 0 / 15 / 0 | |
| Wed 11/4 | 09:05 -> 20:30 | 0 / 0 / 2.5 | 0 / 0 / 2.5 | |
| Thu 11/5 | no punch, no leave | absence | not represented anywhere | no absence count |
| Fri 11/6 (to Sat 06:30) | 22:20 -> 06:30 | 20-10=10 / 0 / 0.5 | 10 / 0 / 0.5 | |
| Sat 11/7 | 10:03 -> 13:40 | 0 / 20-5=15 / 0 | 0 / 15 / 0 | |
| Sun 11/8 | 10:20 -> 15:30 | 20-5=15 / 0 / 1.5 | 15 / 0 / 1.5 | |
| Mon 11/9 | 09:00 -> 18:00 | 0 / 0 / 0 | 0 / 0 / 0 | |

Leave (approved, SQL): ANNUAL 11/10 (1 day); SICK 11/11 half day; PERSONAL 11/12-13 (2 days); SICK 11/30-12/2 (3 days, 1 inside November). Pending 11/17 and rejected 11/18 must be ignored.

| Field | Hand | API (`GET /api/payroll/salary-records`) | DB `salary_records` | UI detail | Excel |
|---|---|---|---|---|---|
| work_days | 7 | 7 | 7 | n/a | 出勤天數 7 |
| overtime_hours | 2.5+0.5+1.5 = 4.5 | 4.5 | 4.50 | "0 小時"-style label per record | 4.5 (later edited to 6.5) |
| leave_days | annual 1, sick 0.5+1 = 1.5, personal 2 | `{"sick":1.5,"annual":1,"personal":2}` | same jsonb | | raw JSON string |
| hourly_rate | 200 | 200 | 200.00 | | |
| overtime_pay | rule pending | 0 | 0.00 | NT$0 | 0 |
| deductions | rule pending (late 40 min, early 30 min, 4 absent-ish days) | 0 | 0.00 | | 0 |
| net_salary | 48,000 as built | 48,000 | 48000.00 | 實發金額 | 實發薪資 |

Inputs flow: `employees.basic_salary` -> base_salary, hourly_rate; `attendances` (distinct Taipei days) -> work_days; `attendanceTiming` OT -> overtime_hours; approved `leave_requests` overlap with the month -> leave_days by type (calendar days, half day = 0.5). Not flowing: late/early minutes, absences, overtime_pay, deductions, commission, bonus, insurance, pension. These must be typed by hand through PATCH (overtime hours edit requires overtime_pay in the same call). After hand entry (OT 6.5, pay 1,300, commission 500, bonus 1,000, deductions 2,000) net = 48,000 + 1,300 + 500 + 1,000 - 2,000 = 48,800 in API, DB, UI and Excel (all agree).
Regenerate: after I moved the 11/9 check-out to 20:00 (attendance API now reports OT 2) `generate` returned skipped:1 and the record kept 4.5 (R).

## New bugs
1. (S2) Session cannot be completed when a CONFIRMED booking is left unmarked past the roll-call window. Repro: session ended >2 h ago, booking CONFIRMED (SQL), coach: `POST /api/coach/classes/<booking>/attendance {attended:false}` -> 400 "點名開放時間為開課前 30 分鐘至下課後 2 小時"; `POST /api/coach/classes/<session>/complete` -> 409 "請先完成所有已確認預約的點名". Session stays SCHEDULED, booking stays CONFIRMED forever; no auto no-show job. (R, t4.mjs)
2. (S2, money) Wrong contract charged when a member holds an unlimited TIME_BASED and a COUNT_BASED pack: `booking.ts` orders by `end_date DESC`; member with TIME ending earlier than COUNT is booked on the COUNT pack and loses a credit at roll call although covered by the unlimited pass (R, b17.mjs, t3.mjs). Declared pending by developer.
3. (S3) Payroll `generate` never refreshes an existing row; no delete/recompute; a PENDING record goes stale after attendance/leave corrections (R, b14b.mjs).
4. (S3) Payroll amounts not derived (see table); pay rules pending. A reviewer will see 0 deduction for a month with late, early, absence and unpaid leave.
5. (S3) Store manager (decision 12: sees own-branch salary) gets 403 on every payroll route (`hr-payroll.ts` `HR_ADMIN_ROLES` = super_admin/admin/hr). Manager cannot generate/list/export.
6. (S4) `2099-12` accepted as payroll period; no future-period check (R).
7. (S4) Excel 各假別天數 cell contains raw JSON with English keys.
8. (S4) Performance edit after submit returns 404 "找不到績效考核記錄" instead of a locked message.
9. (S4) Member-app FAQ says late cancellation is charged; backend never charges (contradiction, and contradicts decision 21).
10. (S4) Coach settings page spacing/typography unfinished (screenshot `shots/coach-settings.png`).
11. (S4) Payroll edit negative amount: UI shows generic "欄位格式有誤，請檢查輸入資料" without field name.
12. (C) Coach login (`coach-auth.ts:152-175`) looks up any employee by email/code and never checks job title or role; a front-desk employee with a user could log into coach-app. Not run.

## Deltas versus product decisions
- 13 (coaches cannot log into admin-web): NOT implemented. coach.chen@gym.com (role staff, COACH title) logs into admin-web and opens `/hr/attendance` (screenshot `shots/coachchen-admin.png`, sidebar shows 人資 / 行銷 / 系統 entries).
- 14 (entry never deducts; <=1 credit per visit; every deduction logged): matches.
- 21 (all cancellations allowed, never deduct): not matched. Confirmed bookings cannot be cancelled within 2 h by member or staff; UI text and FAQ describe the old rule; no deduction exists.
- 22 (public vs private materials, managers publish): not implemented. Creator-only edit/delete exists; no visibility field; every coach sees every material; no manager path.
- 23 (coaches clock in via coach-app with IP and GPS, no branch restriction): no coach-app clock-in. Admin-web clock-in records IP/GPS on both punches and does not restrict to the branch.

## Questions
- An HQ admin's own leave can never be approved (no self-approval, no second admin). Taipei manager's pending list includes HQ admin 王大明's requests: should a branch manager approve the GM's leave? (I did not approve one.)
- Roll-call note: marking the same booking again overwrites the earlier `coach_notes`; intended?

## Not tested
- Real SMTP/push/SMS delivery, SMS fallback channel, push-subscription reminders, employee-facing expiry rows (salesperson / assigned coach), quiet hours.
- OAuth token-exchange timeout at runtime (code-read only); SMTP/R2/push timeouts at runtime.
- A real offline queue replay after reconnect in the coach app (only the queued state and the logout warning).
- Vice-manager / HR / AMGR approver paths for leave (no such accounts); decision 10 role model (still 5-role enum `admin/manager/staff/...` plus `hr`, `vice_manager` in code).
- Member-app UI for waitlist leave and credit release (API only); the 10-parallel race was staff API, not member API.

## Cleanup
Stopped the SMTP sink (pid file `sink.pid`) and hang server (`hang.pid`); dropped `gym_nexus_r3_ops`. All Playwright browsers closed. No QA stack process was touched. QA-OPS rows remain in `gym_nexus_qa`.
