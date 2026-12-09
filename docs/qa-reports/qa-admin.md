# QA report — admin-web (staff back office)

Tested 2026-12-09, about 01:40–02:30 UTC (09:40–10:30 Asia/Taipei), against the live QA stack in STACK.md: admin-web :3001 (nuxt dev), API :8056, DB `gym_nexus_qa`.
Method: headless Chromium (Playwright 1.65), driven through the UI, desktop viewport 1440×900 with spot checks at 820 px and 1000 px. The browser timezone was Asia/Taipei.
Scripts, screenshots and logs: `/private/tmp/claude-501/s/467711425742/scratchpad/qa-admin/` (`NN-*.mjs`, `shots/`, `shots/sweep/`, `out/sweep-admin.json`, `run.log`). Below, `$S` means `/private/tmp/claude-501/s/467711425742/scratchpad/qa-admin/shots`.

Stack: it was up the whole time. I did not restart or reset anything, and I logged in once per role (admin, platform, both managers, coach.chen) and reused the storageState.

Data I created, all prefixed `QA-ADMIN-`:
- Members M000032 甲, M000033 乙, M000034 (台中), M000035 (XSS name), M000036 (duplicate phone).
- Plans QAT55337 and QAC55337.
- Contracts C2026000001–C2026000004.
- Payments, a class, a lead, a coupon, a campaign and an employee.
- One check-in for seed member MEM108 鄭雅文 (cross-branch test).
- One clock-in and clock-out for seed employee EMP007 吳佳琪.
- One booking for my member 乙 on seed session 流動瑜珈 12/9 19:00. I cancelled it afterwards.

**One write outside the UI (disclosed).** R2 is not configured in the QA stack, so `POST /api/contracts/:id/signature` returns 503 ("[Files] R2 not configured" in backend.log). This makes front-desk activation impossible. On my own two QA contracts only (C2026000001 and C2026000004), I set `contracts.digital_signature = gen_random_uuid()` with SQL so the rest of the lifecycle could be tested.

## (a) Coverage

