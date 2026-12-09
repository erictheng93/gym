# R5 UI acceptance audit (admin-web :3201, member-app :3202, API :8256, DB gym_nexus_qa)

Scripts, screenshots (`shots/`), logs: `/private/tmp/claude-501/s/467711425742/scratchpad/r5-ui/` (JSON of menu / sub-entry runs in `out/`).
Labels: REPRODUCED = seen 2+ times; ONCE = seen once; CODE = code-read only. Headless Chromium, admin 1440x900, member 390x844, zh-TW. The 1024 / 820 px layouts were NOT run (see section 7).
The DB was freshly reseeded before this round. No system setting was changed: every settings write I made was rejected with 400, and `tenants.settings` has no `system` key (defaults).

Fixtures (all tagged QA-UI-): staff users `qa-ui-fd`, `fd2` (front desk), `qa-ui-vm`, `qa-ui-hr`, `qa-ui-mk`, `qa-ui-mg`, `mg2` (managers, job title MGR), `qa-ui-lock`, `qa-ui-new` (all `QaUiPass123`; deactivated or reset where noted). Employees QA-UI-薪資甲/乙/丙, QA-UI-新進櫃檯. Members M000001 (no phone), M000002-7 (m1 / m2 / m3 / full-refund / partial-refund / TXG), contracts C2026000001-6, 5 `QA-UI-room` class sessions inserted by SQL (my own rows, as in r4).

