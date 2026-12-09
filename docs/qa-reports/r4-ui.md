# R4 UI acceptance audit (admin-web :3201, member-app :3202, API :8256, DB gym_nexus_qa)

Scripts, screenshots (`shots/`), PDFs and logs: `/private/tmp/claude-501/s/467711425742/scratchpad/r4-ui/` (`out/` holds PDFs, `settings-log.txt`, sweep and menu logs).
Labels: REPRODUCED = seen 2+ times; ONCE = seen once; CODE = code-read only.

Fixtures I created (all tagged QA-UI-): staff users qa-ui-fd / fd2 (front desk), qa-ui-vm (vice manager), qa-ui-hr, qa-ui-mk, qa-ui-lock, qa-ui-sess (all `QaUiPass123`; qa-ui-weakpw deactivated), members QA-UI-無電話會員, QA-UI-有電話會員, QA-UI-會員App甲/乙/丙 (qa-ui-m1/m2/m3@example.test), QA-UI-中部會員甲/乙, QA-UI-PDF-*, QA-UI-電話A/E, QA-UI-緊急一/二, about 12 contracts, payments, check-ins, bookings.
Two kinds of direct SQL writes, both on my own rows because no API exists: (a) INSERT of `class_sessions` (room `QA-UI-room`, class 流動瑜珈); (b) one UPDATE `contracts.contract_pdf = NULL` on my contract C2026000012 to build a "legacy signed-by-member-only" contract. All other SQL was read-only.
One real-data side effect: manager 李美玲 (seed) now has an approved leave request on 12/29 (reason `QA-UI-R4 manager own leave`); my own employee QA-UI-櫃檯 has a 2026-12 salary record with overtime hours 100.

