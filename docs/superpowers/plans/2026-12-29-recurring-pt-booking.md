# 固定時段重複預約實作計畫

> **給實作者：** 依任務順序逐項完成，用核取方塊記錄進度。本批由業主實作、Claude 稽核。若改由 agent 執行，須使用 superpowers:subagent-driven-development 或 superpowers:executing-plans。

**目標：** 教練能一次替學員排好多週的同一時段，教練與店長能一次取消「這堂與之後的同一時段」；堂數用完或排滿的學員，續約後能接著排課。

**做法：** 一次建立多筆現有的 `pt_sessions`，每堂仍各自點名與扣堂。預覽就是真的執行一次再回復交易。通知改為每位收件人只收一則。

**技術：** Hono、Drizzle、PostgreSQL 17、Vitest、Nuxt 4、Playwright。**資料庫結構不變，不加套件。**

**依據：** [設計文件](../specs/2026-12-29-recurring-pt-booking-design.md)（已定稿）。規則、文字與驗收情境以它為準，本計畫不重抄。

## 全域限制

- **等加密補強合併後**，才從最新的 main 建立 `feat/recurring-pt`。兩者都會改 `coach-students.ts`。
- 教練範圍 182 天；一次 2 到 24 個日期，同一個星期幾、不重複；每堂 60 分鐘。
- 日期一律用臺北時間的 `localToday()`、`addDays()`，星期幾用 `new Date(date).getUTCDay()`。
- 會員自行預約的行為完全不變。
- 鎖定順序固定為：會員預約 → 教練 → 教練課（依 id）→ 合約（到期日由晚到早）。
- UI 文字用繁體中文，樣式依 `docs/UIUX-DESIGN-SYSTEM.md`，對話框用現有的 `packages/ui` `AppModal`。
- 提交時逐一指定檔案，不用 `git add .`。不加 Claude 署名。

## 本批不做

會員自排固定時段、後台代排、隔週或每月、整組改時間、系列編號、暫停期間的團課。已續約的舊合約仍會發到期提醒，這是現況，本批不改。

## 最容易出錯的情況

| 情況 | 正確行為 | 測試在 |
|---|---|---|
| 預覽 | 預約、通知、稽核紀錄都是 0 筆新增 | 任務 1、2、3 |
| 跨兩份合約排課，同時有候補遞補或退款 | 先鎖齊合約，不發生死鎖 | 任務 1 |
| 教練取消勾選一天，空出一個堂數 | 原本「剩餘堂數不足」的日期重新判斷後變成可排 | 任務 6 |
| 店長取消，之後的課有幾堂在他店 | 他店的不取消，回應與畫面也不出現 | 任務 2 |
| 選定的課已開始，又選「之後的同一時段」 | 400，沒有取消任何一堂 | 任務 2 |
| 堂數沒有用完但已排滿，按續約 | 從最後一堂的隔天起算，不必等到期 | 任務 4 |
| 暫停當天，稍早的課正在上 | 不取消，仍可點名扣堂 | 任務 3 |

---

### 任務 1：後端一次排多週

**檔案**
- 新增：`backend/src/services/preview.ts`、`backend/tests/pt-recurring.test.ts`
- 修改：`backend/src/services/personal-training.ts`、`backend/src/routes/coach-pt.ts`、`backend/src/routes/coach-students.ts`
- 測試：`backend/tests/personal-training.test.ts`、`backend/tests/coach-pt.test.ts`、`backend/tests/coach-students.test.ts`

**產出的介面**（後續任務會用到）

```ts
// services/preview.ts：preview 為 true 時，執行完丟出內部錯誤讓交易回復，再把結果傳回
export function runPreviewable<T>(preview: boolean, run: (tx: DbTransaction) => Promise<T>): Promise<T>

// services/personal-training.ts
export const COACH_PT_HORIZON_DAYS = 182
export type PtSkip = { date: string; code: string; error: string }
export function bookRecurringPt(tx: DbTransaction, input: { tenantId: string; coachId: string; memberId: string;
  startTime: string; dates: string[]; branchId?: string; contractId?: string; now?: Date }):
  Promise<{ ok: true; created: Session[]; skipped: PtSkip[] } | Failure>
// 每位會員一則、每位教練一則；只有一堂時沿用現在的文字
export function notifyPtGroup(tx: DbTransaction, sessions: Session[],
  type: 'pt_booked' | 'pt_cancelled' | 'pt_schedule_changed', to: { member: boolean; coach: boolean }, reason?: string): Promise<void>
```

