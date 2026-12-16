# 關閉團課、開放一對一教練課 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 團課暫時關閉（保留程式與資料，一個開關可開回來）；會員與教練可以預約一對一教練課，教練在 Coach App 設定每週可預約時段並可替會員代訂（決策 19、20）。

**Architecture:** 團課用一個場館設定 `groupClassesEnabled`（預設關）擋住新預約並隱藏三個 App 的入口。教練課是獨立的模型：三張新表（每週時段、不開放日、教練課預約），不碰團課的 `class_sessions`／`bookings`。扣堂沿用計次合約與既有的合約紀錄。

**Tech Stack:** Hono + Drizzle + PostgreSQL、Nuxt 4（admin-web、member-app、coach-app）、Vitest、bun。

**Spec:** `docs/product-decisions.md`（決策 14、19、20、44、48、49、50）加上業主 2026-12-10 的四個回答（見下）。

## 業主 2026-12-10 的決定

1. 團課：**先關閉入口**，程式、資料表、既有資料都保留。
2. 教練課用**任何計次合約**扣堂，不新增方案類型。
3. **會員與教練都可以預約**；教練代訂直接成立並通知會員。
4. 教練的可預約時段是**每週固定時段**，可另外把某一天標為不開放。

Task 1 的第一步是把這四點寫進 `docs/product-decisions.md`（新的決策編號接在 52 之後）。

## 我替你補上的規則（業主沒有回答的部分）

| 項目 | 規則 | 理由 |
|---|---|---|
| 一堂多長 | 固定 60 分鐘，開始時間以 30 分鐘為單位 | 最簡單；之後要可調再加欄位 |
| 會員可以約哪位教練 | 自己分店內、有設定時段的任何在職教練 | 不依賴「指派教練」功能 |
| 教練可以替誰代訂 | 只有被指派給自己的學員 | 教練端本來就只看得到被指派的學員。**所以代訂依賴 A 批 Task 2（指派教練）** |
| 最早可預約、取消期限、未到扣堂、點名時段 | 全部沿用現有的預約設定（`advanceBookingDays`、`cancelBeforeHours`、`deductNoShow`、`attendanceOpenMinutes`、`attendanceCloseHours`） | 不新增設定 |
| 何時扣堂 | 教練點名「已到」時扣一堂（決策 14）；「未到」依 `deductNoShow` | 與團課一致 |
| 堂數保留 | 預約時必須有「剩餘堂數 − 已預約未上課的堂數 ≥ 1」，已預約的包含既有的團課預約與教練課預約 | 與團課一致（決策 48） |
| 用哪份合約 | 會員或教練可指定；沒指定就用涵蓋該日期、最早到期的有效計次合約 | 決策 48 |

## Global Constraints

- 套件管理一律用 bun；commit 與 PR 不加任何 Claude 署名。
- 每個 Task 一個 PR，先寫失敗的測試並確認它失敗，再實作。
- 遷移檔手寫、可重複執行，編號用當下最大號加一；同一個 commit 更新 `drizzle/schema/init.sql`。
- 日期與時間以台北時間判斷（`utils/report-dates.ts`）。
- 不刪除任何團課的程式、資料表或測試。
- 稽核紀錄若已上線：三張新表要加進 `AUDITED_TABLES`。
- 前端依 `docs/UIUX-DESIGN-SYSTEM.md`；資料抓取照各 App 既有的 composable 寫法。

## Review Focus

1. 團課關閉時，**既有的已確認團課預約**仍可被點名、取消與自動結課，堂數照常退扣。
2. 兩個人同時約同一位教練的同一個時段 → 只有一個成功。
3. 會員剩 1 堂且已有 1 筆未上課的預約（團課或教練課）→ 不能再約。
4. 合約全額退款後，該合約未來的教練課預約也被取消（決策 44）。
5. 教練把某天標為不開放時，那天已成立的預約不受影響，只是不能再約新的。

---

### Task 1: 關閉團課入口

