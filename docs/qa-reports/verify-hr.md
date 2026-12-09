# HR module verification (admin-web + Hono backend), QA DB `gym_nexus_qa`

Method: headless Playwright 1440x900 against admin-web :3001 (Playwright `clock` used to fake punch times), API calls with curl using each account's session, read-only SQL for checks. Snapshot code only. Machine date 2026-12-09 (Wed), Asia/Taipei.
Accounts: admin = HQ_ADMIN, manager.taipei / manager.taichung = STORE_MGR, coach.chen/lin = COACH (staff role). Scripts, screenshots: `verify-hr/work/*.mjs`, `verify-hr/shots/`.
Labels: REPRODUCED (twice) / SEEN ONCE / CODE-READ.

## 0. What I inserted / changed (all tagged `QA-HR-` unless stated)
No raw SQL INSERT/UPDATE was needed; everything went through UI or API. SQL was read-only.
- salary_records: EMP001 Dec row (generated through UI, then edited/approved/PAID: now PAID). **21 junk PENDING rows** (7 employees x periods `2026-13`, `2026-00`, `2099-12`) created by bug 6; there is no DELETE endpoint, I left them. Seed row EMP005 Dec: OT 938->931, net 50134->50127 after a notes-only PATCH (bug 8).
- Leave: coach.chen ANNUAL 12/21-22 APPROVED, ANNUAL 12/23-31 PENDING (uses his remaining 9 days); seed EMP004 12/14-16 now REJECTED; seed EMP005 12/28 half-day now APPROVED (used 4.5); admin self SICK 12/30 created then CANCELLED.
- Makeup: EMP004 12/03 CHECK_OUT 22:03 approved, 12/04 BOTH approved (new attendance row), 12/05 two duplicates approved (row created), 2020-01-01 BOTH left PENDING; seed EMP005 12/02 REJECTED.
- Attendance rows (EMP004 12/10, 12/11; EMP005 12/11, 12/14 cross-midnight) kept; test rows with future/backdated dates were deleted via API.
- Performance reviews: 98a6d693 (EMP004, APPROVED, score tampered to 10), 62043463 (self review), 941781a5 (duplicate), b232c387 (EMP005, rejected to DRAFT), 283f1c1e (period "garbage").
- Shifts: QA-HR-夜班 and 4 `QA-HR-mx*` shifts (soft-archived), EMP005 assignment changes reverted. EMP006 basicSalary changed 40000->40001->40000 (reverted).

## 1. Coverage
| Flow | Result |
|---|---|
| Clock in/out via UI, work hours | PASS (6.83 h for 14:40-21:30, matches DB) |
| Late/early vs the employee's own shift (EMP005 single 晚班) | PASS (late 25 = 40-15 grace, early 15; UI shows 遲到) |
| Late/early for employee with weekday + weekend shift (EMP004, EMP007) | **ISSUE** bug 10 |
| Cross-midnight shift 22:00-06:00, punch 22:10 -> 05:30 | PASS (early 15, 7.33 h) |
| Cross-midnight, arrival after midnight | **ISSUE** bug 19 |
| Timezone Asia/Taipei vs browser | **ISSUE** bug 18 |
| Overtime from attendance | **ISSUE** bug 20 (never computed) |
| IP / GPS stored on punch | **ISSUE** bug 11 (still null) |
| Makeup request -> approve updates attendance (CHECK_OUT, BOTH insert, duplicate) | PASS; reject leaves attendance untouched PASS |
| Leave: request, half-day, overlap 409, exceed balance 409, approve (used/pending move correctly), reject (pending released), self-approve 403, log rows | PASS (error text is generic in UI, bug 16) |
| Leave: hourly leave, 補休, overtime request | NOT IMPLEMENTED (types: ANNUAL SICK PERSONAL MATERNITY BEREAVEMENT OTHER) |
| Leave: cancel after approval restores balance | **ISSUE** bug 13 (not possible) |
| Leave: branch manager approves | **ISSUE** bug 12 |
| Leave reflected in attendance summary | PASS (`onLeave`=1 on 12/21); in payroll: **ISSUE** bug 7 |
| Payroll generate (UI), generate twice (no duplicates), approve, pay (UI) | PASS (7 skipped, unique index holds) |
| Payroll computation from attendance/leave/commission | **ISSUE** bug 7 |
| Payroll lock after approval | **ISSUE** bug 4; after PAID PASS (400) |
| Payroll CSV export | PASS (BOM, values match DB); xlsx **ISSUE** bug 9 |
| Payslip / print | NOT IMPLEMENTED (detail page only) |
| Taiwan 勞保/健保/勞退, OT 1.34/1.67 | absent (flat 1.33; 6.2% deduction only in seed data) |
| Performance create/submit/approve/reject via UI | PASS functionally; **ISSUE** bug 17 |
| Employee views own review | NOT IMPLEMENTED (coach gets 403; PRD gives COACH no access) |
| Allow/deny matrix | section 3 |
| Backend per page | section 5 |