## 1. Verdict table
| # | Item | Verdict | Evidence (short) |
|---|---|---|---|
| 1 | R1 front-desk walk | **FIXED** | Browser as qa-ui-fd (FRONT job title): create member without phone (decision 35) 201 `會員建立成功`; with phone 0966123401; /contracts/new member, plan (5 plans) and branch dropdowns populated; wizard needs both signatures (only member signed -> `請健身房代表簽名`); 完成簽約 -> contract C2026000012 DRAFT with signature + archived PDF; 啟用合約 modal -> ACTIVE `合約已啟用`; /payments/new contract C2026000012, amount auto 1,500 -> `付款紀錄建立成功`; `下載簽署版 PDF` downloads a 282 KB PDF. Menu: see section 4. Remaining smells: bugs N4, N13, N9. |
| 2 | R2 manager / vice manager / front desk | **FIXED** | /classes, /classes/<id>, /classes/bookings open with no 403 for TPE manager, qa-ui-vm, qa-ui-fd. Each booked QA-UI-有電話會員 through 預約 panel (`預約成功！`), cancelled it (`取消預約成功`, dialog says `取消不扣堂`), rebooked. Attendance: manager and vice manager clicked 簽到 -> `簽到成功`, DB ATTENDED. Front desk: no 簽到 button in the row, API `POST /api/bookings/:id/attend` -> 403 `權限不足`. |
| 3a | B3 signing without object storage | **FIXED** (contradiction settled) | On the shared stack (no R2/MinIO) the desk signature POST returned 200; `files` rows `db:<tenant>/contract-signatures/...` (png) and `db:.../signed-contracts/...` (pdf) with `local_content` set. The report saying "still 503 without storage" is wrong for this snapshot. 503 appears only if Chrome is missing (3d) or the file is outside the PG-fallback limits (png > 512 KB, pdf > 10 MB: `backend/src/services/files.ts:50-52`). |
| 3b | MinIO path | **FIXED** | Own backend :8420 + MinIO (:8428): create, sign 200, activate 200, files `storage_key` without `db:` prefix, staff PDF 200 (281 KB), invoice PDF 200. Backend and container removed afterwards. |
| 3c | activation blocked until both signatures; toggle | **FIXED** | Unsigned DRAFT: API 400 `請先完成會員與健身房代表雙方簽名再啟用合約`, UI 啟用合約 disabled. With setting `合約啟用前必須完成簽名` off (via UI): button enabled, API 200, contract ACTIVE with no signature/pdf. Restored on. |
| 3d | PDF content + signatures | **FIXED** | Extracted text (macOS PDFKit) has contract no., member name/code/phone, plan, period, branch, address, NT$ 1,500, terms; page 2 rendered to PNG shows member and representative signatures plus both dates (`out/fd-signed.png`, `out/fd-signed-p2.png`). Layout: signature block spills onto an otherwise empty page 2 (N9). Invoice PDF: INV number, member, NT$ 1,500, method, date (`out/inv.pdf`). |
| 3e | staff download / member download / isolation | **FIXED** | Staff `/api/pdf/contracts/:id/pdf` and member `/api/member/contracts/:id/pdf` return byte-identical files (cmp 0, 285,458 B). Member app contracts page `下載簽署版 PDF` -> `合約-C2026000016.pdf`. m1 fetching m2's contract -> 404, no token -> 401. Invoice PDF has no entry in admin-web UI (API only). |
| 3f | legacy path | **FIXED** (fixture built by 1 SQL UPDATE) | ACTIVE contract with member signature and no PDF: front desk sees `合約簽署`, modal says `已保存原會員簽名。` and asks only the representative; after saving the PDF contains the ORIGINAL member signature and the new representative signature. |
| 3g | Chrome requirement | **FIXED**, deployment rule below | Code: `backend/src/services/pdf.ts:60-66` `puppeteer.launch({channel:'chrome', executablePath: PUPPETEER_EXECUTABLE_PATH})`; Docker sets `/usr/bin/chromium-browser` (`Dockerfile:46`). With an invalid path (own backend :8421): sign -> 503 `無法產生簽署版 PDF，請確認原始簽名及 PDF 服務後重試`, nothing stored, contract stays DRAFT; PDF endpoints -> 500 with RAW text `Browser was not found at the configured executablePath (/nonexistent/chrome)` (N6). Requirement: every API host needs Chrome/Chromium (or `PUPPETEER_EXECUTABLE_PATH`) or no contract can be signed or printed. |
| 4 | B4/D1 entry | **FIXED** | See section 3. |
| 5 | B5 settings page | **FIXED** with gaps | See section 2. Page fields = exactly the 12 planned; removed ones gone. Each of the 12 persists after reload. Behaviour proven for all except those marked CODE. |
| 6 | B17 / decision 21 | **FIXED** | m1 (count contract 10 credits) booked a capacity-1 class; m2 waitlisted. At 14 min 39 s before class m1 cancelled in member app: dialog `確定要取消以下課程的預約嗎？取消不扣堂。`, DELETE 200 `取消成功`, `count_deducted=false`, remaining_counts still 10, m2 promoted to CONFIRMED. Desk cancel of m2's booking 15 min before class (fd) -> 200. FAQ `profile/support.vue:47` says `取消不扣堂`; no late-charge text found in apps. |
| 7a | Role-aware menu | **PARTIAL** | Only `staff` is filtered (and only employees/payroll/performance/admin group). Manager, vice manager, hr, marketing still see entries that 403. N4. |
| 7b | Coach at admin-web | **FIXED** | UI and API: 403 `請使用教練端登入` (`COACH_APP_REQUIRED`), no session. Page also shows a second generic toast `登入失敗，請確認帳號密碼` and no link to the coach app (N8). |
| 7c | Manager payroll (decision 40) | **FIXED** | /hr/payroll lists 24 own-branch records, branch filter only own branch; generate for one own-branch employee via 自選員工 created the record (only that row updated); 調整 saved `薪資明細已更新`; CSV export 24 rows, no Taichung employee. Manager approve/pay NOT tested (open decision). |
| 7d | Own leave approval (decision 31) | **FIXED** | Manager applied leave, 待審核 tab shows own request with 核准 but no 駁回 button; approved -> APPROVED, `approver_id = employee_id`, log rows SUBMIT + APPROVE kept. |
| 7e | Employees own branch | **FIXED** | /api/employees: TPE manager 26 (all TPE), TXG manager 9 (all TXG), vice manager 26. |
| 8-4 | phone `886...` | **FIXED** | `886966123450`, `+886966123450`, `0966-123-450` all 409 `此電話已由其他會員使用` against stored `0966123450`; `886966123460` created and stored as `0966123460`. |
| 8-5 | duplicate-phone message | **NOT FIXED** | Specific text only in the transient toast; the persistent red banner under the form still says `建立會員失敗，請檢查輸入資料`. REPRODUCED (3 inputs). |
| 8-7 | double PUT on goal update | **FIXED** (not reproducible) | Fill value, click 更新進度 once: exactly one PUT 200, one toast `已更新進度`. The old 400+200 pair appears only if 更新進度 is clicked with an empty box (generic `欄位格式有誤，請檢查輸入資料`). |
| 8-8 | whitespace-only name, member profile | **NOT FIXED** | Edit name to `   ` + 儲存: no request, no message, edit mode closes silently (code: `pages/profile/index.vue:110-113` trims and drops empty). REPRODUCED. |
| 8-10 | toast shown 3x | **FIXED** | Real `.toast` DOM elements: 1 for login failure, 1 for settings error, 1 for settings success. (The r3 "3x" may have come from matching nested `[class*=toast]` nodes.) |
| 8-11 | notification page reminder text | **NOT FIXED** | `profile/notifications.vue:68` still `會籍到期前 7 天、3 天、1 天提醒`; default is 30/14/7 (decision 38). The 24 h / 2 h line is right. |
| 8-12 | payment member select 20 | **PARTIAL** | Still 20 options without typing (95 members); now a `搜尋會員` box exists, no hint that the list is truncated. Same on /contracts/new. |
| 8-13 | 0-credit still offered 加入候補 | **NOT FIXED** | Member without any contract (m3) on a full class: card `額滿 · 可候補`, dialog `已額滿，您可以加入候補`, button 加入候補 -> POST 400 `沒有有效合約，無法預約課程` (readable text, but no toast was visible in my 2 s window). Decision 39 not applied in the UI. A true 0-credit COUNT member was not built. |
| 8-14 | emergency phone formats | **NEW BUG N3** | Member app accepts only `09xxxxxxxx`; admin form accepts anything and stores it raw. |
| 8-15 | 7/30/90 measurement tabs | **NOT FIXED** | 6 measurements over 80 days: all three tabs show the same chart/history (range 9/20-12/8) and the same `+5.0 kg`; only the subtitle changes. N1. |
| 9 | Regression sweep | **FIXED** with S4 items | Section 5. |