## 1. Verdict table
| # | Item | Verdict | Evidence |
|---|---|---|---|
| 1 | Role-aware menus | **FIXED** (with 2 gaps) | Entries opened per role, no 403 / 權限不足 / blank in any menu entry: admin 27, manager 27, vice manager 15, front desk 15, hr 11, marketing 10 (section 3). Direct URLs a role must not open show a readable full page `403 存取被拒 權限不足 無權限開啟此頁面 / 返回首頁 / 返回上一頁` (front desk `/hr/employees`, `/hr/employees/new`, `/admin/users`, `/admin/settings`; marketing `/hr/payroll`; hr `/members`; all REPRODUCED). Coach at admin login: banner `請使用教練端登入`, but a second toast `登入失敗，請確認帳號密碼` still appears (N3). Gaps: N1 (non-menu admin pages show raw `API error: 403`), N2 (403 calls on `/members/new`). |
| 2 | Decision 43 as manager | **NOT FIXED** (only user accounts work) | Section 4. Classes / schedules, plans, job titles, settings all refused. Users: works. |
| 3 | Decision 42 payroll as manager | **FIXED** in function, **PARTIAL** in display | Generate (3 own employees only) -> edit -> approve single -> batch approve incl. own slip -> pay own and other slip: all 200 through the UI. Approver / payer / time are stored (DB, API) but NOT shown on the slip page. Other branch invisible. G1 FIXED, G3 FIXED (section 5). |
| 4 | Decision 46 front desk | **NOT FIXED** | UI still shows export, 刪除 (lead and member), 退款 toggle, 暫停/停權 status; the API still allows front desk: members export 200, member SUSPENDED / BANNED 200, lead delete 200. Refund payment of a wrong body was 400 only because of my body, see below. Walk (member no phone -> contract -> both signatures -> activate -> payment -> PDF) **FIXED / no regression**. |
| 5 | Decision 44 full refund | **NOT FIXED** | Manager refund of 1,500 on a paid 1,500 contract through the UI: contract stays ACTIVE, contract payment status PAID, future bookings stay CONFIRMED, booking still accepted afterwards (201), no notification. Partial refund keeps ACTIVE (as designed). The separate contract-cancel route sets CANCELLED but does not cancel bookings (CODE: `routes/contracts.ts:825-880`). |
| 6 | Entry | **FIXED** (G4 FIXED, old link FIXED) | Section 6. |
| 7 | Login lock in UI | **PARTIAL / REGRESSED message** | Lock works and G2 is FIXED (admin reset -> immediate login). But the message never says the account is locked or for how long: attempts 1-6 and the correct password while locked all give the same `帳號或密碼錯誤。若已多次嘗試，請稍後再登入。` (r4 showed `帳號已鎖定 5 分鐘`). Member account: lock works (same text, correct password refused); NOT TESTED: staff reset of a member password: no such admin function exists (member reset is e-mail link only, no SMTP here). |
| 8 | Settings page | **NOT FIXED** | Page shows 14 controls = the old 12 planned settings (Email / push / SMS count as three controls); `最早可預約時間` and `未到場扣堂` are absent. Error toast still `設定格式或範圍錯誤（notificationSettings.contractExpiryDays.0）` (REPRODUCED UI and API). Save: admin only; manager sees the page, 儲存 disabled with no explanation. |
| 9 | Decisions 48 / 49 / 50 | **NOT IMPLEMENTED** | Section 8. |
| 10 | Remaining r4 bugs | see 10a-10j | |
| 10a | Password rules consistent | **FIXED** | API staff create `aaaaaaaa` 400 `密碼需包含大寫字母`; `Aaaaaaa1` 201; `aaaaaaa1` / `AAAAAAA1` 400; staff reset `aaaaaaaa` 400; admin form hint `8–72 個字元，須含大小寫字母與數字`, weak password sends no request. Coach change-password uses the same `newPasswordSchema` (CODE `routes/coach-auth.ts:65`). Member set-password requires confirm field and the same rule (200 with valid). |
| 10b | Emergency phone formats | **FIXED** | Member app: `0912 345 678`, `0912-345-678`, `+886912345678` all `資料已更新`, stored `0912345678`; `02-2345-6789` stored `0223456789`; `abc` -> `請輸入有效的緊急聯絡電話（例如 02-2345-6789）`. Admin edit form with the same four inputs stores the identical normalised values. |
| 10c | Duplicate-phone banner (bug 5) | **NOT FIXED** | /members/new with an existing phone: toast `此電話已由其他會員使用`, but the persistent banner still `建立會員失敗，請檢查輸入資料`. REPRODUCED (r4 + now). |
| 10d | Whitespace-only name (bug 8) | **NOT FIXED** | Member app profile: name `   ` + 儲存: no request, no message, edit mode closes silently. REPRODUCED. |
| 10e | Notification reminder text (bug 11) | **NOT FIXED** | `會籍到期前 7 天、3 天、1 天提醒` still shown (default is 30/14/7). |
| 10f | Payment member select (bug 12) | **NOT FIXED** | 38 members in DB, `#pay-member` still has 21 options (20 + placeholder), no hint that it is truncated; the search box narrows it. Same on /contracts/new. |
| 10g | 加入候補 without usable contract (bug 13) | **NOT FIXED** | m3 (no contract) opens a full class: `額滿 · 可候補`, dialog `已額滿，您可以加入候補`; 加入候補 -> POST 400 `沒有有效合約，無法預約課程`. |
| 10h | 7/30/90 measurement tabs | **FIXED** | Records at 1/3/10/25/60/80 days: 7 天 = 2 records, 30 天 = 4, 90 天 = 6; chart range and delta differ (+1.0 / +3.0 / +5.0 kg). |
| 10i | Payroll export leave cell | **FIXED** (empty case seen; text CODE) | CSV column `各假別天數` is `無` for every row (no leave data in fixtures). Non-empty values render as `事假 1 天` (CODE `routes/hr-payroll.ts:652,676`). |
| 10j | Hydration mismatches | **NOT FIXED** | Still on `/`, `/hr/employees/new`, `/hr/attendance`, plus `/leads/new`, `/reports`, `/admin/tenants`, `/admin/tenants/new` (`Hydration completed but contains mismatches`). |
| 10k | PDF error path | **NOT FIXED** (CODE ONLY) | `services/pdf.ts:225` and `:488` return `error.message`, `routes/pdf.ts:32,58` send it to the client: the puppeteer text with the executable path is still exposed. Not reproduced (no Chrome-less backend started). |
| 11 | Regression sweep | **FIXED** with S4 items | Admin: 72 routes (every nav entry + detail / create per module) loaded, no crash. Console: only the hydration mismatches above and a 404 for `/admin/users/<platform user id>` (the first `users` row, correct for an admin). Member-app: 29 routes as seed member1 all render; only the expected 401 on `/auth/reset-password` without token and 404 page. |