`bookPtSession`、`cancelPtSession` 各加選用的 `notify?: boolean`，預設 `true`。`openSlots` 加選用的 `horizonDays?: number`。

**實作要點**
- `availableStarts` 有 `horizonDays` 時只比日期，略過「距今幾毫秒」的上限判斷；仍排除已過去的時間。`bookPtSession` 依 `bookedBy === 'COACH'` 傳入 182。
- `bookRecurringPt` 順序：`lockMemberBookings` → `lockCoach` → 查出該會員全部 `ACTIVE` 計次合約的 id，交給現有的 `lockBookingContracts` → 日期由近到遠，逐日呼叫 `bookPtSession({ notify: false })` → 最後 `notifyPtGroup` 一次。
- `lockBookingContracts` 目前在 `booking.ts`，而 `booking.ts` 已引用 `personal-training.ts`。把它移到 `booking-reservations.ts`，並從 `booking.ts` 重新匯出，避免循環引用。
- 呼叫前先查同教練、同學員、同日期、同開始時間、狀態不是 `CANCELLED` 的課，有就跳過，代碼 `ALREADY_BOOKED`。
- 代碼 `NOT_FOUND`、`MEMBER_INACTIVE`、`INVALID_COACH`、`INVALID_BRANCH` 整批失敗，其餘跳過。跳過的文字依設計第 4.2 節。
- 路由放在 `/sessions/:id/...` 之前。日期早於今天或晚於今天起第 182 天回 400。預覽回 200，建立回 201，全部跳過回 409 並附 `data`。
- 學員明細的 `reserved_counts` 用現有的 `reservedClassCountsQuery(db, contracts.id)`，寫法參考 `member-contracts.ts:53`。

- [ ] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 設定 14 天，教練排 10 週 | 201，`created` 10 筆、`skipped` 空；會員的 `GET /api/member/pt/sessions` 也有 10 筆 |
| 會員自行約第 15 天 | 400 `SLOT_UNAVAILABLE` |
| 教練單堂代訂第 182 天、第 183 天 | 成立；`SLOT_UNAVAILABLE` |
| 剩 4 堂、已排 1 堂，再排 6 週 | 建立最早 3 天，其餘 3 天 `NO_CREDITS` |
| 10 週中一天不開放、一天有團課、一天被別的學員約走 | 建立 7 堂，三天代碼依序為 `SLOT_UNAVAILABLE`、`SLOT_TAKEN`、`SLOT_TAKEN` |
| 學員某天同時段有另一位教練的課 | `MEMBER_OVERLAP` |
| 第一份合約第 5 週到期、第二份接續 | 每堂的 `contractId` 是涵蓋當天的那份 |
| 同一請求送兩次 | 第二次 409，全部 `ALREADY_BOOKED`，總筆數不變 |
| 預覽後立刻確認 | 兩次的日期與代碼相同；預覽後 `pt_sessions`、`notifications`、`audit_logs` 筆數都不變 |
| 預覽後，其中一天被約走 | 該天 `SLOT_TAKEN`，其餘成立 |
| 排 10 堂 | 會員只有 1 則通知，文字含「每週二 19:00」格式與「共 10 堂」；教練 0 則 |
| 未指派、停權、分店不可授課 | 404、400、400，沒有寫入 |
| 1 個、25 個、重複、不同星期幾、昨天、第 183 天 | 都是 400 |
| 兩位教練同時替同一學員排同時段（`Promise.all`） | 兩個請求都正常結束，每天只有一堂 |
| `whileUncommitted` 持有**較晚到期**的合約時送出排課 | 等待期間，持有者對**較早到期**的合約下 `FOR NO KEY UPDATE NOWAIT` 會成功；放開後排課成立 |
| `whileUncommitted` 中把合約改為 `CANCELLED` | 放開後全部 `NO_VALID_CONTRACT`，沒有新預約 |
| 學員明細 | 已排 2 堂時 `reserved_counts` 為 2 |

