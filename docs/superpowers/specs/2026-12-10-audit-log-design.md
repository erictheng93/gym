# 操作稽核紀錄與一鍵還原：設計

> 6.3 節的還原範圍已由[補齊所有操作類型](2026-12-22-audit-revert-flows-design.md)擴充。

日期：2026-12-10　狀態：業主已核可（2026-12-10）

## 1. 目的

平臺上所有人的操作都留下可追查的紀錄，並且能從紀錄頁把一次操作還原。

- **對象**：會員、行政管理團隊、教練，以及系統自動行為（排程、金流回呼）。
- **內容**：登入相關事件，加上任何資料的新增、修改、刪除，含新舊值。
- **範圍**：帳號管理、金流、合約、會員資料、課程；實際上涵蓋所有業務資料表（見 4.1）。
- **同時滿足** `docs/product-decisions.md` 決策 52 的「留下紀錄、不可修改或刪除、店長與管理員可查看本場館紀錄」。

## 2. 目標、非目標、反目標

**目標**

1. 業務資料表的每一次列變更都有一筆紀錄：誰、何時、哪一列、舊值、新值、來自哪個請求。
2. 新增的資料表或寫入點不需要記得「加紀錄」也會被涵蓋。
3. 紀錄不可被應用程式修改或刪除。
4. admin-web 有紀錄頁：以「一次操作」為單位查詢、檢視差異、還原。
5. 還原本身也是一筆紀錄，並指向被還原的操作。

**非目標（這一版不做）**

- 瀏覽行為（誰看了哪一頁）。匯出例外，會記錄。
- 既有資料的歷史回填；紀錄從上線那一刻開始。
- 會員端、教練端 App 的紀錄畫面。
- 平臺管理員（super_admin）的跨租戶紀錄頁。
- 保存期限、分割表、封存。先永久保存。
- 決策 52 後半的通知（被重設密碼、被改 Email 的人收到通知）。這是另一件事，另案處理。
- 金流與合約中，沒有既有反向流程的操作的自動還原（見 6.3）。

**反目標（做成這樣就算失敗）**

- 紀錄中出現密碼雜湊、權杖、OTP。
- 還原金流時直接把金額或狀態寫回舊值，繞過退款與合約重算。
- 還原繞過權限規則（例如用還原把自己升成更高角色）。
- 漏記時默默沒有任何痕跡。

## 3. 做法選擇

| 做法 | 內容 | 取捨 |
|---|---|---|
| **A. 資料庫觸發器（採用）** | 觸發器把列的新舊值寫進 `audit_logs`；操作人由應用程式在交易開頭設定的交易變數帶入 | 約 295 處寫入不必逐一改；排程與未來程式碼自動涵蓋；舊值由資料庫提供。代價：第一次引入觸發器，兩條建表路徑都要安裝 |
| B. 應用程式逐點呼叫 | 每個寫入點手動呼叫輔助函式 | 描述可貼近業務，但漏掉不會報錯，還原會建立在有缺口的紀錄上 |
| 請求中介層 | 只記請求內容 | 拿不到舊值，無法還原 |
| 攔截 Drizzle `db` | 改寫查詢建構器 | 原生 SQL 會繞過，脆弱 |

業主於 2026-12-10 選定 A。

### 3.1 沒有操作人的寫入怎麼處理

原先說「觸發器發現沒有操作人就拒絕寫入」。查證後改掉，取捨如下：

| 選項 | 結果 |
|---|---|
| 一律拒絕 | `backend/tests/` 有 883 處直接用 `db` 寫入測試資料，全部要改；正式環境一旦漏接，付款、入場等寫入直接失敗；維運人員連進資料庫修資料也會被擋 |
| 用設定開關切換拒絕與否 | 測試資料與受測程式共用同一個連線池，資料庫分不出兩者，開關只能全開或全關 |
| **照樣記錄並標記 `direct_db`（採用）** | 資料變更一筆都不會漏（何時、哪一列、新舊值都在），只缺「誰」；不會因稽核而讓業務寫入失敗；測試資料不用改 |

採用第三項後，「誰」的完整性改由三層把關（見 5.3）：lint 在寫程式時擋、測試環境在執行時擋、正式環境用查詢監看。

## 4. 紀錄什麼

### 4.1 稽核的資料表