| Area / flow | Result | Notes |
|---|---|---|
| Login: empty, wrong password, unknown email, correct | PASS | Inline "電子郵件或密碼錯誤" plus a toast |
| Logged-out direct URL (`/`, `/members`, `/contracts`, `/admin/users`, `/hr/payroll`) | PASS | All redirect to /login |
| Session survives reload; `/login` while logged in goes to `/` | PASS | Cookie `gym_session` is httpOnly with SameSite=Lax |
| Logout | PASS | Server session invalidated (old cookie gets 401 on /api/auth/me); Back stays on /login |
| Role: branch manager isolation | **ISSUE** | Bug 1: sees and edits other branches' members, contracts, payroll |
| Role: coach account (role `staff`) | **ISSUE** | Bugs 2 and 3: full nav, can see salaries, can extend contracts and record payments |
| Role: platform admin (super_admin) | PASS | Only role that sees 租戶管理; the tenants list loads |
| Role: admin opening /admin/tenants | PASS | Friendly "需要平台管理員權限" page |
| Plan create (TIME and COUNT, pause and transfer on) | PASS | Validation works, with a wording nit (Bug 19) |
| Member create (validation, valid save, 300-char name, XSS name) | PASS / ISSUE | Duplicate phone accepted (Bug 10) |
| Contract wizard: validation (member, plan, branch, amount 0 / −100 / 99,999,999, signature required) | PASS | |
| Contract wizard: signature saved | **ISSUE** (environment) | Bug 4: signature upload 503 without R2, so the contract cannot be activated |
| Record payment (partial, then the rest) | PASS | Remaining amount display is correct |
| Overpayment | **ISSUE** | Bug 5 |
| Payment to a CANCELLED contract | **ISSUE** | Bug 6 |
| Activate (needs signature) | PASS | Button disabled with a tooltip until signed; DRAFT → ACTIVE; member ACTIVE |
| Pause (end before start blocked) | PASS | end_date +15 for a planned 15-day pause |
| Resume early | PASS | Paused 12/04, resumed 12/09: end = pre-pause end + 5 days (2027-01-09 → 2027-01-14). Matches decision #4. Log text is clear |
| Extend (−3 blocked; +7 ok) | PASS | |
| Renew | PASS | New DRAFT at current plan price, starts the day after the old end date (decision #3); a double-click created only one |
| Transfer | PASS | Original → TRANSFERRED; recipient ACTIVE, same end date, amount 0, fee 300 recorded as a COMPLETED INCOME payment, logs on both sides (decision #2). Searching for yourself returns nothing. Negative fee blocked |
| Cancel / terminate | PASS | Refund above the paid amount is blocked; CANCELLED |
| COUNT_BASED contract lifecycle | PASS | 10 classes, valid 1 year |
| Front-desk check-in: search by name, by code, by unformatted phone | PASS | |
| Check-in: phone search with the other format | **ISSUE** | Bug 11 |
| Check-in: COUNT_BASED deducts 1 | PASS | 10 → 9, shows "已扣 1 堂 剩餘 9 堂" |
| Check-in twice | PASS | Refused with "今日已入場"; no second deduction |
| Check-in refused for expired, paused, transferred-only or no-contract members | PASS | Refused; the message is generic (Bug 17) |
| Cross-branch check-in | PASS | "跨店入場 會員歸屬店：台中店" warning, then allowed |
| Staff clock-in / clock-out on /checkin | PASS / ISSUE | Works; IP and GPS not stored (Bug 13) |
| Camera QR / barcode scan | **ISSUE** | Bug 7 |
| Check-in at 820 px tablet width | PASS | Layout good (`$S/checkin-820-*.png`) |
| Class create (validation, schedule end-before-start blocked), edit | PASS | |
| Weekly schedule produces sessions | **ISSUE** | Bug 8 |
| Book a member, duplicate booking, member with no contract | PASS | Duplicate gives "您已預約此課程"; no contract offers the manager "例外預約" path |
| Cancel booking from /classes/bookings | PASS | Booking CANCELLED and session count decremented |
| Capacity limit and waitlist | NOT TESTED | No small-capacity session exists and none can be created (Bug 8). Filling a 20-seat seed session would disturb the other QA agents |
| All 77 menu pages plus details and new forms (sweep as admin) | PASS except below | No 5xx and no page errors. Only error-level console output: hydration mismatches on `/hr/job-titles/new` and on 404 pages |
| `/marketing`, `/admin` (collapsed sidebar at ≤1024 px) | **ISSUE** | Bug 9 |
| 404 page | ISSUE | Bug 18 |
| Lists: search, filter, pagination, CSV export (members, contracts, payments, leads) | PASS | Files download (`members_2026-12-09.csv`, etc.) |
| Leads new | ISSUE | Bug 12 |
| Campaign new (negative budget, end before start blocked, valid) | PASS | |
| Coupon new | PASS | Valid one saved. The >100 % percentage check is NOT TESTED (my field locator missed) |
| Employee new (empty validation, valid save) | PASS | |
| Job-title / performance / promotion / branch / user new: empty submit | PASS | Each shows validation |
| /admin/settings save | **ISSUE** | Bug 14 |
| /admin/roles | ISSUE | Bug 15 |
| /admin/users seen by a manager | ISSUE | Bug 16 |
| Google integration page, "Looker Studio 設定指南" link | PASS | No 404; stays on the page. Not connected (no OAuth client) |
| Stored XSS (member name, contract notes, check-in search) | PASS | Rendered as text in list, detail, dashboard and check-in; no alert fired |
| Double-click submit (member create, renew, payment) | PASS | No duplicates |
| Back / forward, refresh in the middle of a form | PASS | Refresh loses the form silently (expected) |
| Dates and times in Asia/Taipei | PASS | Check-in list shows 上午09:58 for 01:58Z; contract dates are consistent |
| Dashboard widgets | ISSUE | Bug 20 |

## (b) Bugs

### S1 — security / money

**1. A branch manager can read and edit other branches' members, contracts and payroll. S1. REPRODUCED**
- Steps:
  1. Log in as manager.taipei@gym.com / manager123.
  2. Open `/members/7e04a859-1a13-4b31-9f47-d9ee94daa476` (鄭雅文, 台中店). It loads in full.
  3. Open `/contracts/c1296ea6-1a65-4cf4-bb2d-c0c5e4c7cb53` (CON000117, 台中). The buttons 延期合約 / 續約 / 終止合約 are offered.
  4. Open `/hr/payroll/35c95226-dd22-4a92-82ba-aa778114fa1c`. The 台中 store manager's salary shows: 底薪 NT$58,000, 實發 NT$57,404.
  5. Write test: as manager.taichung I created `QA-ADMIN-台中會員` in 台中店. As manager.taipei I opened `/members/<id>/edit`, changed the name and saved. The DB name became `QA-ADMIN-台中會員-被台北店長改名`, with no error.
- Also: the members list and the branch filters on /members, /contracts, /payments, /reports and /dashboard/war-room offer all 5 branches. With the manager's session, `/api/members?limit=100` returns 33 members across 4 branches.
- Expected: PRD FR-ORG-003 and AC-001 — STORE_MANAGER sees only `branch_id = own branch`. PRD §2.2 — STORE_MGR ❌ 查看他人薪資.
- Evidence:
  - `$S/role-mgrTPE-txg-member.png`, `$S/role-mgrTPE-txg-contract.png`, `$S/role-mgrTPE-txg-payroll.png`, `$S/cross-tpe-edits-txg-member.png`
  - `run.log` lines `[role:mgrTPE]` and `[cross]`

**2. The coach account (role `staff`) can see other employees' salaries and all financial data. S1. REPRODUCED**
- Steps:
  1. Log in as coach.chen@gym.com / coach123.
  2. Open `/hr/employees/a8369df1-ba70-4fbb-b9af-26d5d19b263c`. It shows 張志豪 基本薪資 NT$58,000, 年薪約 NT$696,000.
  3. /payments lists every payment for every branch (淨收款 NT$295,193). /members lists all members.
- /hr/payroll is correctly blocked for this account ("無權限").
- Expected: PRD §2.2 — COACH ❌ 查看他人薪資, ❌ 接觸財務資料, sees only own members (FR-ORG-003).
- Evidence: `$S/role-coach-txg-emp.png`, `$S/role-coach-payments.png`

**3. The coach account can change contracts and record money. S1. REPRODUCED for extend; payment form verified to render**
- Steps:
  1. Log in as coach.chen.
  2. Open `/contracts/ca2fa056-9a84-4393-8682-dc2977ec6977` (my QA contract).
  3. Click 延期合約, enter 1 day, confirm. end_date changed 2027-12-21 → 2027-12-22, with no 403.
  4. The same page offers 續約 / 終止合約 (with refund). `/payments/new` renders and submits for this role. The backend has no `requireRole` on contracts or payments except transfer.
- The sidebar for this role shows the whole menu (薪資管理, 系統管理, 使用者管理, …).
- Expected: PRD §2.2 — COACH ❌ 建立/編輯合約, ❌ 修改價格, ❌ 財務.
- Evidence: `$S/cross-coach-extend.png`, `run.log` `[cross] coach extend`

**5. Overpayment is accepted: paid amount can exceed the contract total. S1. REPRODUCED (twice, two contracts)**
- Steps:
  1. Log in as admin. Go to 收款管理 → 新增收款.
  2. Select member QA-ADMIN-甲55337 and contract C2026000001 (NT$1,800). The form shows 尚欠 NT$1,200.
  3. Enter 18000, choose 現金, submit. Result: "付款紀錄建立成功".
- Result: contract paid_amount = 19,800 against a total of 1,800, payment_status PAID.
- Second run: C2026000004 (total 5,500) received 55,000 and ended at paid_amount 60,500.
- The overpayments flow into the dashboard 本月營收 / 今日 figures and the war room.
- Expected: amount ≤ remaining balance, or at least a warning. PRD FR-FIN-003/004: AR is derived from total − paid.
- Evidence: `$S/pay-T-18000.png`, `$S/pay-C-55000.png`, DB `payments` rows `18000.00:COMPLETED:CASH`, `55000.00:COMPLETED:CASH`

**6. Income can be recorded against a CANCELLED contract. S1. REPRODUCED**
- Steps:
  1. 新增收款 → member QA-ADMIN-乙55337. The contract dropdown lists `C2026000003 … (NT$0)`, which is CANCELLED.
  2. Pick it, enter 123, submit. Result: success.
  3. Repeated with 77. Also a success.
- Result: the contract is CANCELLED with total 0, paid 500, status PAID.
- Expected: no new INCOME on CANCELLED or TRANSFERRED contracts (or at least a confirmation step). The dropdown should not offer them.
- Evidence: `$S/repro-pay-cancelled.png`

### S2 — feature broken

**4. Front-desk contracts can never be activated in this stack: the signature upload fails, and the wizard still lands on a DRAFT that cannot be activated. S2 (environment-dependent). REPRODUCED**
- Steps:
  1. Go to 新增合約. Fill the 3 steps and draw a signature.
  2. Submit. The contract is created, but `POST /api/contracts/:id/signature` → 503 "簽名上傳失敗：檔案儲存服務未設定".
  3. The detail page shows "尚未簽名：會員簽名後才能啟用合約" and 啟用合約 is disabled.
- This is environment (no R2), but nothing has a fallback: any deployment where R2 is down blocks every front-desk sale (decision #5 / #5a).
- Evidence: backend.log line 1446–1449, `$S/contract-T-4-detail-draft.png`

**7. Camera QR and barcode scanning on /checkin cannot work. S2. REPRODUCED**
- Steps: open /checkin and click "QR Code" or "條碼掃描" (Chromium with a fake camera and camera permission granted).
- Result: the red box "Permission denied" (English). Console: "Permissions policy violation: camera is not allowed in this document." The response header is `permissions-policy: camera=(), microphone=(), geolocation=(self)`.
- Expected: decision #6 (signed member QR scanned at the desk) needs the camera.
- Evidence: `$S/camera-QR Code.png`, `curl -I localhost:3001/checkin`

**8. Class schedules never produce sessions, so new classes cannot be booked. S2. REPRODUCED (confirms progress audit A1)**
- Steps:
  1. 課程管理 → 新增課程 `QA-ADMIN-小班課` (capacity 2).
  2. On the detail page, 新增排程 Wednesday 19:00–20:00. Save and reload.
- Result: `class_schedules` = 1, `class_sessions` = 0. The UI says "未來 14 天沒有場次" and "依排程自動產生場次…尚未提供".
- Evidence: `$S/cls-3-after-schedule.png`

**9. At ≤1024 px (tablet / collapsed sidebar), 行銷管理 and 系統管理 open a 404. S2. REPRODUCED**
- Steps: set the viewport to 1000 or 820 wide and click the megaphone icon or the gear icon in the icon sidebar.
- Result: `/marketing` and `/admin` → "404 找不到頁面". Leads, campaigns, coupons, users and settings cannot be reached from the nav on a tablet. 人資管理 works (`/hr` exists).
- Evidence: `$S/nav1000-*.png`, `run.log` `[nav1000]`

**14. /admin/settings "儲存" is fake. S2. REPRODUCED**
- Steps:
  1. Change the first text field (Gym Nexus → QA-ADMIN-設定測試) and click 儲存. The toast says "設定已儲存".
  2. Reload. The value is back to "Gym Nexus".
- No API request is made on save (checked twice).
- Evidence: `run.log` `[misc] settings` and `[repro] settings save: … API requests during save: NONE`

### S3 — wrong behaviour with a workaround

**10. A duplicate member phone is accepted. S3 (could be S2 for member-app phone login). SEEN ONCE**
- Steps: 新增會員 `QA-ADMIN-重複電話` with phone 0912345000, which already belongs to M000035.
- Result: saved; two members share a phone.
- The member app logs in by "email or phone" (STACK.md), so this login is now ambiguous.
- Evidence: DB `select count(*) from members where phone='0912345000'` = 2

**11. Phone search on /checkin depends on the exact format. S3. REPRODUCED (two members, two widths)**
- Results:
  - Seed phones are stored dashed (`0988-108-108`). Searching `0988108108` finds 0 results.
  - Counter-created members are stored undashed (`0901553372`). Searching `0901-553-372` finds 0 results.
  - The member form accepts either format, so staff cannot know which one to type.
- Evidence: `run.log` `[ci:1440]` and `[ci:820]`

**12. A lead with phone "12" is accepted. S3. REPRODUCED**
- Steps: 潛在客戶 → 新增, name QA-ADMIN-潛客, phone `12`, branch 台北總店, submit.
- Result: saved twice (2 rows with phone `12`). There is no phone-format validation, unlike the member form.

**13. Staff clock-in at the front desk stores no IP or GPS. S3. SEEN ONCE**
- Steps: /checkin → 員工打卡 → 吳佳琪 → 上班打卡.
- Result: the attendance row has `location_ip` and `location_gps` NULL.
- Expected: PRD FR-HR-002 防弊機制 "記錄打卡時間、IP、GPS 座標".

**15. /admin/roles shows static, wrong user counts. S3. SEEN ONCE**
- The page shows 經理 5 位使用者, 教練 12, 員工 8. The DB has 2 managers, 3 staff, 0 coach role.
- The page itself says "目前僅供檢視，尚無法在此調整權限". This matches audit A4: job-title permissions have no effect.

**16. /admin/users seen by a manager shows an empty state and an error together. S3/S4. REPRODUCED (manager and coach)**
- The page shows "尚無使用者 開始新增第一個系統使用者 [新增使用者]" next to "載入使用者列表失敗", after `GET /api/users` → 403. It should be a no-permission state, and the menu entry should be hidden.
- Evidence: `$S/role-mgrTPE-admin-users.png`

### S4 — cosmetic

**17. Every refusal reads "無有效合約" at the check-in desk. S4. REPRODUCED**
- MEM106 (expired), MEM107 (paused contract) and transferred-only members all show "無有效合約 此會員目前沒有生效中的合約". A paused contract could say "合約暫停中，請至櫃檯恢復" so staff know what to fix.

**18. The 404 page is unstyled and mixes in English. S4. REPRODUCED**
- It renders full-width browser-default buttons and the text "Page not found: /does-not-exist  URL: …".
- Evidence: `$S/misc-direct_does-not-exist.png`

**19. Plan form error says "姓名至少需要 2 個字" for the plan name. S4. REPRODUCED**
- The message refers to a person's name ("姓名"), not a plan name.
- Evidence: `$S/plan-empty-*.png`

**20. Dashboard widgets. S4. SEEN ONCE**
- 最新合約 shows raw `CANCELLED` / `TRANSFERRED` instead of 已終止 / 已轉讓.
- 最新會員: long names overlap the 有效 badge (1000 px).
- Evidence: `$S/misc-1000-home.png`

**21. Page error while logging out from /members. S4. SEEN ONCE**
- `pageerror: Cannot read properties of undefined (reading 'toLocaleString')` from the /members render during logout. No visible effect.

## (c) What works well

- The contract lifecycle rules are right:
  - Pause and early resume (decision #4) compute exactly, and the log text explains it ("提前恢復：實際暫停 5 天（原預計 15 天），到期日 2027-01-24 → 2027-01-14").
  - Extend, renew (current price, start the day after the old end, double-click safe), transfer (decision #2 in full) and terminate (refund capped at the paid amount) all behave correctly.
- Activation is correctly gated on the signature (decision #5a), with a clear tooltip.
- Front-desk check-in UX:
  - Large colour-coded result panel, deducts exactly 1 for COUNT_BASED, blocks a second check-in the same day, cross-branch warning, today's log in Taipei time.
  - Works well at 820 px.
- Form validation is consistent and in Traditional Chinese across the contract wizard, payment, campaign, promotion and performance forms.
- No stored XSS anywhere I tried.
- CSV exports download. Search and pagination work.
- Logout invalidates the session on the server. Login errors are clear.

## (d) Not tested, and why

- **Capacity limit and waitlist promotion**: no session can be created through the product (Bug 8), and seed sessions have 12–24 seats shared with the member-app QA agent.
- **Real e-signature PNG and contract PDF**: R2 is not configured in this stack.
- **Narrower flows** (skipped for time, or to avoid changing seed data that HR flows depend on):
  - Payroll generate, approve and pay
  - Leave and makeup approval
  - Performance review submit
  - Branch create
  - Tenant create
  - Delete actions
  - Revenue target setting
- **Coupon >100 % validation**: my locator did not hit the field.
- **Google OAuth integration**: no client ID configured.
- **Job-title permission toggles having an effect**: not exercised directly. Bugs 2 and 3 show that role checks are coarse anyway.
- **Vice-manager and reception roles**: no such accounts exist (frontdesk@gym.com has no login).

## Questions (unclear whether intended)

1. A transfer fee is recorded on the recipient's 0-amount contract (total 0, paid 300), so cancelling it later offers up to NT$300 as a "refund". Is the transfer fee meant to be refundable?
2. The original owner's renewal DRAFT (C2026000002) stays with 甲 after the original contract is transferred to 乙. Should a transfer void pending renewals?
3. A pause can start in the past (12/04), and a pause dated in the future sets status PAUSED immediately. `max_pause_days` exists in the DB but is not editable in the plan form or enforced. Intended?
4. A new member is ACTIVE with no contract. The dashboard "有效會員" counts them.
5. Past sessions (12/3–12/5) still show 已確認 with a cancel button on /classes/bookings. Is there no auto-close or no-show job?
6. After login, a deep link (`/members`) is not restored; the user lands on `/`.