- [ ] **步驟 2：確認失敗**　`cd backend && bunx vitest run tests/pt-recurring.test.ts`，預期 404 或找不到匯出。
- [ ] **步驟 3：依介面與要點實作。**
- [ ] **步驟 4：確認通過**　`bunx vitest run tests/pt-recurring.test.ts tests/personal-training.test.ts tests/coach-pt.test.ts tests/member-pt.test.ts tests/pt-conflicts.test.ts tests/coach-students.test.ts && bun run lint && bun run typecheck && bun run typecheck:tests`
- [ ] **步驟 5：提交**　`feat(pt): book the same weekly slot for several weeks`

---

### 任務 2：後端取消「這堂與之後的同一時段」

**檔案**
- 修改：`backend/src/services/personal-training.ts`、`backend/src/routes/coach-pt.ts`、`backend/src/routes/pt-sessions.ts`
- 測試：`backend/tests/pt-recurring.test.ts`、`backend/tests/pt-sessions.test.ts`

**產出的介面**

```ts
export function cancelPtSessions(tx: DbTransaction, sessionId: string, input: { by: 'COACH' | 'STAFF'; actorId?: string;
  branchIds?: string[]; reason?: string; following: boolean; now?: Date }): Promise<{ ok: true; session: Session; sessions: Session[] } | Failure>
```

兩個取消路由的 body 加上 `following`、`preview`（預設 `false`）。回應為 `data: { ...session, dates: string[] }`，`dates` 由近到遠。

**實作要點**
- 先不加鎖讀出選定的課，再 `lockMemberBookings`，再依 `id` 順序一次鎖定所有符合的課，鎖到後重新檢查狀態。**不可先鎖選定的那堂**，否則兩個人同時取消會互卡。
- 符合條件：同場館、同教練、同學員、同開始時間、日期相差 7 的倍數且不早於選定的課、`BOOKED`、尚未開始；店長再加上 `branchIds`。
- `following` 且選定的課已開始：400，代碼 `SESSION_STARTED`，文字「這堂課已開始，請從下一堂取消之後的同一時段」。
- 逐堂呼叫 `cancelPtSession({ notify: false })`，最後通知一次。教練取消只通知會員，店長取消兩邊都通知。

- [ ] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 10 堂中前 3 堂已完成，取消第 4 堂與之後 | 只有 7 堂 `CANCELLED`；前 3 堂與剩餘堂數不變；會員 1 則通知 |
| 不帶 `following` | 只取消一堂，通知文字與現在相同 |
| 學員同一天另有 20:00 的課，另一天也有 19:00 的課 | 都不受影響 |
| 直接寫進資料庫、開始時間相同的舊預約 | 一起取消 |
| 店長取消，其中 2 堂在他店 | 他店 2 堂仍 `BOOKED`，`dates` 不含那兩天 |
| 他店店長、櫃檯角色 | 404、403 |
| 別的教練 | 404 |
| 選定的課已開始 | 400 `SESSION_STARTED`，沒有取消 |
| 預覽 | `dates` 與確認時相同；三張表都沒有變動 |
| 店長取消 6 堂 | 會員 1 則；教練 1 則，開頭是學員姓名 |
| 兩個請求同時取消第 1 堂與第 3 堂之後 | 都正常結束，沒有 500 |

- [ ] **步驟 2：確認失敗**　`bunx vitest run tests/pt-recurring.test.ts tests/pt-sessions.test.ts`
- [ ] **步驟 3：實作。**
- [ ] **步驟 4：確認通過**　同任務 1 的指令，加上 `tests/pt-sessions.test.ts`。
- [ ] **步驟 5：提交**　`feat(pt): cancel a lesson and the later ones in the same slot`

> **第一次稽核：** 推送分支，先交給 Claude，再做任務 3。

---

### 任務 3：通知彙整與合約暫停

**檔案**
- 修改：`backend/src/services/personal-training.ts`、`backend/src/services/booking.ts`、`backend/src/routes/contracts.ts`（暫停約 584 行、轉讓約 1047 行）
- 測試：`backend/tests/pt-conflicts.test.ts`、`backend/tests/contracts-lifecycle-real-db.test.ts`、`backend/tests/pt-recurring.test.ts`