**稽核（51 張）**：users, tenants, branches, job_titles, employees, membership_plans, members, contracts, contract_logs, payments, attendances, leave_requests, leave_balances, makeup_requests, leave_approval_logs, makeup_approval_logs, classes, class_schedules, class_sessions, bookings, check_ins, leads, campaigns, coupons, coupon_usages, subscriptions, invoices, files, lead_activities, member_credentials, member_social_accounts, class_reviews, workout_logs, member_goals, body_measurements, issue_reports, issue_status_logs, member_weekly_targets, coach_member_assignments, coach_notes, lesson_plans, teaching_materials, class_records, branch_notification_config, salary_records, promotion_records, performance_reviews, kpi_templates, shift_schedules, employee_shifts, revenue_targets。

**不稽核（15 張，暫存、權杖或衍生資料）**：sessions, cron_job_slots, idempotency_requests, notifications, push_subscriptions, otp_tokens, otp_send_logs, usage_records, audit_logs, member_oauth_states, app_spent_refresh_tokens, member_revoked_sessions, line_message_logs, sms_logs, login_failures。

兩份清單寫在程式裡。測試必須驗證：`schema.ts` 的每張表都出現在其中一份，否則失敗。這樣新增資料表時會被迫做決定。

### 4.2 欄位處理

- **排除的敏感欄位**（不進新舊值）：名稱含 `password`、`hash`、`token`、`secret`、`private_key` 的欄位（含 `branch_notification_config.vapid_private_key`），至少包含 `users.password_hash`、`member_credentials.password_hash`、`member_credentials.password_reset_token_hash`。實作者須逐表列舉。這些欄位有變更時，紀錄仍會產生，並在 `metadata.redacted` 列出欄位名（所以「密碼被改了」查得到，內容查不到）。
- **身分證字號比照敏感欄位（業主決定，2026-12-10）**：`members.id_number` 不進新舊值，只在 `metadata.redacted` 留欄位名。原因：紀錄不可刪除，且店長在紀錄頁看得到新舊值。電話與 Email 照常記錄，溯源與還原會員資料需要它們。連帶效果：改到身分證字號的操作因為舊值不在紀錄中，不能一鍵還原。
- **忽略的雜訊欄位**（只有這些欄位變動時不產生紀錄）：`updated_at`、`users.last_login_at`、`users.failed_attempts`、`users.locked_until`，以及實作者判定為同類的欄位。`token_version` 不忽略也不屬敏感，照常記錄。
- **新舊值內容**：新增記完整新列；刪除記完整舊列；修改只記有變動的欄位（`old_values` 與 `new_values` 的鍵相同）。既有的 `diff` 欄位不使用。

### 4.3 `audit_logs` 的資料表調整

沿用既有欄位。變更如下：

- 新增 `actor_type`：`staff` / `member` / `coach` / `system` / `anonymous` / `direct_db`。
- 新增 `operation_id` (uuid)：同一請求或同一次排程執行的所有紀錄共用。
- 兩個新欄位都可為空，不設預設值。既有的舊紀錄保留原樣，在紀錄頁以「舊格式」顯示，不可還原。
- 升級既有資料庫：比照現行做法新增一支 `drizzle/migrations/0025_audit_log.sql`（加欄位、移除外鍵、加索引，皆可重複執行），在 `db:push` 之前執行，避免 push 在無人值守時遇到提示。
- 新增 `reverts_operation_id` (uuid, 可空)：這筆紀錄是哪一次操作的還原。
- **移除** `tenant_id`、`employee_id`、`branch_id` 的外鍵，改為一般 uuid 欄位。原因：`tenant_id` 的連動刪除會刪掉紀錄；`employee_id`、`branch_id` 的 `SET NULL` 是對 `audit_logs` 的 UPDATE，會被不可變觸發器擋下而讓刪除員工失敗。紀錄要比它描述的對象活得久。
- 新增索引：`(tenant_id, created_at desc)`、`(resource_type, resource_id)`、`(operation_id)`、`(reverts_operation_id)`。

欄位對應：

| 欄位 | 來源 |
|---|---|
| `action` | 觸發器：`create` / `update` / `delete`；登入類與 `export` 由應用程式寫 |
| `resource_type` | 資料表名稱 |
| `resource_id` | 該列的 `id`（51 張表主鍵皆為 uuid `id`） |
| `tenant_id`、`branch_id` | 見 4.5「租戶與分店的歸屬」 |
| `user_id` | 操作人的 id：staff 為 `users.id`，member 為 `members.id`，coach 為教練中介層提供的 id |
| `employee_id` | staff 的 `users.employee_id` |
| `ip_address`、`user_agent`、`request_method`、`request_path` | 操作情境 |
| `metadata` | 排程名稱、金流回呼來源、`redacted`、還原原因等 |