## 2. Payroll hand recomputation
Rules in code (`backend/src/routes/hr-payroll.ts:18-24,425-440`): hourly = round(base/240, 2); OT pay = hours x hourly x 1.33; net = base + OT + commission + bonus - deductions. Generate (`:316-333`) stores only base, hourly rate, net = base. No inputs from attendance, leave or classes.
All employees are FULL_TIME monthly; no hourly/per-class employee exists, so none could be tested.

| Employee / line | By hand | UI | DB | Verdict |
|---|---|---|---|---|
| EMP001 (generated via UI) base | 90,000 (employees.basic_salary) | 90,000 | 90000.00 | match |
| EMP001 hourly | 90000/240 = 375.00 | - | 375.00 | match |
| EMP001 OT 10 h | 10 x 375 x 1.33 = 4,987.50 | 4,988 | 4987.50 | match (UI rounds) |
| EMP001 net (bonus 5,000, ded 4,000) | 90000+4987.5+5000-4000 = 95,987.50 | 95,988 | 95987.50 | match |
| EMP001 OT by statute (2 h x1.34 + 8 h x1.67) | 1005+5010 = 6,015 | - | - | app under-pays by 1,027.50 |
| EMP004 (coach, seed) base | 45,000 | 45,000 | 45000.00 | match |
| EMP004 OT 6 h | 6 x 187.5 x 1.33 = 1,496.25 | 1,508 (list) | 1508.00 | seed used 1.34; app formula gives 1,496.25; statute 1,755 |
| EMP004 commission 12,600 | PRD: 課時獎金 + 銷售佣金 by 職級 rate; no rate table exists | 12,600 | 12600.00 | cannot recompute |
| EMP004 deductions 2,790 | PRD: 請假扣款. Approved leave in Dec = 2 days 特休 (paid) -> 0; lateness not deducted | 2,790 | 2790.00 | = exactly 6.2% of base; seed constant, not derived |
| EMP004 net | 45000+1508+12600-2790 = 56,318 | 56,318 | 56318.00 | arithmetic matches, inputs unsupported |
| EMP002 (manager, salaried) | 62000 + 0 + 5000 - 3844 = 63,156 | 63,156 | 63156.00 | arithmetic matches; commission/deduction not derivable (3,844 = 6.2%) |
| EMP005 after notes-only PATCH | OT 4 x 175 x 1.33 = 931; net 50,127 | - | 931.00 / 50127.00 | silently changed from 938 / 50,134 (bug 8) |
| EMP004 lateness for Dec (true, vs 14:00 shift, grace 15) | 12/10 15:30 -> 75; 12/11 16:00 -> 105; 12/04 makeup 14:25 -> 10 | report 遲到 0 | late_minutes 0 | wrong (bug 10) |

Dashboard check: list total NT$300,412 = sum of 6 nets (29,480+43,920+50,134+56,318+57,404+63,156). Performance dashboard average 77.005 = DB average of the 4 APPROVED rows.