**產出的介面**

```ts
// services/booking.ts：取消該合約尚未開始、日期早於 before 的教練課，回傳被取消的日期，通知一次
export function cancelPausedPt(tx: DbTransaction, input: { tenantId: string; memberId: string; contractId: string; before: string }): Promise<string[]>
```

暫停路由的 body 加上 `preview`（預設 `false`），回應的合約加上 `cancelledPtDates: string[]`。

**實作要點**
- `notifyPtScheduleChanged` 改用 `notifyPtGroup`，回傳值仍是受影響堂數。
- `cancelContractBookings` 與轉讓的迴圈改為 `notify: false`，結束後各通知一次。到期排程是每份合約一則。
- 暫停的交易開頭改呼叫 `prepareContractBookings`，再照原本鎖合約、檢查與更新，成功後呼叫 `cancelPausedPt({ before: data.endDate })`，原因為「合約暫停」。
- 暫停的預覽要走相同檢查，錯誤訊息與正式暫停一致。

- [ ] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 刪除週二時段，三位學員共 25 堂 | 會員各 1 則、教練 1 則，25 堂仍 `BOOKED`，`affectedSessions` 為 25 |
| 只影響一堂 | 文字與現在完全相同（既有測試不改） |
| 合約有 6 堂教練課，分別終止、全額退款、轉讓、到期 | 每次都是會員 1 則、教練 1 則 |
| 暫停 30 天，期間 4 堂、恢復日當天 1 堂、之後 1 堂 | 只取消前 4 堂，`cancelledPtDates` 為那 4 天 |
| 同一學員另一份合約的課 | 不變 |
| 今天稍早已開始、尚未點名的課 | 仍 `BOOKED`，之後點名出席成功並扣堂 |
| 登記過去的暫停期間，結束日不晚於今天 | 不取消任何課 |
| 暫停的預覽 | 合約仍 `ACTIVE`、到期日不變、沒有新的異動紀錄與通知 |
| 不可暫停的方案送預覽 | 400「此方案不允許暫停」 |
| `whileUncommitted` 中暫停，同時教練排課 | 放開後全部 `NO_VALID_CONTRACT` |

- [ ] **步驟 2：確認失敗，再實作。**
- [ ] **步驟 3：確認通過**　`bunx vitest run tests/pt-conflicts.test.ts tests/pt-recurring.test.ts tests/contracts tests/payment tests/refund-bookings-real-db.test.ts tests/cron-real-db.test.ts tests/booking-in-progress.test.ts tests/revert-contracts.test.ts`，再跑 lint 與兩個 typecheck。
- [ ] **步驟 4：提交**　`feat(pt): send one notice per operation and clear lessons on pause`

---

### 任務 4：堂數用完或排滿時，續約不必等舊合約到期

**為什麼在這一批：** 排課畫面會提示「續約生效後可再排」，但現在續約固定從舊合約到期日隔天開始，教練仍然排不進去。匯入的舊套票有 3 個月寬限期，等待會更久。

**起始日規則（修訂決策 3，業主 2026-12-29 核可）**

| 舊合約 | 續約起始日 |
|---|---|
| 已到期 | 今天（不變） |
| 期間制，或計次制還有未預約的堂數 | 到期日隔天（不變） |
| 計次制，剩 0 堂 | **今天** |
| 計次制，剩餘堂數已全部排滿 | **最後一堂已排課程的隔天**；不早於今天，不晚於到期日隔天 |

第四列不從今天起算，否則舊堂數還在上，新合約的效期就開始消耗。教練課只要求合約涵蓋上課日，所以新合約一生效，教練就能接著往後排；團課要等到起始日才能預約。

**檔案**
- 修改：`backend/src/services/booking-reservations.ts`、`backend/src/routes/contracts.ts`（續約約 1163 行、明細 `GET /:id`）、`frontend/apps/admin-web/app/composables/useContracts.ts`、`frontend/apps/admin-web/app/pages/contracts/[contractId].vue`
- 測試：`backend/tests/contracts-transfer-renew-signature-real-db.test.ts`、`backend/tests/pt-recurring.test.ts`、`useContracts.test.ts`、`pages/contracts/[contractId].test.ts`