「是否已被還原」不存在被還原的紀錄上（紀錄不可改），而是查有沒有 `reverts_operation_id` 指向它的紀錄。

### 4.4 不可變

- `audit_logs` 上的觸發器擋掉 UPDATE、DELETE、TRUNCATE，直接丟出例外。
- `audit_logs` 自己不掛稽核觸發器。

### 4.5 租戶與分店的歸屬（2026-12-10 稽核 Task 1 後補，業主決定採「推得」做法）

背景：51 張稽核表中 30 張沒有 `branch_id`、23 張沒有 `tenant_id`。紀錄不可修改，寫入當下沒填就永遠補不了，所以由觸發器在寫入時推得。

**每筆紀錄依序決定：**

1. 取資料列自己的 `tenant_id`、`branch_id`（有該欄位且非空時）。`tenants` 表的租戶是自己的 `id`；`branches` 表的分店是自己的 `id`。
2. 仍缺任一項、且該表設定了「歸屬來源」時，沿設定的外鍵查到來源列，取它的 `tenant_id`、`branch_id` 補上缺的那一項。來源最多兩層。
3. 租戶仍為空、分店不為空：取 `branches.tenant_id`。
4. 租戶仍為空：取操作情境的租戶。
5. 任一步查不到（例如來源列已在同一語句中被連動刪除）就留空，不得丟例外。

**歸屬來源**（寫在 `AUDITED_TABLES` 每張表的設定裡，由安裝腳本傳給觸發器）：

| 資料表 | 來源 |
|---|---|
| leave_requests, leave_balances, promotion_records, performance_reviews, employee_shifts | `employee_id` → employees |
| leave_approval_logs | `leave_request_id` → leave_requests → `employee_id` → employees |
| makeup_approval_logs | `makeup_request_id` → makeup_requests |
| bookings, class_reviews | `session_id` → class_sessions（預約歸上課的分店） |
| class_records | `booking_id` → bookings → `session_id` → class_sessions |
| coupon_usages, member_credentials, member_social_accounts, workout_logs, member_goals, body_measurements, member_weekly_targets, coach_member_assignments, coach_notes | `member_id` → members |
| lead_activities | `lead_id` → leads |
| issue_status_logs | `issue_id` → issue_reports |
| lesson_plans | `coach_id` → employees |
| users | `employee_id` → employees（帳號歸所屬員工的分店；沒有員工資料的帳號分店為空，只有 `admin` 看得到。2026-12-11 稽核補記，程式於 #205 改） |
| contract_logs | `contract_id` → contracts（有 `branch_id` 欄位但多數寫入沒填；2026-12-10 第二次稽核補） |
| attendances | `employee_id` → employees（`branch_id` 可為空） |
| attendances, makeup_requests, classes, class_schedules, class_sessions, check_ins, leads, issue_reports | 不需設定：自己有 `branch_id`，租戶由第 3 步取得 |
| tenants, job_titles, subscriptions, invoices, kpi_templates, teaching_materials | 不設定：屬租戶層級，分店為空 |

實作者須對照 `schema.ts` 確認每個外鍵欄位存在；欄位可為空的，查不到就留空。

**分店為空的紀錄誰看得到**：只有明確標為「租戶層級」的資料表，其分店為空的紀錄才對店長開放（見 6.1）。其餘資料表若分店為空（推不出來），只有 `admin` 看得到。這樣推得失敗時是少看，不是多看。

## 5. 怎麼擷取

### 5.1 操作情境

- 一個全域中介層在每個請求開頭建立情境（AsyncLocalStorage），內含新產生的 `operation_id`、IP、User-Agent、方法、路徑，以及 Hono 的 context 參照。掛在 `authMiddleware` 之前。
- 操作人在**交易開始時**才解析，從 Hono context 讀 `user` / `member` / `coach`，所以三個既有的認證中介層不用改。身分由路由家族決定：`/api/member/*` 是 member，`/api/coach/*` 是 coach，其餘是 staff；都沒登入是 `anonymous`。
- 排程：每個排程工作包在 `runAsSystem(工作名稱, fn)` 內，`actor_type = system`，`metadata.source = cron:<名稱>`，每次執行一個 `operation_id`。
- 金流回呼（`payment-webhooks.ts`）：處理函式明確包在 `runAsSystem` 內，`actor_type = system`，`metadata.source = webhook:<來源>`。明確的 `runAsSystem` 優先於路徑規則。
- 種子與一次性腳本：同樣用 `runAsSystem`。