## 3. Allow / deny matrix (API; UI follows the same except where noted)
Columns: A=admin(HQ_ADMIN), M-own=manager acting on own branch/self row, M-other=manager on another branch, Coach=coach.chen. PRD: STORE_MGR may not see others' salary, only HQ_ADMIN pays out.
| Action | A | M-own | M-other | Coach | PRD / verdict |
|---|---|---|---|---|---|
| Payroll list, detail, CSV export | allow | allow | **allow** (Taichung mgr saw Taipei + HQ salaries, UI too) | deny 403 (UI 無權限) | PRD: HQ/HR only -> **violation** (bug 2) |
| Payroll generate / edit / approve / pay / promotions create | allow | deny 403 | deny 403 | deny 403 | OK (pay HQ only) |
| `GET /api/employees` returns basicSalary | allow | allow | allow | **allow** | PRD ✗ -> **violation** (bug 1) |
| `PATCH /api/employees/:id` basicSalary | allow | deny on self (403) | **allow** (40000->40001 done) | deny 403 | **violation** (bug 3) |
| Performance list/read | allow | allow | **allow** all branches | deny 403 | partly (branch scope missing) |
| Performance create (incl. self, other branch) | allow | allow | **allow** | deny | self-review allowed (bug 17) |
| Performance edit after submit/approve | allow | **allow** | **allow** | deny | **violation** (bug 17) |
| Performance approve/reject | allow | deny 403 | deny 403 | deny | OK |
| Leave submit (self only) | allow* (*ANNUAL 409: admin has no balance rows) | allow | - | allow | spoofing another employee 403 OK |
| Leave approve/reject others | allow | **deny 404** | deny 404 | deny 403 | PRD STORE_MGR ✅ -> **violation** (bug 12) |
| Leave approve own | deny 403 | deny | - | deny | OK |
| Leave list / balances | all | own rows only | own rows only | own only | OK, scoped |
| Attendance list | allow | allow all branches | allow | **allow all** | see questions |
| Attendance create for another employee, any date | allow | allow | **allow** (Taichung mgr punched a Taipei coach) | **allow** (punched EMP005, backdated to Jan) | **violation** (bug 11) |
| Attendance edit closed record / delete | allow | allow | allow | deny 409/403 | OK |
| Shift create/patch/delete, employee_shift assign | allow | allow | **allow other branch** | deny 403 | branch scope missing (bug 23) |
| Makeup request own / approve | allow / allow | allow / deny 404 | - | allow / deny | same as leave |