## 2. Decisions 42-50 in the UI
| # | Decision | In the UI? | Evidence |
|---|---|---|---|
| 42 | Manager approves and pays own-branch payroll incl. own slip | **Implemented** (display gap) | QA-UI-店長甲 own slip: batch approve 200 `已核准 2 筆薪資紀錄` (with QA-UI-薪資乙), pay own slip `已標記為已發放`; DB `approved_by`, `approved_by_user_id`, `approved_at`, `paid_by`, `paid_by_user_id`, `paid_at` set. Slip page shows only the 4-step timeline without names or times (screenshot `shots/pay-paid-4331.png`). TXG slip: GET as manager 404, list with TXG filter 403 `無法存取此分店`. Own-slip adjust is refused by code (`routes/hr-payroll.ts:497`), not tried. |
| 43 | Manager administers classes, plans, users, settings, job titles | **Partly** (users only) | Section 4. |
| 44 | Full refund -> CANCELLED / REFUNDED / bookings cancelled | **Not yet** | Item 5. |
| 45 | Admin promotes / resets / demotes another admin; last admin protected | **Not tested** | Out of my items. |
| 46 | Front desk loses export / delete lead / refund / suspend-ban | **Not yet** | Item 4: still visible and still allowed by the API. |
| 47 | Payroll phase 1 | **Implemented** as far as tested | Amounts typed by manager (overtime hours / pay, commission, bonus, deductions editable; base from employee), CSV export readable. Direct attendance correction -> recalculated overtime NOT tested. |
| 48 | "Includes group classes" on the plan form | **Not yet** | `/plans/new` has no such field (fields: 名稱, 代碼, 類型, 狀態, 售價, 期限, 允許轉讓, 允許暫停, 說明); `grep` finds no such field in backend or frontend source. |
| 49 | Automatic NO_SHOW at roll-call deadline, setting `未到場扣堂` | **Not yet** | No setting on the page; no cron touches `NO_SHOW` (`cron/` has analytics, billing, contract-expiry, reminders, rfm only; CODE). |
| 50 | Overlap refused, cross-branch follows setting, earliest-booking window | **Not yet** | m1 booked 12/10 10:00 then the overlapping 12/10 10:30: both 201 (member API; the desk API answered `您已預約此課程` only because the member booked first). Booking a session 20 days ahead: 201 (no 14-day limit). No setting on the page. |

## 3. Role x menu table (admin-web sidebar, leaf links incl. dashboard where shown)
Source: `out/menu-admin.json`, `out/menu-mg_vm_fd_hr_mk.json`; sub-entries (25 create / detail / analytics routes per role): `out/sub-mg_fd_vm_hr_mk.json`.