**Files:**
- Modify: `docs/product-decisions.md`
- Modify: `backend/src/services/system-settings.ts`（`bookingSettings.groupClassesEnabled`）
- Modify: `backend/src/services/booking.ts`（`createBooking`、候補遞補）
- Modify: `backend/src/routes/member-classes.ts`、`member-profile.ts`、`coach-profile.ts`
- Modify: admin-web `layouts/default.vue`、`utils/staff-navigation.ts`、`pages/admin/settings/index.vue`
- Modify: member-app `layouts/default.vue`、`pages/bookings.vue`；coach-app `layouts/default.vue`
- Test: `backend/tests/group-classes-switch.test.ts`、三個 App 的導覽測試

**Interfaces（Task 4–6 依賴）:**
- `bookingSettings.groupClassesEnabled: boolean`，預設 `false`。
- `GET /api/member/profile` 與 `GET /api/coach/profile` 的回應各多一個 `group_classes_enabled`（教練端已有從場館設定帶出 `password_min_length` 的先例，照那個寫法）。admin-web 從既有的 `GET /api/tenant` 讀 `settings.system.bookingSettings.groupClassesEnabled`。

**已替你決定的事：**
- **預設是關**，所以部署後所有場館的團課立刻關閉，包含測試用的固定資料。既有的團課測試要在各自的 setup 把開關打開（在 `tests/helpers.ts` 的場館固定資料裡設成 `true` 最省事），不要改測試內容。
- 關閉時後端的行為：
  - `createBooking` 一律回失敗，代碼 `GROUP_CLASSES_DISABLED`，訊息 `團課目前未開放`（會員端、櫃檯端都一樣）。
  - 候補不再遞補。
  - `GET /api/member/classes/sessions` 回空清單。
  - **不擋**：取消預約、教練與櫃檯點名、自動結課排程、退款時取消預約。既有預約要能正常走完。
- 關閉時前端的行為：
  - admin-web：選單隱藏「課程」群組；`canOpenStaffPage` 對 `/classes` 回 false（需要把開關傳進去，或在 `middleware/auth.ts` 另外判斷，擇一）。
  - member-app：底部「預約」分頁保留，Task 5 會把它換成教練課；這個 Task 先讓團課的場次清單區塊在關閉時不顯示，既有的團課預約仍列在「我的預約」並可取消。
  - coach-app：隱藏「課程管理」。「週行事曆」保留（Task 6 會顯示教練課）。
- 系統設定頁「預約與點名」分組加一個開關「開放團課」。這就是之後開回來的方法。

- [ ] **Step 1: 把四個決定寫進 `docs/product-decisions.md`**
- [ ] **Step 2: 寫失敗的測試**
  - 預設值是 `false`；`validateSystemPatch` 接受 `{ bookingSettings: { groupClassesEnabled: true } }`。
  - 關閉時：會員預約 → 失敗且代碼正確；場次清單為空。
  - 關閉時：對一筆既有的 `CONFIRMED` 預約，會員取消成功、教練點名成功、`closeOverdueClasses` 正常結課。
  - 開啟時：既有的預約測試照常通過。
  - 兩個 profile 端點回傳正確的布林值。
- [ ] **Step 3: 確認失敗、實作後端**
- [ ] **Step 4: 實作三個前端**（各一個測試：關閉時看不到入口，開啟時看得到）
- [ ] **Step 5: 跑完整後端與前端測試**
- [ ] **Step 6: Commit** — `Close group classes behind a per-gym switch, off by default`

---

### Task 2: 教練課的資料表

**Files:**
- Modify: `backend/src/db/schema.ts`
- Create: `drizzle/migrations/00NN_personal_training.sql`；Modify: `drizzle/schema/init.sql`
- Test: `backend/tests/pt-schema.test.ts`

**Interfaces:**

```ts
export const PT_STATUS = ['BOOKED', 'COMPLETED', 'NO_SHOW', 'CANCELLED'] as const;

coachAvailability      // coach_availability
  id, tenantId, coachId → employees (cascade), dayOfWeek int (0 = 星期日), startTime time, endTime time, createdAt
  unique (coachId, dayOfWeek, startTime)

coachTimeOff           // coach_time_off
  id, tenantId, coachId → employees (cascade), offDate date, createdAt
  unique (coachId, offDate)

ptSessions             // pt_sessions
  id, tenantId, branchId → branches, coachId → employees, memberId → members (cascade),
  contractId → contracts, sessionDate date, startTime time, endTime time,
  status varchar(20) default 'BOOKED', bookedBy varchar(10) ('MEMBER' | 'COACH'),
  countDeducted boolean default false, attendedAt, cancelledAt, cancelReason text,
  cancelledByType varchar(10) ('MEMBER' | 'COACH' | 'STAFF' | 'SYSTEM'), notes text,
  createdAt, updatedAt
  index (coachId, sessionDate), index (memberId, sessionDate), index (contractId)
  unique (coachId, sessionDate, startTime) WHERE status = 'BOOKED'
```

