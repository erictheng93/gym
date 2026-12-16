# 已決定功能 B 批 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 完成四項課程與 App 功能：場次產生與管理（決策 18）、課堂專屬 QR（決策 16）、教練在 coach-app 打卡（決策 23）、會員端方案目錄（決策 24）。

**Architecture:** Task 1 先做，Task 2 用到它抽出的取消場次函式以外沒有相依；Task 3、4 完全獨立。四項都沒有資料庫遷移。

**Tech Stack:** Hono + Drizzle + PostgreSQL、Nuxt 4（admin-web、coach-app、member-app）、Vitest、bun。

**Spec:** `docs/product-decisions.md`（決策 14、16、18、23、24、43、48、50）

## 2026-12-10 更新：Task 1、Task 2 暫停

業主決定先關閉團課、只開一對一教練課（見 `2026-12-10-personal-training-only.md`）。**Task 1（場次產生）與 Task 2（課堂專屬 QR）是團課功能，暫停不做**，內容保留到團課重新開放時使用。Task 3（教練打卡）與 Task 4（方案目錄）照常進行。

## Global Constraints

- 套件管理一律用 bun；commit 與 PR 不加任何 Claude 署名。
- 每個 Task 一個 PR，先寫失敗的測試並確認它失敗，再實作。
- 日期與時間一律以台北時間判斷，用 `utils/report-dates.ts` 的 `localToday`、`addDays`。
- 會員端與教練端頁面依 `docs/UIUX-DESIGN-SYSTEM.md`，資料抓取照 `member-app/composables/useMemberContracts.ts`、`coach-app/pages/account/makeup.vue` 的寫法（`useSessionFetch` 加各自的 auth header）。
- 不新增環境變數。

## Review Focus

1. 「產生場次」連按兩次 → 第二次新增 0 筆，不報錯。
2. 排程的 `validFrom`、`validUntil` 之外的日期不產生；今天已經開始的時段不產生。
3. 會員掃了**別堂課**或**別場館**的 QR、掃了過期的 QR、沒有預約 → 各自有明確訊息，不會被點名。
4. 教練拒絕定位權限 → 仍可打卡，GPS 欄位為空。
5. 同一位會員對同一方案連按「我有興趣」→ 只有一筆名單。

---

### Task 1: 場次產生與管理（決策 18）

**Files:**
- Create: `backend/src/services/class-sessions.ts`
- Modify: `backend/src/routes/classes.ts`（四條新路由）、`backend/src/routes/coach-classes.ts`（改呼叫抽出的取消函式）
- Modify: admin-web `pages/classes/[classId]/index.vue`、`composables/useClasses.ts`
- Test: `backend/tests/class-sessions.test.ts`、`backend/tests/coach-classes.test.ts`、`useClasses.test.ts`

**現況：** 只有示範種子資料會建立場次，正式場館的會員沒有任何場次可以預約。唯一的取消場次邏輯寫在教練端路由 `POST /api/coach/classes/:id/cancel` 裡，並硬性檢查授課教練。

**Interfaces:**
- `generateSessions(tx, input: { tenantId: string; branchIds: string[]; weeks: number; classId?: string; now?: Date }): Promise<{ created: number; skipped: number }>`
- `cancelClassSession(tx, sessionId: string, input: { reason: string; cancelledBy: string | null; reasonPrefix: '教練取消' | '場館取消'; coachId?: string; branchIds?: string[]; now?: Date })`
  → 與現在教練端相同的結果型別（成功，或帶 `status`／`code`／`error` 的失敗）。
- `POST /api/classes/sessions/generate`，內容 `{ weeks: 1–12, classId?: uuid }` → `{ created, skipped }`
- `POST /api/classes/:id/sessions`，內容 `{ sessionDate, startTime, endTime, instructorId?, room?, maxCapacity? }` → 201
- `PATCH /api/classes/sessions/:sessionId`，內容 `{ instructorId: uuid }`
- `POST /api/classes/sessions/:sessionId/cancel`，內容 `{ reason: string }`