| Role (user) | Entries in menu | Opened OK | 403 / 權限不足 / blank in menu | Missing although the role may use them | Sub-routes (25 tried) |
|---|---|---|---|---|---|
| admin (HQ) | 27 | 27 | none | - | not run (sweep covers 72 routes) |
| manager (qa-ui-mg) | 27 | 27 | none | - | 25 open, 0 blocked, 0 failed API calls |
| vice manager (qa-ui-vm) | 15 (no 儀表板, 員工, 職位, 薪資, 員工異動, 行銷活動, 優惠券, 使用者…) | 15 | none | none found (direct URLs of every hidden entry give the readable 403 page; `/` lands on `/members`) | 17 open, 8 readable 403 pages; `/members/new` fires 403 `GET /api/tenant`, `/api/tenant/quota` |
| front desk (qa-ui-fd, FRONT) | 15 (no 員工管理, 職位管理, 薪資, 績效, 員工異動, 行銷活動, 營運報表, 系統管理 group) | 15 | none | none found (優惠券 is in the menu and opens) | 13 open, 12 readable 403 pages |
| hr (qa-ui-hr) | 11 (`/` lands on `/hr/payroll`) | 11 | none | none found | 12 open, 13 readable 403 pages |
| marketing (qa-ui-mk) | 10 | 10 | none | none found | 9 open, 16 readable 403 pages; `/members/new` 403 on tenant calls; `/marketing/coupons/new` 403 `GET /api/membership-plans` |
| coach at admin login | - | - | - | - | refused: banner `請使用教練端登入`, no session (plus an extra generic toast, N3) |

Pages that are not in any menu and have no guard (N1): `/dashboard/war-room`, `/admin/member-analytics`, `/marketing/reports/roi` open for front desk, vice manager, hr and marketing and fire 403 API calls; war-room shows `載入報表資料失敗 / 載入儀表板資料失敗`, member-analytics shows raw `API error: 403 重試`.
Manager sees 使用者管理, 角色權限, 品牌設定, 系統設定, 系統分析 and all of them open (no 403 on open); 角色權限 / 品牌 / 分析 were opened only, not used.

## 4. Decision 43 as manager (qa-ui-mg, job title MGR, branch TPE)
| Area | Result |
|---|---|
| Classes: create | `/classes/new` form works to the end, `POST /api/classes` 403 `權限不足`, toast `權限不足`. Cause: seed job title MGR has `classes: {read}` only (`staff-permissions.ts` reads the job-title policy). |
| Class edit / schedule | `編輯課程` and `新增排程` buttons are shown; `POST /api/classes/schedules` 403 `權限不足` (API); `PATCH /api/classes/:id` 403. |
| Membership plans create / edit | `新增方案` form works; `POST /api/membership-plans` 403 (UI toast `權限不足`, 3 identical toasts in DOM); `PATCH` 403. The route allows `admin, manager` (`routes/membership-plans.ts:138,172`) but MGR has `plans: {read}`. |
| User accounts | List shows 11 accounts = TPE-linked employees, non-admin, no platform account, no other branch, no admin@gym.com (admin sees 14). Create (QA-UI-新進櫃檯, role 行政／櫃檯) 201 `使用者已建立`; reset password 200 `密碼已重設` (old password 401, new 200); deactivate via switch + 儲存 `使用者已更新` (login then 401). Admin account: `GET/PATCH /api/users/<admin id>` 404 `使用者不存在`. The create form still offers role `總部管理員`; choosing it ends in 403 `只能管理本店員工帳號` but the UI toast is only `建立使用者失敗` (N5). |
| System settings: open | Page opens, all 14 controls with values. |
| System settings: save | 儲存變更 disabled before and after editing, no explanation; `PATCH /api/tenant/settings` 403 (CODE `routes/tenant.ts:227` `super_admin, admin`). |
| Job titles | Page lists 8 titles read-only (no create / edit control rendered in my text capture; MGR has employees create/update); `POST /api/job-titles` 403 (CODE `routes/job-titles.ts:82,98,121` `requireRole('admin')`). |
| Missing | Everything above except user accounts. A manager can only do the 43 list for classes / plans after the MGR title is extended, and settings / job titles need route changes. |