**已替你決定的事：**
- 重疊的防護不靠資料庫的排除限制（那需要額外的擴充套件）：預約時先鎖住教練的員工列，再查重疊（Task 3）。上面的部分唯一索引只是最後一道防線。
- `contractId` 不設連動刪除。

- [ ] **Step 1: 寫失敗的測試**：三張表存在；同教練同時段兩筆 `BOOKED` 被唯一索引擋下；其中一筆 `CANCELLED` 時可以再新增。
- [ ] **Step 2–3: 確認失敗、實作**；`bun run db:push` 連跑兩次第二次無變更。
- [ ] **Step 4: Commit** — `Add personal training tables: weekly availability, days off and sessions`

---

### Task 3: 教練課的核心服務

**Files:**
- Create: `backend/src/services/personal-training.ts`
- Modify: `backend/src/services/booking.ts`（`reservedClassCounts` 把教練課的 `BOOKED` 算進去；`prepareRefundBookings`／`cancelRefundBookings` 一併取消教練課）
- Test: `backend/tests/personal-training.test.ts`、`backend/tests/refund-bookings-real-db.test.ts`

**Interfaces（Task 4–6 的路由只呼叫這些）:**

```ts
openSlots(tx, input: { tenantId; coachId; from: string; to: string; now?: Date })
  : Promise<{ date: string; startTime: string }[]>

bookPtSession(tx, input: { tenantId; coachId; memberId; sessionDate; startTime;
  contractId?: string; bookedBy: 'MEMBER' | 'COACH'; now?: Date })
  : Promise<{ ok: true; session } | { ok: false; status: number; code: string; error: string }>

cancelPtSession(tx, sessionId, input: { by: 'MEMBER' | 'COACH' | 'STAFF' | 'SYSTEM';
  actorId?: string; reason?: string; enforceDeadline: boolean; now?: Date })

markPtAttendance(tx, sessionId, input: { attended: boolean; coachId: string; now?: Date })
```

**規則：**
- `openSlots`：把每週時段展開成 30 分鐘一格的開始時間（最後一格的開始時間加 60 分鐘不可超過時段結束）；去掉不開放日、已過的時間、超過 `advanceBookingDays` 的日期，以及與該教練既有 `BOOKED` 教練課重疊的格子。
- `bookPtSession`，依序檢查，各有代碼與中文訊息：
  1. 教練在職、有教練職稱、同場館 → `INVALID_COACH`
  2. 會員 `ACTIVE`、同場館 → `MEMBER_INACTIVE`
  3. 該時段在 `openSlots` 內 → `SLOT_UNAVAILABLE`（`該時段無法預約`）
  4. 鎖住教練的員工列後再查一次重疊 → `SLOT_TAKEN`（409）
  5. 會員自己同時段已有 `BOOKED` 教練課 → `MEMBER_OVERLAP`（409）
  6. 合約：指定的合約必須屬於會員、`ACTIVE`、計次、涵蓋該日期；沒指定就選最早到期的。沒有可用的 → `NO_VALID_CONTRACT`
  7. 鎖住合約後，`remainingCounts − reservedClassCounts ≥ 1` → 否則 `NO_CREDITS`（`剩餘堂數不足`）
  - 成立後新增通知：一律通知會員（`pt_booked`，代訂時訊息註明由教練安排）；會員自己約的另外通知教練。教練通知寫入的欄位照 `coach-notifications.ts` 讀取的方式。