**已替你決定的事：**
- 四條路由都是 `requireRole('admin', 'manager')`，範圍用 `getStaffBranchIds`。
- 產生規則：
  - 範圍是今天起算 `weeks × 7` 天。
  - 取 `isRecurring` 為真、所屬課程 `isActive` 為真、分店在範圍內的排程。
  - `dayOfWeek` 0 是星期日（與種子資料一致）。
  - 日期要落在 `validFrom`、`validUntil` 之內（空值視為不限）。
  - 今天的時段若開始時間已過，不產生。
  - 每筆場次：`scheduleId`、`classId`、`branchId` 照排程；`instructorId` 用排程的，沒有就用課程的；`maxCapacity` 用排程的，沒有就用課程的；`room` 照排程。
  - 用 `onConflictDoNothing` 靠既有的唯一索引 `(classId, branchId, sessionDate, startTime)` 去重。`skipped` 是被去重掉的數量。
- 單筆新增：日期不可早於今天；`endTime` 要晚於 `startTime`；撞唯一索引回 409 `該時段已有場次`；`scheduleId` 為空。
- 換教練：只能改 `SCHEDULED` 的場次；新教練必須是同場館、在職、職稱通過 `isCoachJobTitle` 的員工，否則 400 `無效的教練`。不檢查教練是否撞課，不通知會員。
- 取消：把教練端路由裡「退堂、改場次狀態、取消預約、通知會員」整段搬進 `cancelClassSession`，教練端改成呼叫它（傳 `coachId` 與 `reasonPrefix: '教練取消'`），行為不得改變。員工端傳 `branchIds` 與 `reasonPrefix: '場館取消'`，`cancelledBy` 是 `user.employeeId`。
- admin-web 課程詳情頁：
  - 場次清單上方加「產生場次」（週數輸入，預設 4）與「新增單一場次」。
  - 每一列 `SCHEDULED` 的場次加「更換教練」與「取消」（取消要填原因並確認）。
  - 只有店長以上看得到這些按鈕（`useStoreManager`）。
- 不做自動排程（決策 18 明訂）。

- [ ] **Step 1: 寫失敗的測試**
  - 建一個每週一 19:00 的排程，`now` 固定在某個星期三，`weeks: 2` → 新增 2 筆，日期是接下來兩個星期一；再呼叫一次 → `created: 0, skipped: 2`。
  - `validUntil` 設在第一個星期一之後 → 只新增 1 筆。
  - `now` 固定在星期一 19:30 → 當天那一筆不產生。
  - 課程停用 → 0 筆。他店的排程 → 店長呼叫時不產生。
  - 單筆新增：成功 201；重複 409；過去日期 400。
  - 換教練：成功；已完成的場次 400；非教練職稱 400。
  - 員工端取消：有一筆已扣堂的 `ATTENDED` 預約與一筆 `CONFIRMED` 預約的場次 → 兩筆都變 `CANCELLED`、堂數退回、各有一筆通知、原因是 `場館取消: …`。
  - `coach-classes.test.ts` 的取消案例全數通過且不用改斷言。
  - 櫃檯與副店長對四條路由都是 403。
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3: 實作後端**（先搬取消邏輯並跑教練端測試，再加新路由）
- [ ] **Step 4: 實作前端**
- [ ] **Step 5: 跑測試**：`class-sessions`、`classes`、`coach-classes`、`bookings`、`member-app-endpoints`、admin-web `pages/classes`
- [ ] **Step 6: Commit** — `Generate class sessions from weekly schedules and manage single sessions (decision 18)`

---

### Task 2: 課堂專屬 QR（決策 16）