## 5. Decision 42 / G1 / G3 as manager (own employees only)
- Generate: `/hr/payroll/generate` -> 自選員工 -> QA-UI-店長甲, 薪資甲, 薪資乙 only; exactly 3 PENDING rows created (no seed row touched).
- Edit (調整, 5 numeric fields: overtime hours, overtime pay, commission, bonus, deductions; base salary is not editable): valid values 200 `薪資明細已更新`; overtime hours 30000 gives generic 400 `欄位格式有誤，請檢查輸入資料` (ONCE; limit 9999.99 not shown).
- Approve single (甲): confirm dialog, `薪資已核准`. Batch (`批量核准 (2)`: own slip + 乙): `POST /api/payroll/batch-approve` 200 `approved_count 2`. Pay (甲 and own slip): `已標記為已發放`. Approver and payer = the manager's employee, times in DB; not shown in the UI.
- Other branch: branch filter lists only 台北總店; TXG slip 404.
- G1: manager created `QA-UI-新進櫃檯` through `/hr/employees/new` (branch 台北總店, 櫃檯人員): `員工建立成功`, row ACTIVE. FIXED. The job-title dropdown also offers 總經理 to a manager (Q1).
- G3: manager opens the peer manager (QA-UI-店長乙) and the admin's employee (王大明 EMP001, GM) in `/hr/employees/<id>/edit`, clicks 離職 + save: control NOT hidden; PATCH 403 toast `只能修改較低職級的員工`; status stays ACTIVE. FIXED (readable error, REPRODUCED twice). Note the manager can read the admin employee's salary on the detail page (`NT$90,000`) (Q2).

## 6. Entry (item 6)
- Member home (m1, 390x844): personal QR with text `每 30 秒自動更新，剩餘 28秒`, then `26秒` two seconds later, `重新整理` button (`shots/m-home.png`).
- Scan: Chromium fake camera fed with the QR image from that session: front desk `/checkin` -> QR Code -> `POST /api/check-ins` 201 `入場成功`; new row `QA-UI-會員甲 M000002 下午04:49` in 今日入場紀錄 (counter 0 -> 1); credits 10 before and after; member app 入場紀錄 shows `今天 ... QR Code`. There was no success banner visible 4.5 s after the scan, only the new row (ONCE; the toast may have been gone, S4).
- G4: front desk, vice manager and manager (TPE) check-in by `memberId` of a TXG member: 404 `會員不存在`, body has no phone / e-mail; UI search by code `M000007` and by name returns no row and fires no phone / e-mail in any response (leak=false on all `/api/members` and `/api/check-ins` responses). Refusal reads `會員不存在`, not "other branch" (S4 wording). FIXED.
- Old link `/entry#sometoken123`: logged in and logged out both land on `/entry` with `會員入場 請在櫃台出示會員入場碼，由櫃台人員掃描。` and a link `開啟會員入場碼` that goes to `/`. FIXED.