- `cancelPtSession`：只能取消 `BOOKED`。`enforceDeadline` 為真且距離開始不足 `cancelBeforeHours` → 400 `已超過可取消的時間`。會員取消帶 `enforceDeadline: true`，教練與員工為 false。取消不扣堂。通知另一方。
- `markPtAttendance`：只有該堂的教練可以；時間必須在 `attendanceOpenMinutes` 之前到課後 `attendanceCloseHours` 之內。
  - 已到 → `COMPLETED`、扣一堂、寫合約紀錄（`CLASS_USED`，原因 `教練課點名 - <id>`）。合約已失效或堂數為 0 → 400 `CHARGE_UNAVAILABLE`，狀態不變。
  - 未到 → `NO_SHOW`；`deductNoShow` 為真時同樣扣堂（原因 `教練課未到扣堂 - <id>`）。
  - 已點過名的可以更正一次方向（已到改未到會退堂，寫 `CLASS_REFUND`）。
- 退款（決策 44）：`cancelRefundBookings` 取消該合約未來的 `BOOKED` 教練課，`cancelledByType: 'SYSTEM'`，並通知會員與教練。

- [ ] **Step 1: 寫失敗的測試**（每條規則一個案例；另外）
  - 兩個並行的 `bookPtSession` 搶同一格 → 一個成功一個 `SLOT_TAKEN`。
  - 剩 1 堂、已有 1 筆團課 `CONFIRMED` 預約 → `NO_CREDITS`。
  - 不開放日當天既有的預約仍在，`openSlots` 那天沒有任何格子。
  - 全額退款後未來的教練課變 `CANCELLED`，過去已完成的不變。
- [ ] **Step 2–3: 確認失敗、實作**
- [ ] **Step 4: 跑測試**（另跑 `bookings`、`booking-group-plans`、`contracts`、`payment-routes`）
- [ ] **Step 5: Commit** — `Add personal training booking, cancellation and attendance rules`

---

### Task 4: 教練端 API 與 Coach App（決策 19、20）

**Files:**
- Create: `backend/src/routes/coach-pt.ts`；Modify: `backend/src/app.ts`
- Create: `backend/src/cron/pt-attendance.ts`；Modify: `backend/src/cron/index.ts`
- Create: coach-app `pages/availability.vue`、`composables/useCoachPt.ts`
- Modify: coach-app `pages/schedule/index.vue`、`pages/students/[id].vue`、`pages/account/index.vue`（入口）
- Test: `backend/tests/coach-pt.test.ts`、`useCoachPt.test.ts`

**Interfaces:**
- `GET /api/coach/pt/availability` → `{ weekly: { dayOfWeek, startTime, endTime }[], timeOff: string[] }`
- `PUT /api/coach/pt/availability`，內容 `{ weekly: […] }`，整份取代
- `POST /api/coach/pt/time-off` `{ date }`；`DELETE /api/coach/pt/time-off/:date`
- `GET /api/coach/pt/sessions?from&to`
- `POST /api/coach/pt/sessions` `{ memberId, sessionDate, startTime, contractId? }`（代訂）
- `POST /api/coach/pt/sessions/:id/attendance` `{ attended }`
- `POST /api/coach/pt/sessions/:id/cancel` `{ reason }`

**已替你決定的事：**
- 每週時段的驗證：`HH:MM`、以 30 分鐘為單位、`endTime` 至少晚於 `startTime` 60 分鐘、同一天的時段不可重疊。
- 代訂：`memberId` 必須是目前指派給這位教練的學員（`coach_member_assignments` 且 `unassignedAt` 為空），否則 404。
- 自動結課：新排程每 10 分鐘跑一次，把超過「結束時間 + `attendanceCloseHours`」仍是 `BOOKED` 的教練課以「未到」處理（呼叫同一套規則；扣不到堂時仍標成 `NO_SHOW` 並寫一筆警告紀錄，比照 `class-attendance.ts`）。
- Coach App：
  - `availability` 頁：一週七天，每天可加多段時間；下方是不開放日清單與新增。入口放在帳號頁。
  - 週行事曆：顯示教練課（會員姓名、時間、狀態）。點開可以點名（已到／未到）或取消。
  - 學員詳情頁：加「安排教練課」，選日期後列出該日可約的格子，選一格送出。

- [ ] **Step 1: 寫失敗的測試**
  - 設定時段後 `GET` 讀回相同內容；重疊或非 30 分鐘單位的時段 400。
  - 代訂成功後會員端通知多一筆、會員的堂數未變；替非指派的會員代訂 404。
  - 點名已到 → 扣一堂；別的教練點名 → 403 或 404。
  - 排程：過期未點名的變 `NO_SHOW`。
  - 員工 session 打這些路由 → 401。