**Files:**
- Modify: `backend/src/services/checkin-qr.ts`（課堂權杖的簽發與驗證）
- Modify: `backend/src/routes/coach-classes.ts`（簽發）、`backend/src/routes/member-classes.ts`（掃碼點名）
- Move: `frontend/apps/admin-web/app/components/QrScanner.vue` → `frontend/packages/ui/components/QrScanner.vue`
- Modify: `frontend/apps/member-app/package.json`（`jsqr`）、`frontend/apps/coach-app/package.json`（`qrcode`、`@types/qrcode`）
- Modify: `frontend/apps/member-app/nuxt.config.ts`（兩處 `Permissions-Policy` 的 `camera=()` 改成 `camera=(self)`）
- Modify: member-app `pages/bookings.vue`、`composables/useBookings.ts`；coach-app `pages/classes/[id].vue`、`composables/useCoachClasses.ts`
- Test: `backend/tests/class-qr.test.ts`、兩個 App 的 composable 測試

**Interfaces:**
- `signClassQrToken({ sessionId, tenantId }, nowMs?) → { token, expiresAt }`
- `verifyClassQrToken(token, nowMs?) → { ok: true, payload: { sid, tid, iat, exp } } | { ok: false, code: 'INVALID_QR' | 'QR_EXPIRED' }`
- `GET /api/coach/classes/:id/qr-token`（`:id` 是場次 id）→ `{ token, expiresAt, ttlSeconds }`
- `POST /api/member/classes/attend`，內容 `{ token: string }`
  → 200 `{ status: 'ATTENDED', alreadyAttended: boolean, session: { className, instructorName, sessionDate, startTime }, remainingCounts }`

**已替你決定的事：**
- 權杖格式與入場 QR 相同（base64url 內容 + HMAC-SHA256），內容是 `{ v: 1, t: 'class', sid, tid, iat, exp }`。簽章金鑰用 `CHECKIN_QR_SECRET + ':class'`，所以課堂權杖拿去櫃檯入場、或入場權杖拿來點名，簽章都不會過。不新增環境變數。
- 有效 30 秒，教練端每 20 秒換一張。**不做一次性使用**：同一張要給全班掃。
- 簽發條件：呼叫者是該場次的授課教練、場次是 `SCHEDULED`，否則 403／400。
- 掃碼點名：
  - 驗章失敗 400 `INVALID_QR`；過期 400 `QR_EXPIRED`，訊息 `QR 已過期，請重新掃描`。
  - `tid` 不是會員的場館 → 400 `QR_WRONG_TENANT`。
  - 以 `(sessionId, memberId)` 找預約。沒有 → 404 `您沒有預約這堂課`；候補中或已取消 → 400 `只有已確認的預約才能簽到`；已經是 `ATTENDED` → 200 且 `alreadyAttended: true`。
  - 其餘呼叫 `markBookingAttendance(tx, bookingId, { attended: true, employeeId: <授課教練 id> })`。**不要傳 `coachId`**（那會套用只給教練的截止時間檢查）。它回的錯誤（未到開放時間、堂數不足等）原樣回給會員。
  - 加頻率限制：每位會員每分鐘 10 次。
- 「教練的課堂紀錄同時更新」的做法：教練端課堂頁開著 QR 時每 5 秒重新抓一次該場次的預約名單，會員掃完後名單上那一位變成已到。不另外建立 `class_records`（那是教練填寫上課內容時才有的）。
- 決策 16 說 QR「內容包含課程、教練等資訊」：權杖只帶場次 id，課程與教練名稱由點名成功的回應帶回並顯示在會員端。這樣 QR 才夠小、好掃。
- 前端：
  - `QrScanner.vue` 移到共用 UI 套件，admin-web 的入場頁改從那裡用，行為不變。
  - member-app：預約頁加「掃碼簽到」按鈕，開掃描器，成功後顯示課程、教練、時間與剩餘堂數，並重新整理預約清單。
  - coach-app：課堂頁加「顯示簽到 QR」，全螢幕顯示 QR 與倒數，關閉即停止輪詢。離線時按鈕停用。

