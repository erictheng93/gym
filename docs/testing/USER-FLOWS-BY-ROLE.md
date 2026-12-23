# 各權限使用者流程設計（QA 測試基準）

> 建立：2026-12-11 · 用途：依角色定義端到端使用者流程，作為 Playwright 模擬使用者 QA 的測試依據。
> 依據：`backend/src/middleware/staff-permissions.ts`、`staff-scope.ts`、`auth.ts`、`frontend/apps/admin-web/app/utils/staff-navigation.ts`、`backend/src/db/seed.ts`、`docs/product-decisions.md`（以下「決策 N」）。

每個流程有編號（例如 `MGR-03`），QA 報告以編號對應結果。**負向流程**（應被擋下的操作）標為 ⛔，和正向流程同等重要。

---

## 0. 測試環境與帳號

| 服務 | 位址 |
|---|---|
| API | http://localhost:8056 |
| admin-web（員工後台） | http://localhost:3001 |
| member-app（會員 App） | http://localhost:3002 |
| coach-app（教練 App） | http://localhost:3003 |

QA 資料庫為獨立的 `gym_nexus_qa`（已 `db:push` + `db:seed`），不影響開發資料庫 `gym_nexus`。

| 代號 | 角色（users.role） | 職稱（level） | 分店 | App | 帳號 / 密碼 | 來源 |
|---|---|---|---|---|---|---|
| SA | super_admin | — | — | admin-web | platform@gym.com / platform123 | seed |
| GM | admin | 總經理 GM（100） | 台北總店 | admin-web | admin@gym.com / admin | seed |
| MGR | manager | 店長 MGR（80） | 台北總店 | admin-web | manager.taipei@gym.com / manager123 | seed |
| MGR2 | manager | 店長 MGR（80） | 台中店 | admin-web | manager.taichung@gym.com / manager123 | seed |
| FD | staff | 櫃檯人員 FRONT（30） | 台北總店 | admin-web | frontdesk@gym.com / staff123（QA 資料庫為 Front1234） | seed（EMP007 吳佳琪） |
| CO | staff | 教練 COACH（40） | 台北總店 | coach-app | coach.chen@gym.com / coach123 | seed |
| CO2 | staff | 教練 COACH（40） | 台北總店 | coach-app | coach.lin@gym.com / coach123 | seed |
| M1 | 會員 | — | 台北總店 | member-app | member1@example.com / member123 | seed |
| M4 | 會員 | — | 台中店 | member-app | member4@example.com / member123 | seed |

> 角色範圍依決策 62：管理員、店長、櫃檯、教練、會員五種角色。**櫃檯與店長權限分離**，每位櫃檯人員用自己的帳號，不可共用。副店長、人資、行銷角色暫不開帳號，不在 QA 範圍。

## 1. 權限模型摘要

授權分兩層，**兩層都要通過**：

1. **角色層（users.role）**：`admin` 全通；`super_admin` 只能用 `/api/admin/tenants`；其他角色依 `scopedModules` 白名單；`requireRole` 寫死的端點（例：方案／優惠券刪除僅 admin、匯出僅 admin/manager）。
2. **職稱層（permissionsConfig 或員工 customPermissions）**：members、contracts、payments、plans、employees、branches、checkin、hr、reports、classes 這些模組要對應的 c/r/u/d。customPermissions 一旦設定就整組取代職稱預設。

**分店範圍**：manager / vice_manager / hr / staff / coach / marketing 只看得到自己所屬分店（`employees.branchId`），由後端強制；查詢帶別店 `branchId` 應回 403（決策 11）。只有 admin、super_admin 跨店。

**App 分流**：教練職稱（role coach，或 staff + 職稱 COACH/SRCOACH）登入 admin-web 會被拒並提示「請使用教練端登入」（決策 13、61）。

### 1.1 admin-web 頁面可見性矩陣

✅ 可進入 · 👁 唯讀 · ⛔ 不可（側欄不顯示，直接輸入網址得到「無權限開啟此頁面」）