### 5.2 交易變數與觸發器

- 在 `backend/src/db/index.ts` 包裝 `db.transaction`：交易開頭先執行一次 `select set_config('app.audit', <情境 JSON>, true)`（交易範圍，交易結束自動清除，連線池安全），再執行原本的回呼。既有 47 個交易自動帶上情境，不必逐一修改。
- 一支通用的 PL/pgSQL 觸發器函式，以 AFTER ROW 掛在 51 張表的 INSERT / UPDATE / DELETE。每張表的敏感欄位與雜訊欄位由觸發器參數傳入。
- 讀不到 `app.audit` 時：照樣寫紀錄，`actor_type = direct_db`，`metadata.db_user = session_user`，`severity = warning`，`operation_id` 用該交易自行產生的值。
- **一次操作等於一個請求**（或一次排程執行），不是一個交易。同一請求內開多個交易時，每個交易都從同一份情境重新設定 `app.audit`，共用同一個 `operation_id`。請求中途失敗時，已提交的交易的紀錄仍歸在這個操作下。

### 5.3 不讓寫入漏掉情境

- **規則**：`backend/src/` 內對資料表的寫入一律在 `db.transaction` 內用 `tx` 進行。
- **強制**：加一條 ESLint 規則，禁止 `db.insert(`、`db.update(`、`db.delete(`（物件名為 `db` 的直接寫入）出現在 `src/`；`tests/` 與 `src/db/seed*.ts` 不受限。既有的 PostToolUse 檢查與 CI 會執行它。
- **既有程式碼**：`src/` 內（不含 `src/db/`）目前約 130 處直接用 `db` 寫入（實作前以 lint 結果為準）。全部改成交易內寫入（不論是否為稽核表，規則才簡單）。這是本案最大的工作項，也是主要的回歸風險，應分批進行。
- **效能代價**：單一寫入改成交易後，由 1 次往返變成 4 次（BEGIN、設定情境、寫入、COMMIT）。入場與預約是最熱的路徑，實作者須量測這兩條路徑改動前後的延遲並記在 PR。
- **lint 的缺口**：把 `db` 當參數傳進 service、以別的變數名寫入，lint 抓不到。
- **測試環境的執行期檢查**（補上述缺口）：`NODE_ENV=test` 時，情境中介層在請求結束後查一次「這個請求期間有沒有產生 `direct_db` 紀錄」，有就讓該請求回 500 並指出資料表。測試資料是在請求前後寫入的，不會被誤判；測試檔本來就循序執行。正式環境不做這個檢查。
- **正式環境**：`direct_db` 筆數應為零（維運人員直接改資料庫時除外）。在部署手冊寫明檢查用的查詢。

### 5.4 觸發器的安裝

- 觸發器 SQL 放在 `backend/src/db/` 的單一檔案（比照 `check-hono-layout.sql`），可重複執行（`create or replace function`、先 drop 再 create trigger），由一支 tsx 腳本套用。測試資料庫是用 `db:push` 建的，所以裝在 `db:push` 之後就涵蓋測試。
- drizzle-kit 不管理觸發器，所以兩條路徑都要顯式安裝：
  - `bun run db:push`（開發、CI、現行部署）之後自動執行。注意 CI 以 `bun run db:push --force` 呼叫，額外參數會接在指令鏈的最後一個指令上，所以不能直接把安裝步驟串在 `drizzle-kit push` 後面；用 `postdb:push` 腳本或等效做法，實作者須驗證 `--force` 仍傳給 drizzle-kit，且 CI「第二次 push 無變更」的檢查仍通過。
  - `docs/deployment-runbook.md` 的升級步驟補上這一步。
- 資料表欄位與外鍵的調整走 `schema.ts` + `db:push`，與專案現行做法一致。

### 5.5 由應用程式明確寫入的事件

這些不是列變更，觸發器抓不到，用一個小輔助函式直接寫 `audit_logs`：