## 2. Settings table (change in UI, reload, prove behaviour, restore)
All via admin-web 系統設定 as HQ admin. Before/after values are in `out/settings-log.txt` (29 lines). Final stored JSON equals the default set.

| Setting | On page | Persisted (UI reload + DB `tenants.settings.system`) | Behaviour changed? Evidence |
|---|---|---|---|
| 登入失敗鎖定次數 5->3 | yes (3-10) | yes | Yes. qa-ui-fd2: 3rd wrong password -> `帳號已鎖定 1 分鐘`, DB failed_attempts 3 + locked_until; correct password while locked -> `帳號暫時鎖定`. REPRODUCED with default too. |
| 鎖定時間 5->1 | yes (1-60) | yes | Yes. locked_until = +1 min, login worked after expiry. |
| default 5 tries / 5 minutes | - | - | Yes. qa-ui-lock: wrong x5 -> 5th shows `帳號已鎖定 5 分鐘`, locked_until +5:00; correct password after expiry -> logged in, counter reset. Member/coach lock = CODE only (`routes/member-auth.ts`, `coach-auth.ts` call `recordFailedLogin`); I could not lock seed members, and my members have no password except m1 (not locked). |
| 員工工作階段時效 480->30 | yes (30-1440) | yes | Partly. New session `expires_at` = now+30.0 min (was 479.9); an existing session was shortened to now+30 on its next request. Real expiry after 30 min NOT waited. |
| 密碼最小長度 8->12 | yes (8-32) | yes | Yes. Staff create user / reset / change-password 10 chars -> 400 `密碼至少需要 12 個字元`; admin form shows `至少 12 個字元` inline; member `password-policy` returns 12, set-password 10 -> 400 same text, 12 OK; member-app security page rule list shows `12-72 個字元` and disables submit at 10. Coach reset form = CODE only (`coach-auth.ts:420`). |
| 取消期限 0->3 | yes (0-72) | yes | Yes. Booking 2 h ahead: member app card text `本館須於課前 3 小時取消正式預約。`, no cancel button; member API and desk API both 400 `本館須於課前 3 小時取消正式預約`; booking tomorrow cancelled fine via UI. Restored 0: the same inside-window booking cancelled 200. Display shows the 3 h rule, not a clock time. |
| 點名開放時間 30->60 | yes (0-120) | yes | Yes. Coach API attendance 46 min before class: refused `點名開放時間為開課前 30 分鐘至課後 2 小時`; with 60 -> 200 ATTENDED. |
| 點名截止時間 2->0 | yes (0-48) | yes | Yes. Coach attendance 1 min after class end: refused `...至課後 0 小時`; restored 2 -> 200. (Desk attendance has no close limit by design, `services/booking.ts:404`.) |
| 允許跨分店入場 true->false | yes | yes | Yes. TXG member at TPE desk: allowed 201 by default; with off -> 403 `本館未開放跨分店入場` (`CROSS_BRANCH_ENTRY_DISABLED`). The desk screen was not driven for this message, API only. |
| 合約啟用前必須完成簽名 true->false | yes | yes | Yes, see 3c. |
| 到期提醒天數 30,14,7 -> 10,5 | yes (text, 1-90, max 3) | yes | Stored value changes; job consumes it (CODE: `cron/reminders.ts:42`). Cron not run (ENABLE_CRON=false). `abc` -> toast `設定格式或範圍錯誤（notificationSettings.contractExpiryDays.0）`; `1, 2, 3, 4` rejected; value stays. |
| 課前提醒小時 24,2 -> 6 | yes (1-72, max 2) | yes | Same as above (CODE for the job). |
| 啟用推播 true->false | yes | yes | Yes. `POST /api/member/push/test`: 200 -> 409 `此健身房已關閉推播通知`. |
| 啟用 Email true->false | yes | yes | Persisted only. Consumed only by the reminder job (CODE: `cron/reminders.ts:174`); not run. |
| 啟用簡訊 false->true | yes | yes | Persisted only. Same, CODE (`cron/reminders.ts:177`). |
| Out of range / wrong type | - | - | 20 API cases all 400 `設定格式或範圍錯誤（<key path>）` (99, 2, "abc", 2.5, 10, 40, -1, 500, "yes", 4 items, duplicates, 0, 91, [], 1, unknown key, removed field `generalSettings.timezone`, `system` as string). Stored value untouched. Message shows the internal key and no allowed range (N7). Number inputs also carry min/max. |
| Who can open / save | - | - | admin: open + save. Manager: page opens with all 14 rows, 儲存 button disabled with no explanation; `PATCH /api/tenant/settings` 403 (N5 vs decision 41). Front desk / vice manager / hr / marketing: `載入設定失敗，請重新整理`, PATCH 403. |