| 頁面 | SA | GM | MGR | FD |
|---|---|---|---|---|
| `/` 儀表板 | ⛔（首頁為 /admin/tenants） | ✅ | ✅ | ✅ |
| `/dashboard/war-room` | ⛔ | ✅ | ✅ | ⛔ |
| `/members` | ⛔ | ✅ | ✅ | ✅（不可停權、匯出） |
| `/contracts` | ⛔ | ✅ | ✅ | ✅（建立，不可改） |
| `/payments` | ⛔ | ✅ | ✅ | ✅（cr，不可退款） |
| `/plans` | ⛔ | ✅ | ✅ | 👁 |
| `/branches` | ⛔ | ✅ | ✅（ru） | 👁 |
| `/checkin` | ⛔ | ✅ | ✅ | ✅ |
| `/pt` 教練課 | ⛔ | ✅ | ✅ | ✅ |
| `/issues` 問題回報 | ⛔ | ✅ | ✅ | ⛔ |
| `/classes*` 團課 | ⛔ | 需開啟團課設定（決策 53，預設關） |||
| `/classes/materials` 公用教材 | ⛔ | ✅ | ✅ | ⛔ |
| `/hr` 考勤／請假／補打卡／班表 | ⛔ | ✅ | ✅ | ✅ |
| `/hr/employees`、`/hr/job-titles`、`/hr/payroll`、`/hr/promotions` | ⛔ | ✅ | ✅ | ⛔ |
| `/hr/performance` | ⛔ | ✅ | ✅（可核准本店，決策 62） | ⛔ |
| `/leads` 潛在客戶 | ⛔ | ✅ | ✅ | ✅（不可刪除） |
| `/marketing/campaigns`、`/marketing/reports` | ⛔ | ✅ | ✅ | ⛔ |
| `/marketing/coupons` | ⛔ | ✅ | ✅ | ✅（不可建立、刪除；可在合約頁核銷，決策 105） |
| `/reports` 營運報表 | ⛔ | ✅ | ✅ | ⛔ |
| `/admin/*`（使用者、角色、稽核、品牌、設定、分析） | ⛔ | ✅ | ✅ | ⛔（職稱可編輯設定者，只能在系統設定改佣金比例，決策 106） |
| `/settings/google-integration` | ⛔ | ✅ | ✅ | ⛔ |
| `/admin/tenants` 租戶管理 | ✅ | ⛔（友善提示頁） | ⛔ | ⛔ |


---

## 2. 共通流程（所有 admin-web 角色）

| 編號 | 流程 | 步驟 | 預期結果 |
|---|---|---|---|
| ALL-01 | 正常登入 | 開 `/login` → 輸入帳密 → 登入 | 導向該角色首頁；toast「登入成功」；側欄只顯示 1.1 表中可見的項目 |
| ALL-02 | 錯誤密碼 / 不存在帳號 / 空欄位 | 各試一次 | 顯示「電子郵件或密碼錯誤」，不洩漏帳號是否存在；空欄位有欄位驗證 |
| ALL-03 | 未登入直連 | 登出狀態開 `/members`、`/hr/payroll` | 導回 `/login` |
| ALL-04 | 重新整理保持登入 | 登入後 F5 | 仍在原頁；cookie `gym_session` 為 httpOnly |
| ALL-05 | 登出 | 點「登出」 | 回 `/login`；舊 session 打 `/api/auth/me` 得 401；按上一頁不能回到後台 |
| ALL-06 | 越權直連 ⛔ | 對 1.1 表中 ⛔ 的頁面直接輸入網址 | 「無權限開啟此頁面」，不是空白頁也不是 500 |
| ALL-07 | 個人考勤 | `/hr` → 上班打卡 → 下班打卡 → 申請請假 → 申請補打卡 | 打卡紀錄出現；請假／補打卡為待審 |
| ALL-08 | 快速跳頁 | ⌘K → 輸入頁名 | 只列出可進入的頁面 |

---

## 3. 平台管理員 SA（super_admin）

職責：管理租戶（SaaS 層），不碰單一健身房營運資料。