- 三種身分的 `login`、`logout`、`login_failed`（`auth.ts`、`member-auth.ts`、`member-otp.ts`、`member-oauth.ts`、`coach-auth.ts`）。帳號不存在的登入失敗，`tenant_id` 可為空。
- `password_change`、`password_reset`（資料列的變更觸發器也會記，這一筆是語意標記）。
- `export`：會員、合約、付款的匯出端點，記錄篩選條件與筆數。

### 5.6 既有的兩處手動寫入

`admin-tenants.ts` 的租戶狀態紀錄與 `class-attendance.ts` 的排程紀錄，上線後會與觸發器重複。移除手動寫入，改由觸發器產生，並更新對應測試。

## 6. 查詢與還原

### 6.1 權限

- 只有 `admin` 與 `manager` 可以查詢與還原，且限自己的租戶。
- **`manager` 的範圍（業主決定）**：比照現有的分店範圍（`managerBranchFilter`），店長看得到 (a) `branch_id` 在自己分店內的紀錄，加上 (b) 分店為空、且資料表標為「租戶層級」的紀錄；`admin` 看全部。租戶層級的資料表：job_titles, membership_plans, coupons, campaigns, shift_schedules, teaching_materials, kpi_templates（可跨分店共用的設定）。帳號管理紀錄（users）不在此列：它經由所屬員工歸到分店，店長看得到自己分店員工的帳號紀錄（決策 52），看不到其他分店的。業主於 2026-12-11 確認維持這個行為（原規格為店長看得到全租戶的帳號紀錄）。清單寫在 `AUDITED_TABLES` 的設定裡，實作者對照 `schema.ts` 確認這些表的 `branch_id` 為空確實代表共用。還原也受同一範圍限制：操作中有任何一筆紀錄不在店長的範圍內，該店長不能還原它。
- `salary_records`、`performance_reviews`、`promotion_records` 的紀錄只有 `admin` 看得到（紀錄含薪資內容，不能因為開了紀錄頁就讓所有店長看到）。
- 還原必須填原因，存進還原紀錄的 `metadata.reason`。

### 6.2 API

- `GET /api/audit-logs`：以操作為單位的清單。篩選：日期區間、操作人身分、操作人、資料類型、資料 id、動作、分店。以 `(時間, operation_id)` 做游標分頁。每筆回傳：時間、操作人、動作摘要、涉及的資料類型與筆數、是否已被還原。
- `GET /api/audit-logs/operations/:operationId`：該操作的所有列變更（新舊值），以及還原資訊 `{ revertible, mode, reason }`。
- `POST /api/audit-logs/operations/:operationId/revert`，內容 `{ reason }`。

### 6.3 還原規則

一次操作屬於下列三種之一：

**(1) 通用還原**：操作中**每一筆**列變更都在下列資料表，且都是 `update` 或 `delete`：

members, leads, membership_plans, classes, class_schedules, coupons, campaigns, branches, shift_schedules, employee_shifts, revenue_targets, kpi_templates, branch_notification_config（13 張）。

**課堂（`class_sessions`）不在清單內（業主決定，2026-12-10）**：通用還原只檢查「之後有沒有被改過」與資料庫限制，不會重跑業務規則。課堂的時間與名額直接牽動預約（名額低於已預約人數、時間與會員其他預約重疊），所以改列為無法自動還原，要改回去走平常的編輯畫面。

- `update`：先檢查該列目前的值是否等於紀錄的新值（只比對有變動的欄位）。不相等代表之後又被改過，整次還原中止，回 409 並列出衝突欄位。相等則寫回舊值。
- `delete`：用舊值重新插入。違反外鍵或唯一限制則整次中止。
- 「每一筆都要在清單內」這條規則自動處理連帶效果：例如取消課堂會連帶取消預約，`bookings` 不在清單，整次操作就不走通用還原。

**(2) 專用還原**：以請求方法與路徑辨識操作，呼叫既有的業務流程。第一版兩個：

| 操作 | 還原做法 |
|---|---|
| 建立收款（`POST /api/payments`，`INCOME`） | 作廢該筆付款，見下方「還原收款」 |
| 暫停合約（`POST /api/contracts/:id/pause`） | 走現有的恢復流程 |

現有流程目前寫在路由處理函式內，需抽成可被兩邊呼叫的函式，行為不得改變。

**還原收款（業主決定：作廢）**