## 3. Entry (B4 / D1)
- Member app: personal QR is on the home tab (入場): QR, ring `每 30 秒自動更新` counting down (27 -> 28 s), `重新整理` button, status texts for offline / expired / error (`pages/index.vue:262-264`).
- `/entry` fresh tab, logged in, logged out, with `#oldtoken`: loads instantly, text `會員入場 請在櫃台出示會員入場碼，由櫃台人員掃描。` plus link `開啟會員入場碼` (logged out -> /login); the hash is removed from the URL. No hang, no console error.
- Admin /checkin as front desk with Chromium fake camera fed with a fresh member QR: `POST /api/check-ins` 201 `入場成功`; new row at top of 今日入場紀錄 (下午03:02); remaining credits 10 before and after; member app 入場紀錄 shows the row (`QR Code`). Replay of the same token: 409 `QR Code 已使用，請會員重新產生入場碼` shown on the page. Token 35 s old: 400 `QR Code 已過期，請會員重新產生入場碼` shown on the page.
- Manual path: search member -> panel `可以入場 / 合約有效 · 課程點名時扣堂` -> 確認入場 -> `入場成功!`, 10 credits stay.
- Leftovers: none for the removed desk-issued code in either app (grep of `入場碼`, `/entry`, DeskEntryQr, entry-code). The member phone shows nothing special after being scanned (only the history row).