## 7. New bugs (numbered)
N1 S3 REPRODUCED admin-only pages without guard. Repro: log in as front desk / vice manager / hr / marketing, open `/admin/member-analytics`: page renders, 4 calls 403, text `API error: 403 重試` (raw English). `/dashboard/war-room` and `/marketing/reports/roi` likewise (war-room: `載入儀表板資料失敗`). Other admin pages show the proper 403 page.
N2 S4 REPRODUCED vice manager and marketing open `/members/new`: `GET /api/tenant` and `/api/tenant/quota` return 403 (console errors, no visible message). Marketing `/marketing/coupons/new`: `GET /api/membership-plans` 403.
N3 S4 REPRODUCED coach login at admin-web shows `請使用教練端登入` and also the generic toast `登入失敗，請確認帳號密碼`; no link to the coach app.
N4 S2 REPRODUCED decision 43 is blocked for the shipped manager role: seed job title MGR lacks `classes` / `plans` create+update (`backend/src/db/seed.ts:87`), and job titles / settings routes are admin-only. A manager cannot do what decision 43 says. UI shows all buttons and only fails at save.
N5 S4 manager creating a user with role `總部管理員` gets only `建立使用者失敗`; the API reason `只能管理本店員工帳號` is not shown; the role should not be offered to a manager.
N6 S2 REPRODUCED front desk can still export members, delete leads, suspend / ban members (API 200 each) and the UI still shows the controls (decision 46). Repro: log in as qa-ui-fd, `/leads/<id>` -> 刪除 (lead deleted 200), `/members/<id>/edit` status `停權`, `/members` 匯出全部篩選結果. Refund: `/payments/new` still has the 退款 toggle (I did not complete a front-desk refund; `POST /api/payments` with `paymentType: REFUND` as front desk was not tried with a valid body).
N7 S2 REPRODUCED decision 44 not applied: full refund leaves contract ACTIVE / payment PAID / bookings CONFIRMED; booking still possible (see item 5).
N8 S3 REPRODUCED login lock message does not state the lock or remaining time (staff and member); every state shows `帳號或密碼錯誤。若已多次嘗試，請稍後再登入。`.
N9 S3 no staff function to reset a member's password (item 7); member recovery depends on e-mail.
N10 S4 payroll slip page does not show approver / payer / times although stored.
N11 S4 ONCE payroll adjust with overtime hours above 9999.99 -> generic `欄位格式有誤，請檢查輸入資料`.
N12 S4 `/payments/<id>` has no page (404); the payments list has no detail link (not a regression, noted from probing).
Carried over unchanged from r4: dup-phone banner (10c), whitespace name (10d), reminder text (10e), 20-member select (10f), 候補 offer (10g), hydration (10j), settings error key path and 12 settings (8), PDF path (10k).

## 8. Not tested and why
- 1024 / 820 px layouts and WebKit: time; only 1440 admin / 390 member.
- Staff reset of a member password and member unlock after reset: no admin function; recovery needs an e-mail token (no SMTP) and the signing secret.
- Own backend `:8520-8529` and `gym_nexus_r5_ui`: not needed (login lock tested with my own users on the shared stack; no setting changes needed).
- Front-desk refund with a valid body, front desk approving own payroll slip, non-manager roles approving payroll: not run.
- Automatic NO_SHOW (needs a roll-call deadline to pass; CODE: no job), decision 45, decision 47 attendance-correction flow, coach-app, push, PDF with Chrome missing (CODE only).
- Members export file contents beyond the first rows; partial-refund notification text (none exists).

## 9. Questions
Q1 Should a manager be able to give an employee the 總經理 job title in `/hr/employees/new` / edit? The dropdown offers it.
Q2 Should a manager see an admin's salary (`NT$90,000` on the employee detail page)? The commit message mentions salary masking.
Q3 Is the generic lock message intentional (anti-enumeration)? If yes, decide how a locked user learns the remaining time (item 7 asked for it).

## 10. Side effects and cleanup
- MISTAKE: while probing decision 46 as front desk I deleted a SEED lead (羅志偉, 0922-100-002, TPE, assigned to manager.taipei employee 李美玲, status 已聯繫, id `2d6c913e-ac18-4cf5-99c4-9ccee8f79804`). The delete was a hard delete and its 3 timeline rows (lead_activities) are gone. I re-inserted the lead row with the same id and values (source AD, created 2026-12-01, updated 2026-12-02); the activity timeline is NOT restored.
- Settings: never changed (all my PATCH calls were 400); `tenants.settings` unchanged.
- Other write side effects on shared data: seed member / contract / payroll rows untouched; QA-UI rows created as listed (members M000001-7, contracts C2026000001-6, payments, 4 bookings + extra bookings, salary slips for 3 QA-UI employees (2 PAID, 1 APPROVED), users above incl. `qa-ui-new` (deactivated) and `qa-ui-lock` (password reset to `QaUiReset789`), m2 member now has a password `QaUiMem123`, members m1 / m2 have emergency phone values, leads QA-UI-名單A/B created and deleted).
- Seed accounts: only successful logins (admin; coach.chen once, refused at admin-web, no lock).
- Own processes: no backend or frontend started; all Playwright browsers closed (`ps` shows none from this task). No own database created, nothing to drop.