**產出的介面**

```ts
// booking-reservations.ts：計入範圍與 reservedClassCounts 相同（教練課 BOOKED、團課 CONFIRMED 且場次未取消）
export function lastReservedDate(tx: Pick<DbTransaction, 'select'>, contractId: string): Promise<string | null>
// contracts.ts 檔內函式，明細與續約共用
renewalStartDate(tx, contract: { id: string; status: string; endDate: string; remainingCounts: number | null; planType: string }): Promise<string>
```

合約明細加上 `renewalStartDate: string | null`，只有可續約的狀態才有值。後台確認視窗改用這個值，並**刪除前端自己計算的 `renewStartDate`**，否則畫面會顯示舊規則的日期。

**實作要點**
- 續約在 `lockContract` 之後才計算，才能算到剛完成的預約。預約流程會鎖同一份合約，不需另外加鎖。
- 舊合約的狀態、到期日、堂數與已排的課都不變。價格、草稿、簽名、啟用與 409 重複草稿的規則也不變。

- [ ] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 剩 0 堂、到期日在 3 個月後 | 起始日為今天；舊合約整列不變 |
| 剩 2 堂，沒有預約；剩 2 堂，只排 1 堂 | 都是到期日隔天 |
| 剩 2 堂，已排 1 堂教練課與 1 堂較晚的團課 | 團課日期的隔天 |
| 最後一堂就在到期日當天 | 到期日隔天 |
| 已排的課昨天上完、尚未點名 | 今天，不會是過去的日期 |
| 候補中的團課、已取消場次的預約 | 不計入已排滿 |
| 期間制未到期、已到期的合約 | 既有測試不改就通過 |
| 同一天按兩次續約 | 409 並附上原草稿 |
| `whileUncommitted` 中排掉最後一堂，同時續約 | 起始日為那堂課的隔天 |
| 明細的 `renewalStartDate` | 與接著續約得到的起始日相同；草稿、暫停中為 `null` |
| 剩 4 堂，教練排 6 週，續約並啟用，再排同一時段 6 週 | 第一次建立 4 堂；第二次前 4 天為 `ALREADY_BOOKED`，其餘 2 堂記在新合約 |
| 續約草稿尚未啟用就再排 | 仍為 `NO_CREDITS`，沒有新預約 |
| 後台確認視窗 | 顯示後端給的日期 |

- [ ] **步驟 2：確認失敗，再實作。**
- [ ] **步驟 3：確認通過**　後端 `bunx vitest run tests/contracts tests/pt-recurring.test.ts tests/revert-contracts.test.ts`，前端 `bunx vitest run apps/admin-web`，再跑兩邊的 lint 與型別檢查。
- [ ] **步驟 4：提交**　`feat(contracts): start a renewal once the old credits are used or booked`

---

### 任務 5：操作紀錄還原

**檔案**
- 修改：`backend/src/services/revert/bookings.ts`、`backend/src/services/revert/contracts.ts`
- 測試：`backend/tests/revert-bookings.test.ts`、`backend/tests/revert-contracts.test.ts`

**實作要點**
- `undoPtBooking` 由單筆改為該次建立的全部課，並加上 `'POST /api/coach/pt/sessions/recurring'`。先 `lockMemberBookings`，再依 id 鎖定。已取消的略過；全部都已取消就拒絕；任何一堂已點名或已開始就整批拒絕，多堂時提示「請改用「取消這堂與之後的同一時段」」。
- `undoPtCancellation` 改從 `netChanges` 取出狀態變成 `CANCELLED` 的課，不再用 `ctx.params[0]`。先鎖會員、教練與相關合約，再由近到遠用原合約、原分店重新預約。任何一堂失敗就 `blocked`，訊息含日期與原因。
- 多堂時用 `notify: false` 加一次 `notifyPtGroup`，會員與教練各一則；單堂維持現狀。
- 還原「暫停」：說明加上現有的 `lostBookings()`。
- 還原「恢復合約」：回到暫停後呼叫 `cancelPausedPt({ before: pause.endDate })`，有取消時在說明寫出堂數。