- [ ] **Step 1: 寫失敗的測試**
  - 簽發：授課教練 200；別的教練 403；已取消的場次 400。
  - 入場權杖丟進 `verifyClassQrToken` → `INVALID_QR`；課堂權杖丟進 `verifyCheckInQrToken` → `INVALID_QR`。
  - 掃碼：正常 → 預約變 `ATTENDED`、計次合約扣一堂；再掃一次 → `alreadyAttended: true`、沒有再扣。
  - 31 秒後的權杖 → `QR_EXPIRED`；別場館的權杖 → `QR_WRONG_TENANT`；沒有預約 → 404；候補 → 400。
  - 開課前超過點名開放時間 → 400，預約不變。
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3–4: 實作後端、前端**
- [ ] **Step 5: 跑測試**（另跑 `checkin-qr`、`coach-classes`、`bookings`，與 admin-web 入場頁測試）
- [ ] **Step 6: 手動驗證**：兩支手機或一台電腦加一支手機，實際掃一次。相機權限與掃描在單元測試裡驗不到。
- [ ] **Step 7: Commit** — `Add per-class QR attendance for coaches and members (decision 16)`

---

### Task 3: 教練在 coach-app 打卡（決策 23）

**Files:**
- Create: `backend/src/services/attendance-clock.ts`、`backend/src/routes/coach-attendance.ts`
- Modify: `backend/src/routes/attendances.ts`（改呼叫抽出的函式）、`backend/src/app.ts`
- Create: coach-app `composables/useCoachAttendance.ts`
- Modify: coach-app `pages/index.vue`、`nuxt.config.ts`（兩處 `geolocation=()` 改成 `geolocation=(self)`）
- Test: `backend/tests/coach-attendance.test.ts`、`backend/tests/hr-attendance-shifts.test.ts`、`useCoachAttendance.test.ts`

**現況：** 教練帳號登不進 admin-web（`COACH_APP_REQUIRED`），coach-app 只有補打卡申請。教練目前沒有任何地方可以打卡。coach-app 的 `Permissions-Policy` 還把定位整個關掉了。

**Interfaces:**
- `clockIn(tx, input: { employeeId; branchId; ip: string | null; gps?: { latitude: number; longitude: number } })`
- `clockOut(tx, input: { employeeId; ip; gps? })`
  兩者回傳成功的出勤紀錄，或帶 `status`／`error` 的失敗。
- `GET /api/coach/attendance/today` → 目前未下班的紀錄，或 `null`
- `POST /api/coach/attendance/clock-in`，內容 `{ gps?: { latitude, longitude } }` → 201
- `POST /api/coach/attendance/clock-out`，內容 `{ gps? }` → 200

**已替你決定的事：**
- 把員工端 `POST /api/attendances` 與 `PATCH /:id`（下班那一段）裡的核心邏輯搬進 `attendance-clock.ts`：重複打卡的 409、寫入 IP 與 GPS、算工時、超過 24 小時的 400。員工端改成呼叫它，行為不得改變。店長更正出勤那一段留在原路由。
- 教練端的員工與分店直接取自教練權杖（`coach.id`、`coach.branchId`），請求內容不收 `employee_id`、`branch_id`。
- IP 用既有的 `getClientIp`。GPS 選填：拒絕權限或逾時仍可打卡（與員工端一致）。不做距離限制（決策 23 明訂）。
- coach-app：首頁最上方加一張打卡卡片。未上班顯示「上班打卡」；已上班顯示上班時間與「下班打卡」；已下班顯示當日工時。取得定位的寫法照 admin-web `composables/hr/useAttendance.ts` 的 `punchLocation`（5 秒逾時、失敗就不帶）。離線時按鈕停用並提示改用補打卡申請。

- [ ] **Step 1: 寫失敗的測試**
  - 教練上班打卡（帶 `X-Forwarded-For` 與 gps，照 `hr-attendance-shifts.test.ts` 的設定）→ 201，`location_ip`、`location_gps` 正確，`employeeId` 是教練自己。
  - 不帶 gps → 201，GPS 為空。
  - 重複上班 → 409；沒有上班紀錄就下班 → 404 或 409（照員工端現有行為）；下班後 `workHours` 有值、`checkout_gps` 正確。
  - 員工的 session 打教練端路由 → 401；教練權杖打 `/api/attendances` → 仍然不行。
  - 教練打卡後，店長在 `GET /api/attendances` 看得到這筆。
  - `hr-attendance-shifts.test.ts` 全數通過且不用改斷言。
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3–4: 實作後端（先搬邏輯並跑員工端測試）、前端**
- [ ] **Step 5: 跑測試**；手動在手機上確認定位權限提示會出現。
- [ ] **Step 6: Commit** — `Let coaches clock in and out from the coach app with IP and GPS (decision 23)`