| 編號 | 流程 | 步驟 | 預期結果 |
|---|---|---|---|
| SA-01 | 登入落點 | 登入 | 直接到 `/admin/tenants`，側欄只有租戶管理 |
| SA-02 | 租戶列表與詳情 | 開列表 → 點「Gym Nexus 健身中心」 | 顯示方案、上限（分店 10 / 會員 10000）、用量、狀態 |
| SA-03 | 建立租戶 | `/admin/tenants/new` → 填名稱、slug、方案 → 儲存 | 新租戶出現在列表；slug 重複時報錯 |
| SA-04 | 停用 / 恢復租戶 | 將 QA 建立的租戶設為停用 → 再恢復 | 停用期間該租戶員工 API 被擋（requireAuth 對 suspended tenant 擋所有非 super_admin） |
| SA-05 ⛔ | 越界營運資料 | 直連 `/members`、`/contracts`；API `GET /api/members` | 頁面無權限；API 403 |

## 4. 總經理 GM（admin）

職責：跨所有分店的最高營運權限，唯一可刪除方案／分店／員工、設定營收目標、還原受限稽核紀錄。

| 編號 | 流程 | 步驟 | 預期結果 |
|---|---|---|---|
| GM-01 | 儀表板 | 登入 → `/` | 本月營收、會員總數、有效會員、待處理（7 天內到期、待簽署）、最新會員、最新合約；數字與資料庫一致 |
| GM-02 | 戰情室 | `/dashboard/war-room` → 切換分店 → 設定營收目標 | 可看全部分店；目標可寫入（僅 admin） |
| GM-03 | 分店管理 | `/branches/new` 建立「QA 測試店」→ 編輯營業時間 → 刪除 | 建立／刪除成功（僅 admin）；有會員或員工的分店刪除應被擋 |
| GM-04 | 方案管理 | 建立 TIME_BASED 月費方案、COUNT_BASED 10 堂方案 → 編輯 → 刪除未使用方案 | 驗證：價格 > 0、天數／堂數必填；已有合約的方案不可刪 |
| GM-05 | 跨店會員檢視 | `/members` 篩選台中店 | 看得到台中店會員（admin 跨店） |
| GM-06 | 員工與職稱 | `/hr/job-titles` 調整職稱權限 → `/hr/employees` 建員工 → `/admin/users` 為員工建帳號 | 帳號可登入；權限依新職稱生效（下次請求即生效） |
| GM-07 | 帳號安全規則 ⛔ | 嘗試停用自己、把自己降級、刪除最後一個 admin | 皆被擋（決策 45、51） |
| GM-08 | 稽核與還原 | `/admin/audit-logs` → 找一筆會員編輯 → 還原；找一筆薪資紀錄 | 可還原；薪資／績效／升遷紀錄僅 admin 可見 |
| GM-09 | 薪資 | `/hr/payroll/generate` 產生本月薪資 → 核准 → 發放 → 匯出 | 全分店薪資可見；狀態流轉正確 |
| GM-10 | 績效與升遷核准 | `/hr/performance` 核准一筆考核；`/hr/promotions` 建立升遷 | 成功（僅 admin/hr） |
| GM-11 | 匯出 | 會員、合約、收款、潛在客戶匯出 | 下載 Excel，內容含全分店 |
| GM-12 | 租戶設定 | `/admin/settings` 修改設定（含團課開關）→ 儲存 → 重新整理 | 設定保留；開啟團課後 `/classes` 出現在側欄 |
| GM-13 ⛔ | 租戶管理 | 直連 `/admin/tenants` | 友善提示「需要平台管理員權限」 |

## 5. 店長 MGR / MGR2（manager）

職責：單店最高權限（決策 41）：會員、合約、收款、方案、員工、薪資、帳號、設定都可處理，**但只限本店**。