- [ ] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 還原整批排課 5 堂 | 5 堂都 `CANCELLED`，每人一則通知 |
| 其中 1 堂先另外取消，再還原 | 其餘 4 堂取消 |
| 其中 1 堂已點名，或已開始 | 400，5 堂都不變 |
| 還原整批取消 | 每堂的合約、分店、預約者與原本相同 |
| 還原前其中一天被約走 | 拒絕，訊息含那一天；一堂都沒有加回 |
| 教練排在第 60 天的課，取消後還原 | 成功，不受 14 天限制 |
| 店長還原含他店的整批取消 | 拒絕，沒有寫入 |
| 還原暫停 | 說明列出被取消的課，課仍為 `CANCELLED` |
| 還原恢復合約，期間內有新排的課 | 期間內的取消，之後的保留 |
| 既有的單堂還原測試 | 不改就通過 |

- [ ] **步驟 2：確認失敗，再實作。**
- [ ] **步驟 3：確認通過**　`bunx vitest run tests/revert-bookings.test.ts tests/revert-contracts.test.ts tests/audit-revert.test.ts`，再跑 lint 與兩個 typecheck。
- [ ] **步驟 4：提交**　`feat(audit): undo recurring PT bookings and cancellations`

---

### 任務 6：教練端畫面

**檔案**
- 修改：`frontend/apps/coach-app/app/composables/useCoachPt.ts`、`frontend/apps/coach-app/app/composables/useStudents.ts`（合約型別）、`frontend/apps/coach-app/app/pages/students/[id].vue`、`frontend/apps/coach-app/app/pages/schedule/index.vue`
- 新增：`frontend/apps/coach-app/app/components/RecurringPtPreview.vue` 與測試
- 測試：`useCoachPt.test.ts`

**產出的介面**

```ts
type RecurringPt = { memberId: string; startTime: string; dates: string[]; branchId?: string; contractId?: string }
bookRecurring(body: RecurringPt, preview: boolean): Promise<{ created: { id: string; date: string }[]; skipped: { date: string; code: string; error: string }[] }>
cancel(id: string, reason: string, options?: { following?: boolean; preview?: boolean }): Promise<{ dates: string[] }>
// RecurringPtPreview：props { request: Omit<RecurringPt, 'dates'>; firstDate: string; disabled: boolean }，emit booked
```

**實作要點**
- 週數預設 10，範圍 2 到 24，並以「不超過今天起第 182 天」為上限。
- 預覽送出「全部日期扣掉手動取消勾選的」。**每次勾選變動都重新預覽**，因為空出的堂數可能讓後面的日期變成可排。
- 送出時只送預覽結果中可排的日期。少於 2 天時不能送出，顯示「可排的日期不足 2 天，請改用「只排這堂」」。
- 較早送出的預覽若較晚回來，必須忽略，做法同現有的 `slotRequest`。
- 成功後重新載入學員資料，讓「剩 N 堂，已排 M 堂」更新。409 時列出 `skipped`。
- 取消改用 `AppModal`：兩個單選項、日期清單、原因欄。已開始的課只顯示「只取消這堂」。預覽載入中或失敗時，不能確認整批取消。

- [ ] **步驟 1：寫會失敗的測試**：送出內容與路徑；第一次預覽含一天 `NO_CREDITS`，取消勾選另一天後，重新送出的日期正確，新結果也顯示為可排；過期的預覽被忽略；不可排的日期 `disabled` 且有文字原因；只剩 1 天可排時按鈕停用；取消對話框選「之後」時先預覽，並列出日期與堂數。
- [ ] **步驟 2：實作並確認通過**　`cd frontend && bunx vitest run apps/coach-app && bun run lint && bun run typecheck:coach`
- [ ] **步驟 3：提交**　`feat(coach): plan and cancel a weekly PT slot`

---

### 任務 7：後台與會員端畫面