- **做法：作廢**。還原代表「這筆收款是登錄錯誤」。把該筆付款標為 `VOIDED`（`PAYMENT_RECORD_STATUS` 新增一個值），再用現有的 `recalculateContractPayment` 重算，合約回到未付或部分付款。現有的合約付款合計只計 `COMPLETED`，所以重算自然排除它。實作者須盤點所有加總付款的查詢（報表、匯出、儀表板）是否都只計 `COMPLETED`。
- **未採用：退款**。以同金額建立 `REFUND`，走現有退款流程。問題：若因此變成全額退款，依決策 44 合約會被取消、該合約的未來預約也會取消，而這些無法再還原。登錄打錯金額卻導致合約被取消，不符合「還原」的意思。
- 只適用於**人工登錄**的收款。經金流回呼建立的收款是真的收到錢，不可還原，只能走退款。已有退款紀錄的收款不可還原。

**(3) 無法自動還原**：其餘全部。頁面顯示新舊值與原因文字，由人工用既有功能處理。第一版包含：

- 使用者帳號（`users`）、員工、職稱：還原等於變更角色或權限，會繞過決策 45、51 的保護。
- 退款、合約的啟用／取消／延展／轉讓／續約、預約、入場扣堂：沒有既有的反向流程。
- 任何含 `create` 的通用類操作（用既有的刪除或停用功能處理）。
- 還原操作本身，以及已被還原過的操作。
- `direct_db` 與排程產生的操作：通用類可還原，其餘不可。

**共同規則**

- 整次還原在一個交易內完成，全有或全無。
- 還原交易一開始先對 `operation_id` 取交易層級的 advisory lock，再檢查是否已被還原；並行的第二個請求會等到第一個結束後看到「已還原」。
- 新值比對與寫回都在資料庫內用 jsonb 進行（例如 `to_jsonb(目前的列) @> new_values`、`jsonb_populate_record`），不要把值拿到 TypeScript 比較，避免 `numeric`、時間戳的序列化差異造成假衝突。
- `revertible` 是依上述規則的靜態判斷，不做試跑；執行時才發現的外鍵或唯一限制衝突，以 409 回報原因。
- 多筆 `delete` 的還原依原刪除的相反順序重新插入（先父後子）。
- 還原交易的情境帶 `reverts_operation_id`，所以還原產生的每筆紀錄都指向原操作。
- 同一操作不能還原兩次（並行請求也不行）。

### 6.4 admin-web 紀錄頁

路徑 `/admin/audit-logs`，加進 `layouts/default.vue` 的側欄，只對 `admin` 與 `manager` 顯示。依 `docs/UIUX-DESIGN-SYSTEM.md`。

```
操作紀錄
[日期區間] [身分 ▾] [操作人] [資料類型 ▾] [動作 ▾] [分店 ▾]

時間           操作人            動作                      狀態
12/10 14:32   王小明（店長）     修改 會員 陳大華           可還原
12/10 14:20   系統（自動扣款）   新增 付款 ×3、修改 合約 ×3
12/10 14:05   李美玲（櫃檯）     建立收款 NT$3,000          已還原
12/10 13:58   陳大華（會員）     登入
                                                    [載入更多]

── 點一列，右側滑出 ──────────────────────
修改 會員 陳大華
王小明（店長）· 12/10 14:32 · 203.0.113.7

欄位     原本           改為
電話     0912-345-678   0987-654-321
生日     1990-01-01     1990-10-01

[還原此操作]      ← 不可還原時改顯示原因文字
```

- **還原前先看再確認（業主決定）**：按下還原鈕後不直接執行，先開確認視窗，逐筆列出這次還原會改什麼，使用者確認後才送出。
  - 修改類：每個欄位一列，「目前的值 → 還原後的值」（即紀錄的新值 → 舊值）。
  - 刪除類：列出將被重新建立的資料與其欄位值。
  - 作廢收款：顯示付款金額、付款日期，以及「合約將回到未付／部分付款」。
  - 恢復合約：顯示合約狀態「暫停中 → 啟用」。
  - 通用還原的視窗固定顯示一句提醒：「還原會直接寫回原本的值，不會重新檢查業務規則。」
  - 視窗內必填原因；確認鈕在原因填寫前不可按。
  - 確認視窗的內容來自紀錄，不是即時查詢；資料若在此之後被改過，送出時由後端回 409 並顯示衝突欄位。
- 衝突（409）時顯示哪些欄位之後被改過。
- 欄位名稱與資料類型顯示中文；對照表由實作者建立，沒有對照的顯示原欄位名。

## 7. 驗收條件

稽核時依此逐項檢查。除標明者外皆需有對真實資料庫的測試。