| 編號 | 流程 | 步驟 | 預期結果 |
|---|---|---|---|
| MGR-01 | 儀表板 | 登入 → `/` | 只顯示台北總店數字（MGR2 只看台中）；**頁面不可空白**（2026-12-11 登入驗證時截圖為空白，待查） |
| MGR-02 | 新會員入會全流程 | `/members/new` 建會員 → `/contracts/new` 選會員、方案、金額 → 簽名（會員＋員工）→ 啟用 → `/payments/new` 收款 | 合約 DRAFT → ACTIVE；會員變 ACTIVE；收款後剩餘金額正確 |
| MGR-03 | 收款驗證 ⛔ | 超額收款；對已取消合約收款；金額 0 / 負數 | 全部被擋並有清楚訊息（舊 bug #5、#6 複驗） |
| MGR-04 | 合約暫停 / 恢復 | ACTIVE 合約 → 暫停 15 天 → 恢復 | PAUSED；end_date 自動延長暫停天數；提早恢復則只延長實際天數（決策 58） |
| MGR-05 | 合約轉讓 | 合約 → 轉讓給另一會員 | 原合約 TRANSFERRED；新合約建立（僅 manager 以上，決策 2） |
| MGR-06 | 合約取消／退款 | 取消合約 → 退款 | 狀態 CANCELLED；退款僅 manager 以上（決策 46） |
| MGR-07 | 方案管理 | 建立／編輯方案 | 成功（決策 43）；刪除方案 ⛔ 僅 admin |
| MGR-08 | 本店員工與帳號 | 建本店員工 → 建帳號 → 停用帳號 | 成功；嘗試指派高於自己的職稱 ⛔ 被擋「不可指派權限高於自己的職稱」 |
| MGR-09 | 薪資 | 產生本店薪資 → 核准 → 發放（含自己的，決策 42） | 只看到本店員工，看不到職級較高者（如總經理）的薪資（決策 67）；事假依底薪 ÷ 30 扣薪；有稽核紀錄 |
| MGR-10 | 績效核准（決策 62） | `/hr/performance` → 本店員工已提交的考核 → 核准；另一筆 → 退回 | 成功；自己的考核看不到核准按鈕、API 403；台中店考核不可見。升遷核准 ⛔ 仍僅 admin |
| MGR-11 | 請假審核 | `/hr/leaves` 核准本店員工請假；核准自己的請假 | 都可（決策 31） |
| MGR-12 | 稽核紀錄 | `/admin/audit-logs` | 只看到本店紀錄；無員工紀錄的帳號事件不可見（決策 52、57）；還原非 MANAGER_REVERT 項目 ⛔「此操作需由管理員還原」 |
| MGR-13 | 匯出 | 匯出會員 | 只含本店會員 |
| MGR-14 ⛔ | 跨店隔離 | MGR 開台中會員網址 `/members/<M4 id>`；API `GET /api/members?branchId=<台中>`；改台中合約 | 403 或「不存在」；台中資料完全不可見 |
| MGR-15 | 入場 | `/checkin` 搜尋會員 → 手動入場 | 入場紀錄成立；COUNT_BASED 合約**不扣堂**（決策 14、15） |
| MGR-16 | 問題回報 | `/issues` → 指派給本店非教練員工 → 結案 | 指派清單只有本店在職非教練員工（決策 60） |
| MGR-17 | 公用教材 | `/classes/materials/new` 新增教材 | 成功；教練私人教材不可見（決策 22） |

## 6. 櫃檯 FD（staff ＋ 櫃檯職稱）

職責：本店現場接待：入場、新會員、簽約、收款、教練課預約、潛在客戶。與店長權限分離：不可退款、匯出會員、刪除潛在客戶、停權會員（決策 46），看不到薪資、報表、帳號管理。每位櫃檯人員用自己的帳號（決策 62）。