---

### Task 4: 會員端方案目錄（決策 24）

**Files:**
- Create: `backend/src/routes/member-plans.ts`；Modify: `backend/src/app.ts`
- Modify: `backend/src/db/schema.ts`（`LEAD_SOURCE` 加 `'MEMBER_APP'`，欄位是 varchar，不需要遷移）
- Modify: admin-web `composables/useLeads.ts`、`pages/leads/[leadId].vue`（來源的型別、清單、中文標籤與徽章）
- Create: member-app `pages/plans.vue`、`composables/useMemberPlans.ts`
- Modify: member-app `pages/contracts.vue`（入口連結）
- Test: `backend/tests/member-plans.test.ts`、`useMemberPlans.test.ts`、`useLeads.test.ts`

**Interfaces:**
- `GET /api/member/plans` → `{ id, name, planType, description, durationMonths, classCounts, includesGroupClasses, price }[]`
- `POST /api/member/plans/:id/interest` → 201 `{ created: true }`，或 200 `{ created: false }`（已有未處理的同方案名單）

**已替你決定的事：**
- 清單條件：同場館、`isActive`、`branchId` 為空或等於會員的分店；依 `sort`、`price` 排序。不回傳 `code`、`allowTransfer` 等內部欄位。
- 「我有興趣」建立的名單：
  - `fullName`、`phone`、`email` 取自會員資料；`branchId` 是會員的分店。
  - `source: 'MEMBER_APP'`、`sourceDetail: '會員 App 方案目錄'`、`leadStatus: 'NEW'`。
  - `interests: [<方案名稱>]`、`notes: '會員 <會員編號> 對方案「<方案名稱>」有興趣'`。
  - 同時寫一筆 `lead_activities`（`NOTE`，內容同 `notes`，`createdBy` 為空）。
- 去重：同分店已有一筆 `source = 'MEMBER_APP'`、`leadStatus = 'NEW'`、電話相同、`interests` 含這個方案名稱的名單 → 不新增，回 200 `{ created: false }`。
- 頻率限制：每位會員每小時 5 次。
- 方案不存在、已停用、或不屬於會員的分店 → 404。
- member-app：新頁面 `/plans`，每個方案一張卡（名稱、期間或堂數、價格、說明、「我有興趣」按鈕）。送出後按鈕變成「已送出，櫃檯將與您聯絡」。不加第五個底部分頁；入口放在合約頁上方的「瀏覽方案」連結。
- 不含線上購買（決策 24、28）。

**要讓櫃檯知道的一件事：** 這種名單的對象已經是會員。名單詳情頁的「轉為會員」會因為電話已被使用而失敗。這份計畫不改轉換流程；櫃檯跟進後用既有的「標為無效」或改狀態結案。

- [ ] **Step 1: 寫失敗的測試**
  - 清單：看得到全場館方案與本分店方案；看不到他分店、停用、他場館的方案；回應沒有 `code`。
  - 表達興趣 → 名單欄位如上、有一筆活動紀錄；櫃檯的 `GET /api/leads` 看得到它。
  - 再按一次 → 200 `created: false`，名單仍是一筆；櫃檯把它改成 `CONTACTED` 後再按 → 新增第二筆。
  - 他分店的方案 → 404；沒有會員權杖 → 401。
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3–4: 實作後端、兩個前端**
- [ ] **Step 5: 跑測試**（另跑 `leads` 的既有測試與 admin-web `pages/leads`）
- [ ] **Step 6: Commit** — `Add the member plan catalogue with an interest button that creates a lead (decision 24)`