## 4. Role x menu (admin-web sidebar, link count = visible leaf links incl. dashboard)
Admin = 30. "Hidden" is relative to admin; "dead on open" = entries whose page showed `權限不足` or fired 403 APIs.

| Role (user) | Visible | Hidden | Entries that 403 / show 權限不足 when opened |
|---|---|---|---|
| admin (HQ) | 30 | none | none (`/admin/tenants` by URL: 403, console error) |
| manager (TPE) | 30 | none | 使用者管理, 角色權限 |
| vice manager (qa-ui-vm) | 29 | 薪資管理 | 儀表板 (toast `載入儀表板資料失敗`), 員工管理, 職位管理, 員工異動, 行銷活動, 優惠券, 營運報表, 使用者管理, 角色權限, 品牌設定, 系統設定, 系統分析 |
| front desk (qa-ui-fd, FRONT) | 21 | 員工管理, 薪資管理, 績效考核, 系統管理 group (使用者管理, 角色權限, 品牌設定, 系統設定, 系統分析) | 員工異動, 行銷活動, 營運報表 (8 failed report calls, toasts) |
| hr (qa-ui-hr) | 30 | none | 儀表板, 會員, 合約, 收款, 方案, 入場, 課程, 潛在客戶, 行銷活動, 優惠券, 營運報表, 使用者, 角色, 品牌, 系統設定, 系統分析 |
| marketing (qa-ui-mk) | 28 | 薪資管理, 績效考核 | 儀表板, 合約, 收款, 方案, 入場, 課程, 員工管理, 職位管理, 員工異動, 潛在客戶 (employees call), 營運報表, 使用者, 角色, 品牌, 系統設定, 系統分析 |

Front desk direct URLs: /admin/users -> 403, empty shell with toast `載入使用者列表失敗`; /admin/settings -> `載入設定失敗`, no data; /admin/roles -> page with `人數載入失敗`; /hr/payroll -> `無權限`. /hr/employees and /hr/employees/new OPEN and list employees (API GET /api/employees 200 because the FRONT job title carries `employees:{read:true}`; no salary field). API: `GET /api/users` 403 `需要管理員權限`, `PATCH /api/tenant/settings` 403.
Coach in admin login: refused, see 7b.

## 5. Regression sweep
- Admin-web HQ admin 1440 px, 72 routes (every nav entry + detail/edit/new per module): all load, no crash, no blank lists. Console: hydration mismatch on `/`, `/hr/employees/new`, `/hr/attendance` (N12); `/admin/tenants` 403 (platform-only, reachable by URL). 820/1024 px not re-run (r3 covered).
- Member-app (seed member1, 390x844) 29 routes incl. details and auth pages: all render, no raw errors, no stuck loader; only expected 401 on `/auth/reset-password` without token and 404 page. `/entry` works.