| 編號 | 流程 | 步驟 | 預期結果 |
|---|---|---|---|
| FD-01 | 早班開場 | 登入 → `/hr/attendance` 上班打卡 → `/` 看今日概況 | 打卡成功；儀表板只有本店；側欄與 1.1 表 FD 欄一致 |
| FD-02 | 會員入場（搜尋） | `/checkin` → 以姓名／電話（`0911-111-111` 與 `0911111111` 兩種格式）搜尋 M1 → 入場 | 兩種格式都找到；入場成功；不扣堂（決策 14） |
| FD-03 | 會員入場（QR） | M1 在 member-app 首頁出示 QR → FD 掃描 | 入場成功，入場分店為台北總店；過期 token ⛔ 被拒 |
| FD-04 ⛔ | 無效合約入場 | 對過期、停權、暫停、無合約的會員入場 | 被拒，訊息分別說明原因 |
| FD-05 | Walk-in 新客 | `/leads/new` 登記 → 轉會員 → 簽約 → 會員與員工雙簽名（決策 25）→ 收款 | 會員、合約、收款都建立；重複電話 ⛔ 擋下 |
| FD-06 | 教練課查詢 | `/pt` 查看本店教練課 | 唯讀列表；櫃檯不代為預約（決策 20、55：只有會員與教練可預約） |
| FD-07 | 收款與優惠券 | 為合約收款並套用優惠券 | 金額正確；建立／刪除優惠券 ⛔ |
| FD-08 ⛔ | 店長權限 | 退款、匯出會員、刪除潛在客戶、停權會員、編輯方案、編輯員工、改合約（暫停、轉讓、取消） | 按鈕隱藏，且 API 403 |
| FD-09 ⛔ | 敏感頁面與資料 | 直連 `/hr/payroll`、`/hr/employees`、`/admin/users`、`/admin/audit-logs`、`/reports`、`/issues`、`/dashboard/war-room`；API 讀薪資 | 無權限頁面；API 403 |
| FD-10 | 跨店 | 台中會員 M4 到台北櫃檯入場（搜尋或 QR）；對 M4 收款、建合約、編輯 ⛔ | 入場成功、記在台北且列表顯示姓名（決策 64）；其他跨店操作 403／不存在 |
| FD-11 | 個人帳號稽核 | FD 建一位會員 → GM／MGR 在 `/admin/audit-logs` 查 | 操作者顯示為該櫃檯人員本人，不是店長 |
| FD-12 | 下班 | `/hr/attendance` 下班打卡 → 登出 | 打卡時數正確；舊 session 失效 |

## 7. 教練 CO（coach-app）

職責：帶課、點名、管理自己的學員、教案、教材、開放教練課時段。不能進 admin-web（決策 13）。

| 編號 | 流程 | 步驟 | 預期結果 |
|---|---|---|---|
| CO-01 ⛔ | 誤用後台 | 用教練帳號登入 admin-web | 「請使用教練端登入」，不建立 session |
| CO-02 | 登入 coach-app | 以 email 或員工編號 EMP004 登入 | 到首頁：今日課程、下一堂倒數、統計 |
| CO-03 | 上班打卡 | 帳號 → 打卡 | 成功；補打卡申請送出待店長審核 |
| CO-04 | 開放教練課時段 | `/availability` 設週三 19:00–21:00、設休假日 | 會員端 / 櫃檯只看到這些時段 |
| CO-05 | 點名扣堂 | `/classes/[id]` → 學員「出席」 | COUNT_BASED 合約扣 1 堂；同一次到訪最多扣 1 堂（決策 15）；「缺席」不扣 |
| CO-06 | 點名備註 | 點名時寫備註 → 重開頁面 | 備註保留（舊 bug #1） |
| CO-07 ⛔ | 點名後取消課 | 已點名的課 → 取消 | 擋下或退回扣堂（舊 bug #2）；取消原因空白 ⛔ |
| CO-08 | 學員管理 | `/students` → 自己的學員 → 合約、目標、身體數據 → 新增「回饋」「一般」筆記 | 只看到自己的學員；筆記儲存成功（舊 bug #5） |
| CO-09 ⛔ | 他人學員 | 直連 CO2 學員的 `/students/[id]` | 不可見 |
| CO-10 | 教案 | `/lessons/new` 從範本建立 → 複製 | 組數、休息秒數保留（舊 bug #11） |
| CO-11 | 教材 | `/library/new` 新增私人教材；CO2 登入後查看 | CO2 看不到也不能改（決策 22）；`javascript:` 網址 ⛔（舊 bug #19） |
| CO-12 | Token 續期 | 存取權杖過期後重開 App | 自動 refresh，不被踢回登入（舊 bug #3） |
| CO-13 | 登出 | 帳號 → 登出 → 開 `/login` | 顯示登入表單；已登入開 `/login` 應導回首頁（舊 bug #13） |

## 8. 會員 M1 / M4（member-app）