## 4. Bugs (repro from login)
1. S1 salary leak to every staff account. Login coach.chen@gym.com / coach123, call `GET /api/employees` -> each employee has `basicSalary` ("30000.00"). SEEN ONCE (coach), CODE-READ for managers (`backend/src/routes/employees.ts:113-190`, no field filtering).
2. S1 branch manager reads all branches' payroll. Login manager.taichung@gym.com / manager123 -> admin-web /hr/payroll lists Taipei staff + HQ salaries (6 rows, NT$300,412); `GET /api/payroll/salary-records?period=2026-12` and `/export` 200. REPRODUCED (UI+API, both managers). Confirms the baseline finding. Cause: `hr-payroll.ts:157` read role includes manager, scope is tenant-wide (`getTenantBranchIds`).
3. S1 manager edits another branch's salary. manager.taipei `PATCH /api/employees/819a2efe-4a5f-4725-adae-cf2b4881bd8d {"basicSalary":40001}` -> 200, DB changed (reverted). REPRODUCED (matrix twice + real change). Only self is locked (`employees.ts:30,268`).
4. S1 approved payroll can be changed. Admin approves EMP001 Dec record in UI, then `PATCH /api/payroll/salary-records/:id {"bonus":999}` -> 200, net 95987.5->91986.5, status stays APPROVED, approver unchanged. REPRODUCED (999 and then 5000). Only PAID is locked (`hr-payroll.ts:443`); UI hides the button but the API does not enforce.
5. S1 no money validation: `PATCH ... {"overtime_hours":-10,"bonus":-1000000,"deductions":0}` -> 200, net_salary = -914,987.50. Also `deductions:200000` accepted. REPRODUCED.
6. S2 generate accepts invalid periods: admin `POST /api/payroll/generate {"period":"2026-13"}` (also `2026-00`, `2099-12`) -> generated 7 each. Regex only (`hr-payroll.ts:293`). UI limits to the last 3 months, API does not. REPRODUCED.
7. S2 payroll does not integrate attendance/leave/commission: Login admin -> /hr/payroll/generate -> 產生薪資 -> record has base only; work_days 0, leave_days null, OT 0, commission 0, deductions 0, even though EMP001 has approved/rejected leave and attendance. Re-running generate skips existing rows, there is no recalculate (7 skipped). Seeded Dec rows claim work_days=2 while attendance has 6 days. PRD FR-HR-007 formula (課時獎金 + 銷售佣金 - 請假扣款), 出勤彙整 and 職級抽成 are not implemented. REPRODUCED. (PRD itself suggests phase 1 may export to Excel instead; see section 6.)
8. S3 any edit recomputes OT with the app formula: seed EMP005 Dec row, `PATCH {"notes":"x"}` changed overtime_pay 938->931 and net 50134->50127 (seed used 1.34, code 1.33). Flat 1.33 also under-pays versus Labor Standards Act (1.34 first 2 h, 1.67 after). SEEN ONCE.
9. S2 Excel export broken: admin /hr/payroll/export -> choose Excel (.xlsx) -> 匯出報表 -> no download; `GET /api/payroll/export?period=2026-12&format=xlsx` 500 `ExcelJS.Workbook is not a constructor` (`backend/src/services/export.ts:41-43`, dynamic import default interop under tsx). REPRODUCED (API twice, UI once). CSV works.
10. S2 late/early not computed for employees with two open-ended shift assignments. coach.chen (EMP004: 晚班 from 2026-01-01 and 週末班 from 2026-11-01): UI check in Thu 12/10 15:30 (shift 14:00), out 17:00 -> list shows 正常, API late 0, early 0. Second repro: Fri 12/11 16:00 -> PRESENT, late 0. EMP005 (single shift) at 14:40 correctly late 25. Cause: `attendance-timing.ts` orders by latest effective_date, then drops it when `applicable_days` excludes the weekday; no fallback to the other assignment. Same for seeded EMP007. Also the UI schedule form auto-ends the previous assignment, so weekday + weekend shifts cannot coexist at all. REPRODUCED. Monthly report then shows 遲到 0 for EMP004.
11. S2 attendance trust: (a) `POST /api/attendances` lets any staff punch for any employee in any branch with a client-supplied time: coach.chen punched EMP005 on 2026-12-20 and EMP007 on 2026-01-05 (late 345 min), manager.taichung punched Taipei EMP004; all 201 (`attendances.ts:134-190`, createSchema takes `check_in`). (b) IP/GPS: every punch made through the UI has `location_ip`/`location_gps` NULL although columns exist and seed rows have IPs; insert never sets them. PRD FR-HR-002 requires both. REPRODUCED (a x3, b x4 rows). Confirms baseline.
12. S2 managers cannot approve leave or makeup: `employees.supervisor_id` is never seeded and cannot be set (not in create/update schemas, no UI field), `canReview` = admin or supervisor (`hr-requests.ts:41-44`). manager.taipei `PATCH /api/leave_requests/:id {"action":"APPROVE"}` -> 404, `?reviewable=true` -> empty (both managers). Only admin can ever approve; admin's own request can be approved by nobody (403 for self, 404 for others). PRD: STORE_MGR/HR 審核休假. REPRODUCED.
13. S3 cancel after approval impossible: coach `PATCH ... {"action":"CANCEL"}` on APPROVED -> 409 申請已處理, balance stays used. See question Q1.
14. S3 balance guard has holes: employee without a balance row (admin EMP001) can file SICK for free (201); ANNUAL gets 409 找不到請假餘額. A range crossing into next year fails with 409 for ANNUAL (no 2027 row) and is silently unchecked for PERSONAL/SICK. Seen via API; guard against negative balance itself works (half-day on 0 remaining -> 409 休假餘額不足). REPRODUCED.
15. S3 leave days are calendar days: coach range 2026-12-28..2027-01-08 sent `days_requested:12` (two weekends included); no holiday/weekend handling. SEEN ONCE.
16. S4 messages: overlap 409 and over-balance 409 both show "建立休假申請失敗，請稍後再試" in the dialog instead of the server text; past-date request returns raw ZodError JSON as the error string. REPRODUCED.
17. S2 performance integrity: manager.taipei `PATCH /api/performance/reviews/:id {"score":60}` on a SUBMITTED review (85->60) and manager.taichung `PATCH ... {"score":10,"comments":"..."}` on the APPROVED review of a Taipei coach -> both 200, status stays APPROVED (`hr-performance.ts:368-405`, no status or branch check). UI hides the edit button after submit. Also: reject overwrites the reviewer's comment with "退回原因: ..." (original lost); duplicate employee+period accepted; period `garbage` / type `WHATEVER` accepted; managers can review themselves and other branches. REPRODUCED (edit x2). KPI template values are never auto-filled from attendance/sales/renewal (PRD FR-HR-006).
18. S3 timezone: coach.chen with browser timezone UTC at 2026-12-10T17:00Z (Taipei 12/11 01:00) sees punches at 07:30/09:00 instead of 15:30/17:00 and yesterday's record as "today completed"; same for America/Los_Angeles; Asia/Taipei browser correct. `getTodayDate()` and `new Date()` are browser-local (`useAttendance.ts:96,195-221`). REPRODUCED (2 zones). The 9:00/18:00 constants still exist in `calculateLateMinutes/EarlyLeave` but only feed an optimistic row that is replaced after reload, so the baseline "hardcoded 9:00" is now cosmetic.
19. S3 cross-midnight: EMP005 on a 22:00-06:00 shift arriving 12/15 00:30 -> PRESENT, late 0 (should be 135 after grace); checkout 12/15 05:00 for that row -> early_leave 1485 min. Timing anchors the shift to the punch's calendar day. SEEN ONCE.
20. S3 overtime never computed: `overtime_hours` is a constant 0 in `attendances.ts:78`, `overtime_start_after` is stored but unused, report shows 加班 0.0; seeded 22:18 punch-out on a 22:00 shift is 0 OT. No overtime request or 補休 type (PRD FR-HR-004). REPRODUCED (code + report).
21. S3 missing-punch/absence flags: monthly report 缺勤 and 休假 are always 0; open records (EMP005 12/02, 12/03) are flagged nowhere; LATE masks EARLY_LEAVE in `attendance_status`. PRD FR-HR-005. REPRODUCED in report.
22. S4 UI: punch clock renders "15:3000" (seconds glued); coach staff account sees every HR/admin menu entry (薪資管理, 績效考核, 使用者管理, 角色權限), pages then show 無權限 or load.
23. S3 shift scope: manager.taipei created a shift in the Taichung branch and edited a Taichung shift; both managers assigned the other branch's employee to a shift of their own branch (201). REPRODUCED.
24. S3 makeup: no deadline (2020-01-01 accepted), duplicate pending requests for the same day allowed (second approval overwrites the row). SEEN ONCE.