## 6. New bugs (numbered)
N1 S3 REPRODUCED measurements tabs do not filter. Repro: member with measurements at 1, 3, 10, 25, 60, 80 days ago -> /fitness/measurements -> click 7 天, 30 天, 90 天: identical chart (9/20-12/8), identical history list, same `+5.0 kg`; only the subtitle changes.
N2 S3 CODE+REPRODUCED password rules differ by role although decision 37 says unify: `POST /api/users` with `aaaaaaaa` -> 201 (length only, `routes/users.ts:104-106`), while member set/change password requires upper + lower + digit (`routes/member-auth.ts:147-171`).
N3 S3 REPRODUCED emergency-phone formats. Member app (`schemas/profile.schema.ts:9`) accepts only `^09\d{8}$`: `0912-345-678`, `+886912345678`, `886912345678`, `02-2345-6789` all give `請輸入有效的緊急聯絡電話` (no format hint); backend regex `^0\d{8,9}$`; admin new-member form (placeholder `0912-345-678`) accepts and stores `0912-345-678` and `+886912345678` raw, unnormalised.
N4 S3 REPRODUCED sidebar is role-aware only for `staff` (`layouts/default.vue:213-229`). Manager sees 使用者管理 / 角色權限 (403); vice manager, hr, marketing see 12-16 entries that 403 (table in section 4). Not job-title aware either.
N5 S3 manager opens 系統設定 but cannot save (button disabled, no explanation; API 403, `routes/tenant.ts:227` admin/super_admin only) while decision 41 calls the manager the top authority. Question if intended.
N6 S4 REPRODUCED no Chrome: `GET /api/pdf/contracts/:id/pdf` and `/invoices/:id/pdf` return 500 JSON with raw English puppeteer message and a filesystem path. Repro: backend with `PUPPETEER_EXECUTABLE_PATH=/nonexistent/chrome`. Invoice PDF is not reachable from any admin-web button.
N7 S4 REPRODUCED settings errors show the internal key path (`設定格式或範圍錯誤（notificationSettings.contractExpiryDays.0）`) without the allowed range (toast and API).
N8 S4 REPRODUCED login messages: lockout shows banner `帳號已鎖定 5 分鐘` but the toast says `登入失敗，請確認帳號密碼`; while locked the message is `帳號暫時鎖定` with no remaining time; coach refusal toast is followed by the generic failure toast and does not say where the coach app is.
N9 S4 contract UI/PDF polish: (a) at 1440x900 the sticky bar (上一步 / 先存草稿 / 完成簽約) covers the lower part of the member signature pad, the second pad is off-screen; (b) signature block lands alone on PDF page 2; (c) `POST /signature` accepts a 1x1 transparent PNG (any valid PNG <= 512 KB), so a blank signature passes; (d) the re-sign modal for the representative still says `請會員於下方簽名區簽名`.
N10 S4 payroll CSV column `各假別天數` contains raw JSON (`{"personal":1}`, `{}`).
N11 S3 CODE+ONCE front desk (FRONT title) can open /hr/employees and /hr/employees/new by URL although the menu hides it; 職位管理 stays in the front-desk menu.
N12 S4 hydration mismatch console errors on `/`, `/hr/employees/new`, `/hr/attendance`.
N13 S4 admin member list shows `—` for phone but phone is stored as empty string `''`, not NULL (functionally fine for uniqueness).

## 7. Questions
Q1 A member created with neither phone nor email cannot log in to the member app (OTP needs one of them). Intended for decision 35?
Q2 Manager approve / pay payroll: backend still `HR_ADMIN_ROLES` / admin-only (`routes/hr-payroll.ts:538,590,624`); owner decision pending, not tested.
Q3 Cancel deadline: member app shows `課前 3 小時` as text. Is a clock time (e.g. `12/9 14:14 前`) expected?

## 8. Not tested and why
- Member and coach login lock, coach password forms, coach reset: no passworded fixtures that may be locked and seed accounts are forbidden; CODE only.
- Staff session real expiry after 30 min (stored expiry and shortening verified, not waited).
- Expiry / class reminder jobs and Email / SMS channel toggles: cron disabled, no SMTP/SMS; CODE + stored values only.
- Cross-branch desk screen message (API only); QR path of cross-branch (`restrictToBranch` for manager) not driven.
- Manager payroll approve / pay (open decision); manager generating for the whole branch (26 employees) to avoid shared-data churn.
- True 0-credit COUNT member for 8-13 (credits only drop by attendance); tested with a no-contract member.
- 820 / 1024 px layouts, WebKit, coach-app, physical camera.
- Invoice PDF through the UI (no button exists).

## 9. Cleanup
- Settings: every change was reverted immediately; final `tenants.settings.system` = lockout 5 / 5, session 480, password 8, cancel 0, open 30, close 2, cross-branch true, signature required true, expiry [30,14,7], class [24,2], email true, push true, sms false (checked at the end).
- Processes: own backends :8420 and :8421 killed (PIDs 27542, 27543, 27545, 27546 recorded); container `r4-ui-minio` stopped and removed (`docker ps -a` shows none); ports 8420/8421/8428/8429 free. Shared stack (8256/3201-3203) untouched.
- Left in DB (tagged, not locked): users qa-ui-*; qa-ui-lock and qa-ui-fd2 counters reset by successful logins. Seed accounts: only successful logins (manager.taipei/taichung, coach.chen once, member1 read-only).