**檔案**
- 修改：`frontend/apps/admin-web/app/composables/usePtSessions.ts`、`frontend/apps/admin-web/app/pages/pt/index.vue`、`frontend/apps/admin-web/app/composables/useContracts.ts`、`frontend/apps/admin-web/app/pages/contracts/[contractId].vue`、`frontend/apps/member-app/app/pages/bookings.vue`
- 測試：`pages/pt/index.test.ts`、`useContracts.test.ts`、`pages/contracts/[contractId].test.ts`、會員端 `pages/group-classes.test.ts`（已掛載 `bookings.vue`）

**實作要點**
- 後台取消對話框的行為與教練端相同，`cancel(id, { reason, following, preview })`。兩個 App 各自使用 `AppModal`，不另抽共用元件。
- 教練課列表預設今天到今天加 6 天，用 `taipeiDate`。清除日期後送出空值，看得到全部。
- 暫停畫面在日期有效時送 `preview`，顯示「暫停期間的 N 堂教練課會取消」與日期；0 堂不顯示。預覽失敗要顯示原因，不能當作 0 堂。
- 會員端超過 5 筆時，先顯示最近 5 筆與「顯示全部 N 筆」按鈕（含 `aria-expanded`）；標題的總筆數不變。

- [ ] **步驟 1：寫會失敗的測試**：列表第一次請求的日期範圍；清除日期；兩種取消送出的內容；櫃檯看不到取消；暫停預覽 4 堂、0 堂與失敗；會員端 5 筆沒有按鈕、6 筆有按鈕，展開後 6 筆都在。
- [ ] **步驟 2：實作並確認通過**　`bunx vitest run apps/admin-web apps/member-app && bun run lint && bun run typecheck`
- [ ] **步驟 3：提交**　`feat(admin): cancel PT slots in bulk and preview pauses`、`feat(member): shorten the upcoming list`

---

### 任務 8：端對端測試、文件與 PR

**檔案**
- 新增：`frontend/e2e/coach-app/recurring-pt.spec.ts`
- 修改：`docs/product-decisions.md`

- [ ] **步驟 1：端對端測試。** 沿用 `createCrossBranchFixture`（合約 30 天、剩 5 堂）與 `addHours()`：教練從明天 09:00 起排 6 週，畫面顯示 5 天可排、第 6 天「當天沒有有效合約」；送出後建立 5 堂；到週行事曆取消第 3 堂與之後，確認資料庫剩 2 堂 `BOOKED`。
- [ ] **步驟 2：新增決策 121**（120 保留給加密補強）：「**固定時段教練課**（補充決策 50、55、56、72）：教練可替指派的學員一次安排 2 到 24 週的同一時段，衝突的日期跳過、其餘成立，總堂數不超過剩餘堂數。教練排課最遠 26 週；「最早可預約時間」只限制會員自行預約與團課。教練與店長可一次取消這堂與之後的同一時段。**暫停合約**時，暫停期間內尚未開始的教練課自動取消，提前恢復不會加回。」
- [ ] **步驟 3：新增決策 122，並在決策 3 註明「起始日由決策 122 修訂」：**「**計次合約的續約起始日**（修訂決策 3）：剩 0 堂時，續約從今天起算；剩餘堂數已全部排滿時，從最後一堂已排課程的隔天起算，不晚於舊合約到期日隔天。還有未預約的堂數或期間制合約，仍從到期日隔天起算。舊合約與已排的課不變。」
- [ ] **步驟 4：整體驗證。** 後端 `bun run test`、lint、typecheck、`typecheck:tests`；前端 `bunx vitest run`、lint、typecheck；教練端與會員端的端對端測試。確認 `bun run --silent db:bootstrap-sql | diff - ../drizzle/schema/init.sql` 沒有差異。
- [ ] **步驟 5：畫面檢查。** 排課表單、取消對話框、後台列表、暫停畫面、會員預約，在 390、820、1440 寬度與深淺色各看一次，截圖只用虛構資料。
- [ ] **步驟 6：開 PR，不要合併**，把編號交給 Claude 做最終稽核。

## 交付稽核

| 時間點 | 內容 |
|---|---|
| 任務 2 完成 | 排課、取消、鎖定順序、預覽不留資料 |
| PR 開啟且 CI 通過 | 全部 19 個驗收情境（設計第 9 節），以及任務 4 的續約起始日 |