## 5. Which backend serves HR pages
- All 17 HR pages (and /checkin) for admin, both managers and coach loaded without any failed `/api` call; every request went to `localhost:8056` (Hono) plus Google Fonts. admin-web has zero references to `hr-service`; nothing proxies to it.
- `hr-service/` (Express, own DB, port default 3001 which collides with admin-web) is a stand-alone leave/attendance microservice built on `backend/packages/hr-business-logic`. Only hr-service imports that package; the Hono routes re-implement the same rules in SQL (`attendance-timing.ts`, `hr-requests.ts`). Its docs still describe a Directus backend. It is built/tested in CI and mentioned in the runbook; nothing at runtime uses it. No page fails because it is down.
- `hr-core` / `hr-composables`: package files are deleted (only empty `src` dirs remain), no import anywhere, all HR pages above rendered: nothing broke. HR composables now live in `admin-web/app/composables/hr/`.

## 6. Spec silent / needs product decision
Q1 Should an approved leave be cancellable (and restore the balance), and by whom?
Q2 Who is the leave approver: supervisor field (no way to set it), branch manager, or HR? The system has only 5 roles (super_admin, admin, manager, coach, staff); PRD has HR, VICE_MANAGER, RECEPTION, MARKETING.
Q3 Is manager read access to all branches' payroll intended? PRD says no (HQ + HR only).
Q4 Payroll scope for phase 1: PRD allows "export to Excel / bonuses only". Decide whether 勞保/健保/勞退, statutory OT (1.34/1.67), sick-leave half pay, late deduction and commission rates are in scope; today none is, and the seed's 6.2% deduction has no code behind it.
Q5 Leave unit: calendar vs working days, half/hour granularity, holiday calendar, carry-over to next year, balance for admin and new hires.
Q6 Should staff punch only for themselves (and from an allowed IP/GPS)? Should coaches see colleagues' attendance and other branches' attendance?
Q7 Performance: can a manager edit after submit, review self, review another branch; may an employee see own review?
Q8 Is one employee allowed two concurrent shift assignments (weekday + weekend)?
Q9 After payroll approval: should edits require reversing approval (audit trail)? There is no audit log for payroll changes.

## 7. Not tested
- Employees with hourly / per-class pay (none in data); 勞健保 and commission derivation from class/sales reports (no rules exist to test).
- Google Calendar sync, 工作分配, RBAC 權限矩陣 UI, employee contracts/training (FR-HR-001/003/008 beyond shifts).
- coach-app and member-app attendance; real GPS/IP capture (not implemented); concurrent generate/approve races; xlsx content (export broken).
- Payslip print/PDF (does not exist). Payroll for a month with real approved unpaid leave (nothing consumes leave).
- Playwright had no real IP/GPS context; punch times were injected with the Playwright clock (browser-sent timestamps), which is exactly how the product sends them.

Processes: I started only short-lived Playwright/Chromium runs (all exited); no servers or containers started.