1. 經 API 修改一位會員：產生一筆 `update` 紀錄，`actor_type = staff`、`user_id` 為操作者、新舊值只含變動欄位、`request_path` 正確。
2. 會員端與教練端各一個寫入端點：`actor_type` 分別為 `member`、`coach`。
3. 一個排程工作造成的變更：`actor_type = system`，`metadata.source` 為 `cron:<名稱>`。
4. 一次建立收款：`payments` 與 `contracts` 的紀錄共用同一個 `operation_id`。
4a. 歸屬：建立一筆預約 → 紀錄的 `branch_id` 是上課分店、`tenant_id` 是該分店的租戶；修改一筆體態量測 → 取自會員；排程（無租戶情境）改一筆預約 → `tenant_id` 仍有值；來源列不存在時紀錄照寫、欄位為空、不報錯。
5. 修改使用者密碼：有紀錄、`metadata.redacted` 含 `password_hash`，新舊值內找不到雜湊。對所有稽核表掃描：任何紀錄的新舊值都不含敏感欄位名。
6. 只變動雜訊欄位的更新不產生紀錄。
7. 對 `audit_logs` 執行 UPDATE、DELETE、TRUNCATE 皆失敗；刪除租戶、員工、分店後其紀錄仍在。
8. `schema.ts` 每張表都在稽核或不稽核清單內；51 張稽核表在資料庫中都確實掛有觸發器。
9. 不在交易內的直接寫入（測試資料）產生 `direct_db` 紀錄且不報錯。
10. lint：在 `src/` 寫 `db.update(...)` 會被擋；現有程式碼通過。測試環境下，請求內以非交易方式寫入稽核表會讓該請求回 500。入場與預約兩條路徑改動前後的延遲量測記在 PR。
11. 三種身分的登入成功、登入失敗、登出各有紀錄；三個匯出端點有 `export` 紀錄。
12. 查詢 API：非 `admin`／`manager` 得 403；看不到其他租戶的紀錄；`manager` 只看得到自己分店的紀錄與租戶層級資料表中分店為空的紀錄（其他資料表分店為空的紀錄看不到）、不能還原範圍外的操作，且看不到三張人資表的紀錄；游標分頁不重複不遺漏。
13. 通用還原：還原後資料回到舊值、產生帶 `reverts_operation_id` 的紀錄、原操作顯示已還原、再還原一次被拒；兩個並行的還原請求只有一個成功。
14. 通用還原衝突：資料之後被改過時回 409，資料與紀錄皆無變化。
15. 還原收款：付款變為 `VOIDED`、合約的已付金額與付款狀態重算正確、合約狀態不變、預約不受影響、不產生 `REFUND`；報表與匯出的收入合計不含作廢的付款；經金流回呼建立的收款與已有退款的收款不可還原。
16. 還原暫停：合約回到 `ACTIVE`，結束日與現有恢復流程的結果一致。
17. 不可還原的操作（改使用者角色、取消合約、已還原的操作）呼叫還原 API 被拒，並回傳原因。
18. `bun run db:push` 連跑兩次：觸發器存在、第二次無變更；`--force` 行為不變。
19. 既有測試全數通過；`lint`、`typecheck` 通過。
20. 紀錄頁：清單、篩選、明細、還原、衝突提示可操作；還原一律先顯示「目前的值 → 還原後的值」並經確認才送出；非 `admin`／`manager` 看不到入口。

## 8. 留給實作者決定

- 觸發器函式的寫法、每張表敏感與雜訊欄位的完整清單。
- 情境中介層與 `runAsSystem` 的檔案位置與命名。
- 「動作摘要」文字如何由列變更產生。
- 清單 API 的分組查詢寫法與效能調整。
- 前端元件拆分；可重用既有清單頁的樣式。
- 專用還原的辨識方式（方法加路徑樣式，或等效做法）。

## 9. 已知風險

- **紀錄含個資**：會員電話、Email 的新舊值會存在紀錄中，且永久保存。這是可溯源的必然結果；日後若有刪除個資的義務需另行設計。
- **資料量**：每次列寫入多一次插入。入場與預約量最大；先不分割，上線後觀察。
- **每個交易多一次往返**（設定情境）。
- **直接連資料庫的修改**會被記成 `direct_db`，但擁有資料庫權限的人可以停用觸發器；這份紀錄防的是應用程式層，不是資料庫管理員。