職責：入場、預約、看合約與付款、健身紀錄、問題回報。暫停／續約須洽櫃檯（決策 1）。

| 編號 | 流程 | 步驟 | 預期結果 |
|---|---|---|---|
| M-01 | 登入 | Email／密碼；手機 OTP 分頁可見 | 到首頁；錯誤密碼訊息清楚 |
| M-02 | 入場 QR | 首頁 → QR | 每 30 秒刷新；給櫃檯掃描可入場（與 FD-03 串接） |
| M-03 ⛔ | 過期會員 QR | 用無有效合約的會員登入 | 明確提示，不發可用 QR（舊 bug #12） |
| M-04 | 預約教練課 | `/bookings` → 教練課 → 選 CO 開放時段 → 預約 → 取消 | 預約成功出現在首頁；取消後時段釋出 |
| M-05 | 合約 | `/contracts` | 看到自己的合約、剩餘堂數／到期日；無暫停按鈕，顯示「請洽櫃檯」 |
| M-06 | 方案興趣 | `/plans` → 「我有興趣」 | 建立潛在客戶，FD／MGR 在 `/leads` 看得到（決策 24） |
| M-07 | 付款與入場紀錄 | `/profile/payments`、`/profile/checkins` | 與 FD／CO 操作結果一致 |
| M-08 | 健身紀錄 | 新增訓練、目標（含更新進度）、身體數據（未來日期 ⛔） | 目標建立與進度更新成功（舊 bug #1、#2）；未來日期被擋（#8） |
| M-09 | 問題回報 | `/profile/issues/new` 提交 → MGR 在 `/issues` 處理 → 會員看到狀態更新 | 狀態雙向同步 |
| M-10 | 個資與密碼 | `/profile` 修改電話、清空選填欄位；`/profile/security` 改密碼後重新登入 | 清空有效（#11）；新密碼可登入（#3） |
| M-11 ⛔ | 跨會員資料 | 以 M1 token 打 M4 的資料 API | 403 / 404 |

## 9. 跨角色串接情境（端到端）

這些情境以多個瀏覽器 context 同時登入不同角色，驗證資料在角色間正確流動。

| 編號 | 情境 | 角色順序 |
|---|---|---|
| E2E-01 | 新客入會到第一堂課 | M（`/plans` 有興趣）→ FD（登記 lead、轉會員、簽約、收款）→ M（登入看到合約）→ CO（開時段）→ M（預約）→ FD（櫃檯 QR 入場）→ CO（點名扣堂）→ M（剩餘堂數 −1） |
| E2E-02 | 會員出國暫停 | M（看到「請洽櫃檯」）→ MGR（暫停 30 天）→ FD（櫃檯入場被拒，訊息為暫停）→ MGR（提早恢復）→ M（到期日只延長實際暫停天數） |
| E2E-03 | 員工到職到領薪 | GM（建職稱）→ MGR（建員工＋帳號）→ 新員工（登入、打卡、請假）→ MGR（核准請假、核准考核、產生並發放薪資）→ GM（稽核看到全部動作） |
| E2E-04 | 跨店隔離 | MGR 與 MGR2 各自建會員 → 互查對方會員、合約、薪資、稽核 → 全部不可見；GM 兩邊都看得到 |
| E2E-05 | 問題回報閉環 | M 提交問題 → MGR 處理並結案 → M 看到結案 |
| E2E-06 | 權限即時生效 | GM 停用 MGR2 帳號 → MGR2 不重新登入繼續操作 | 下一次請求即被擋，重新登入失敗 |

## 10. QA 執行方式

- 工具：Playwright（`frontend` 已安裝 `@playwright/test`，chromium 已下載）；每個角色一個 browser context，登入一次後重用 storageState。
- 每個流程記錄：PASS / FAIL / BLOCKED、截圖、相關 API 狀態碼（後端 log 在 QA scratchpad）。
- 測試資料一律以 `QA-` 前綴命名，只寫入 `gym_nexus_qa`。
- 已知環境限制：R2 未設定，合約簽名上傳會 503（舊 bug #4），簽名步驟視為 BLOCKED 並另行記錄。