- [ ] **Step 2–4: 確認失敗、實作後端、實作前端**
- [ ] **Step 5: Commit** — `Let coaches set weekly availability and book, mark and cancel personal training`

---

### Task 5: 會員端 API 與 Member App

**Files:**
- Create: `backend/src/routes/member-pt.ts`；Modify: `backend/src/app.ts`
- Create: member-app `composables/useMemberPt.ts`
- Modify: member-app `pages/bookings.vue`
- Test: `backend/tests/member-pt.test.ts`、`useMemberPt.test.ts`

**Interfaces:**
- `GET /api/member/pt/coaches` → 本分店有設定時段的在職教練 `{ id, name }[]`
- `GET /api/member/pt/coaches/:coachId/slots?from&to`（最多 14 天）
- `GET /api/member/pt/sessions`（未來與最近 30 天）
- `POST /api/member/pt/sessions` `{ coachId, sessionDate, startTime, contractId? }`
- `POST /api/member/pt/sessions/:id/cancel`

**已替你決定的事：**
- 頻率限制：建立預約每位會員每分鐘 10 次。
- 預約頁改成：上方「預約教練課」（選教練 → 選日期 → 選時段 → 選合約或自動 → 確認），下方「我的預約」把教練課與既有的團課預約合在一個清單，各自標示類型。團課的場次區塊只在 `group_classes_enabled` 為真時顯示。
- 沒有可用的計次合約時，預約區塊顯示 `需要有效的計次合約才能預約教練課`，不顯示選時段的步驟。
- 取消按鈕在超過取消期限後停用並顯示原因。

- [ ] **Step 1: 寫失敗的測試**：教練清單只含本分店且有時段的教練；時段清單與 `openSlots` 一致；預約成功、重複預約同一格 409、堂數不足 400；取消成功、超過期限 400；看不到也取消不了別人的預約（404）。
- [ ] **Step 2–4: 確認失敗、實作後端、實作前端**
- [ ] **Step 5: Commit** — `Let members book and cancel personal training in the member app`

---

### Task 6: 後台查看與取消

**Files:**
- Create: `backend/src/routes/pt-sessions.ts`；Modify: `backend/src/app.ts`、`backend/src/middleware/staff-permissions.ts`
- Create: admin-web `pages/pt/index.vue`、`composables/usePtSessions.ts`
- Modify: admin-web `layouts/default.vue`、`utils/staff-navigation.ts`
- Test: `backend/tests/pt-sessions.test.ts`、頁面測試、`staff-navigation.test.ts`

**Interfaces:**
- `GET /api/pt-sessions?from&to&coachId&memberId&status&branchId&page&limit`
- `POST /api/pt-sessions/:id/cancel` `{ reason }`

**已替你決定的事：**
- 查看：櫃檯、副店長、店長、admin（`pt-sessions` 加進 `frontDesk` 與副店長的資源清單），範圍用 `getStaffBranchIds`。
- 取消：只有店長以上（`requireRole('admin', 'manager')`），不受取消期限限制。
- 後台**不提供**建立教練課與點名；那是會員與教練的事。
- 頁面 `/pt`「教練課」，選單放在原本「課程」的位置。`staff-navigation` 加 `'/pt': { roles: operational, reads: ['branches'] }`。

- [ ] **Step 1: 寫失敗的測試**：清單的範圍與篩選；行銷 403；櫃檯可看不可取消；店長取消後會員與教練各有通知。
- [ ] **Step 2–4: 確認失敗、實作**
- [ ] **Step 5: Commit** — `Add the personal training list and manager cancellation to the back office`

---

## 順序與相依

1 → 2 → 3 → 4、5、6（後三個可平行）。教練代訂（Task 4 的一部分）需要先有「指派教練」（A 批 Task 2），否則沒有學員可選；其餘不受影響。

## 因為這個決定而暫停的項目

- B 批 Task 1「場次產生」（決策 18）與 Task 2「課堂專屬 QR」（決策 16）：都是團課功能，團課關閉期間不做。
- 小缺陷與 A 批裡碰到團課的部分（關閉團課後仍可點名、會員端不列已開始的課）已經合併，保留不動。
