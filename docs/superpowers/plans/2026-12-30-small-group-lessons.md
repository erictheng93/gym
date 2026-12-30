# 小班課實作計畫

> **給實作者：** 依任務順序逐項完成，用核取方塊記錄進度。本批由業主實作、Claude 稽核。若改由 agent 執行，須使用 superpowers:subagent-driven-development 或 superpowers:executing-plans。

**目標：** 教練與會員都能約一對二至一對四的教練課，每人各自扣堂，教練每堂只算一次獎金。

**做法：** 每位學員仍是一筆 `pt_sessions`，同一堂課共用 `group_id`。現有的點名、扣堂、提醒都以一人一筆運作，只改排課衝突、取消、薪資、還原與畫面。

**技術：** Hono、Drizzle、PostgreSQL 17、Zod 4、Vitest、Nuxt 4、Playwright。不加套件。

**依據：** [小班課設計](../specs/2026-12-30-small-group-lessons-design.md)。規則、文字與驗收情境以它為準，本計畫不重抄。

## 全域限制

- **等合約套票第 1 批（`feat/contract-sold-counts`）合併後**，才從最新的 main 建立 `feat/small-group-lessons`。兩者都改方案表單。
- 上線前不寫遷移檔：改 `schema.ts`，再重新產生 `drizzle/schema/init.sql`。
- 人數 1–4，預設 1。**不限制套票用途**，只調整自動選擇的順序。一般套票也能上小班課（業主已核定）。合約挑選的條件集中在現有兩處查詢，不要散到路由或畫面。
- 一對一的排課、取消、通知文字、薪資結果完全不變，現有測試的斷言不可修改。例外只有任務 1 的合約選擇順序。
- 鎖定順序：會員預約（多人依 id 排序，一次取齊）→ 教練 → 教練課（依 id）→ 合約（一次交給 `lockBookingContracts`）。
- 會員端任何回應都不可出現其他學員的姓名、ID 或合約。
- UI 文字用繁體中文，樣式依 `docs/UIUX-DESIGN-SYSTEM.md`。
- 提交時逐一指定檔案，不用 `git add .`。不加 Claude 署名。

## 本批不做

公開招生、會員自排固定時段、固定夥伴名單、舊資料匯入（合約套票第 4 批）。

## 最容易出錯的情況

| 情況 | 正確行為 | 測試在 |
|---|---|---|
| 兩人同時用連結搶最後一個名額 | 一人成功，一人看到已額滿，不超過人數 | 任務 2 |
| 取消整堂的同時，有人加入 | 不會留下一個沒有被取消的人 | 任務 3 |
| 排四週一對二，教練的通知 | 寫「4 堂」，不是 8 堂 | 任務 3 |
| 一人未到不扣堂、一人出席 | 獎金算 1 堂；把出席者更正為未到後，獎金變 0 | 任務 4 |
| 未登入的夥伴打開邀請連結 | 登入後回到邀請畫面，不是首頁 | 任務 6 |
| 用邀請功能試探某個號碼是不是會員 | 回應內容與狀態碼都相同 | 任務 5 |

---

### 任務 1：資料表、方案人數與套票選擇順序

**檔案**
- 修改：`backend/src/db/schema.ts`、`drizzle/schema/init.sql`、`backend/src/routes/membership-plans.ts`、`backend/src/routes/member-plans.ts`、`backend/src/routes/member-contracts.ts`、`backend/src/routes/coach-students.ts`、`backend/src/services/personal-training.ts`、`backend/src/services/booking.ts`、`backend/src/services/booking-reservations.ts`
- 測試：`backend/tests/pt-schema.test.ts`、`backend/tests/membership-plans.test.ts`、`backend/tests/personal-training.test.ts`、`backend/tests/member-contracts-checkins.test.ts`
- 新增：`backend/tests/pt-group.test.ts`

**產出的介面**

```ts
// membershipPlans
groupSize: integer('group_size').notNull().default(1)      // check: BETWEEN 1 AND 4
// ptSessions
groupId: uuid('group_id')
groupSize: integer('group_size').notNull().default(1)
// check pt_sessions_group_valid：
//   (group_id IS NULL AND group_size = 1) OR (group_id IS NOT NULL AND group_size BETWEEN 2 AND 4)
// uq_pt_sessions_booked_start：WHERE status = 'BOOKED' AND group_id IS NULL
// uq_pt_sessions_group_member (group_id, member_id)：WHERE group_id IS NOT NULL AND status <> 'CANCELLED'

// services/booking-reservations.ts：人數相同者在前，其次最早到期，再依 id
export function inSpendOrder<T extends { id: string; endDate: string; groupSize: number }>(rows: T[], lessonSize: number): T[]
```

後台、會員端方案與會員合約回應加 `groupSize`；教練的學員明細合約加 `group_size`。

**實作要點**
- 方案 PATCH：已有合約使用時改 `groupSize` 回 409，與改 `planType` 走同一段檢查。重送相同的值不算修改。期間制方案送 `groupSize` 大於 1 回 400；PATCH 要用合併後的值判斷。
- `inSpendOrder` 取代 `bookPtSession` 與 `createBookingIn` 中的 `candidates.reverse()`。**鎖定用的查詢排序不可改**，只在鎖好之後於記憶體重排。
- `createBookingIn` 優先使用期間制合約的規則不變；計次合約以人數 1 排序。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 同教練同時段兩筆一對一 | 第二筆違反 `uq_pt_sessions_booked_start`（現有測試不改） |
| 同時段、同 `group_id`、不同會員 | 兩筆都成立 |
| 同 `group_id`、同一會員兩筆 | 拒絕；第一筆取消後可再加 |
| `group_id` 為空但 `group_size` 為 2，或相反 | 資料庫拒絕 |
| 建立計次方案，`groupSize` 2；送 0、5；期間制送 2 | 201；400；400 |
| 已有合約的方案，PATCH `groupSize` | 409；送相同的值 200 |
| 一對二套票較早到期、一般套票較晚到期，約一對一 | 扣一般套票 |
| 上述會員約團課 | 扣一般套票 |
| 只有一對二套票，約一對一與團課 | 都成立，扣該套票 |
| 指定合約 | 用指定的，不看人數 |

- [x] **步驟 2：確認失敗，再實作**，重新產生 `init.sql` 並執行 `bun run test:db`
- [x] **步驟 3：驗證** — `bunx vitest run tests/pt-schema.test.ts tests/membership-plans.test.ts tests/personal-training.test.ts tests/pt-group.test.ts tests/member-contracts-checkins.test.ts`，以及 lint 與兩個 typecheck
- [x] **步驟 4：提交** — `feat(pt): add group size to plans and lessons`

---

### 任務 2：排課、補加與加入

**檔案**
- 修改：`backend/src/services/personal-training.ts`、`backend/src/routes/coach-pt.ts`、`backend/src/routes/member-pt.ts`、`backend/src/routes/pt-sessions.ts`
- 測試：`backend/tests/pt-group.test.ts`、`backend/tests/member-pt.test.ts`、`backend/tests/coach-pt.test.ts`

**產出的介面**

```ts
export type PtGroup = { id: string; size: number; mustExist?: boolean }
// bookPtSession 的 input 加 group?: PtGroup；不帶就是一對一
// bookRecurringPt 的 input 加 partnerIds?: string[]、groupSize?: number；PtSkip 加 memberName?: string

export function bookPtGroup(tx: DbTransaction, input: Coach & { memberIds: string[]; groupSize: number; sessionDate: string;
  startTime: string; branchId?: string; contractId?: string; groupId?: string; now?: Date }):
  Promise<{ ok: true; sessions: Session[] } | Failure>   // 教練單堂；第一位是主要學員，contractId 只用於他
export function joinPtGroup(tx: DbTransaction, input: { tenantId: string; memberId: string; groupId: string; contractId?: string; now?: Date }):
  Promise<{ ok: true; session: Session } | Failure>      // 會員用連結加入
```

失敗代碼：`GROUP_NOT_FOUND`（404，「找不到這堂課，可能已取消」）、`GROUP_FULL`（409，「這堂課已額滿」）、`ALREADY_JOINED`（409，「您已在這堂課的名單內」）、`GROUP_STARTED`（400，「這堂課已開始」）。

**實作要點**
- `bookPtSession` 的教練占用檢查：帶 `group` 時，同一個 `group.id` 的課不算衝突，但未取消的人數須小於該課現有的 `group_size`。其餘占用仍是 `SLOT_TAKEN`。名額一律在取得教練鎖之後才計算。
- 既有的課還有人在時，日期、時間、分店與人數以那堂課為準，並略過每週可約時間的檢查；仍檢查課程未開始，會員另須符合最早可預約時間。`mustExist` 且沒有人在時回 `GROUP_NOT_FOUND`。
- `joinPtGroup` 只以 `tenantId` 與 `groupId` 找課，分店沿用 `memberBranchIds` 檢查。
- 固定時段：先依 id 排序鎖所有會員，再鎖教練，再一次鎖齊所有會員的合約。每個日期用一個巢狀交易（savepoint），任何一位失敗就丟出內部錯誤回復該日。每個日期產生一個新的 `group_id`。
- `created` 每個日期只列一筆，畫面的堂數才正確。跳過文字為「姓名：原因」；一對一維持原文字。
- 主要學員或任何夥伴不是指派給該教練的學員，整批 404。
- 清單的 `groupCount` 計算該 `group_id` 未取消的筆數。

**API**：`partnerIds` 最多 3 個、不可重複、不含 `memberId`；`1 + partnerIds.length` 不得大於 `groupSize`。`POST /api/member/pt/groups/:groupId` 沿用 `/sessions` 的限流設定。GET 只回 `coachName`、`branchName`、`sessionDate`、`startTime`、`endTime`、`groupSize`、`groupCount`、`joined`。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 教練排一對二、4 週 | 201，`created` 4 筆；資料庫 8 筆、4 個 `group_id`；兩人各保留 4 堂 |
| 夥伴只剩 2 堂，排 4 週 | `created` 2 筆；第 3、4 週跳過且文字含夥伴姓名；主要學員只保留 2 堂 |
| 預覽 | 預約、通知、稽核紀錄 0 筆變動 |
| 一對二選 2 位夥伴、夥伴重複、夥伴含本人 | 400 |
| 夥伴指派給其他教練 | 404，沒有建立任何一筆 |
| 只選主要學員、`groupSize` 2 | 201，`groupCount` 1 |
| 教練補加夥伴，再補第三人 | 201；`GROUP_FULL` |
| 時段已有小班課，另外排一對一或不同組 | `SLOT_TAKEN` |
| 會員約一對二，夥伴加入 | 兩筆同組；各扣自己的合約 |
| 加入者：沒有堂數、同時段已有課、不隸屬該分店、超過最早可預約時間 | 各自的現有錯誤，沒有新增 |
| 他場館會員 GET 與 POST | 404 |
| 已加入者再次加入；課程已開始；全員取消後 | `ALREADY_JOINED`；`GROUP_STARTED`；`GROUP_NOT_FOUND` |
| 教練事後取消該時段的每週設定 | 夥伴仍可加入 |
| GET 邀請與會員清單 | 回應中沒有其他人的姓名、會員 ID、合約 ID |
| 兩位會員用 `Promise.all` 搶最後一個名額 | 一個 201、一個 `GROUP_FULL`，資料庫剛好 2 筆 |
| 兩位教練同時排同一位夥伴同一時段 | 都正常結束，該夥伴只有一堂，且沒有留下只剩半組的課 |

- [x] **步驟 2：確認失敗，再實作**
- [x] **步驟 3：驗證** — `bunx vitest run tests/pt-group.test.ts tests/pt-recurring.test.ts tests/personal-training.test.ts tests/member-pt.test.ts tests/coach-pt.test.ts tests/pt-conflicts.test.ts`，並確認資料庫日誌沒有 `deadlock detected`
- [x] **步驟 4：提交** — `feat(pt): book, extend and join small-group lessons`

---

### 任務 3：取消與通知

**檔案**
- 修改：`backend/src/services/personal-training.ts`、`backend/src/routes/coach-pt.ts`、`backend/src/routes/pt-sessions.ts`
- 測試：`backend/tests/pt-group.test.ts`、`backend/tests/pt-sessions.test.ts`

**產出的介面**：`cancelPtSessions` 的 input 加 `wholeGroup?: boolean`；兩個取消路由的 body 加 `wholeGroup`，預設 `false`。回應的 `dates` 每個日期只列一次，另加 `affected`（取消的筆數）。

**實作要點**
- `wholeGroup` 的步驟：不加鎖讀夥伴 → 依 id 鎖會員 → 鎖教練 → 重讀夥伴，不同就回 409 `GROUP_CHANGED`（「名單剛有變動，請重新操作」）→ 依 id 一次鎖所有課 → 逐筆 `cancelPtSession`。
- 加 `following` 時，條件是現有的同時段條件，會員改為目前的夥伴，且 `group_id` 不為空。店長仍受 `branchIds` 限制。
- 不帶 `wholeGroup` 時只影響選定的會員，包含 `following`。
- `notifyPtGroup` 的堂數以 `groupId ?? id` 去重。教練的通知列出不重複的姓名。一對一的文字不變。
- 會員取消、加入、約成小班課時，教練通知附姓名與「目前 1／2 人」。取消到 0 人時寫「已無學員」。
- 名額取消後，仍在名單內的其他會員每次操作收到一則人數通知，文字依設計第 6.7 節。做在 `notifyPtGroup` 與 `cancelPtSession` 共用的一處，會員取消、暫停、轉讓、退款、到期才會一致；整堂取消時沒有剩餘名單，自然不會發。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 會員取消自己的名額 | 夥伴仍為 `BOOKED`；教練 1 則通知含「目前 1／2 人」；夥伴 1 則人數通知，不含姓名 |
| 教練取消整堂 | 兩筆都 `CANCELLED`，每位會員 1 則 |
| 教練取消整堂與之後 4 週 | 8 筆取消，`dates` 4 個、`affected` 8 |
| 同時段較後面有其中一人的一對一課 | 整堂取消時不受影響 |
| 只取消這位與之後的同一時段 | 夥伴的課全部保留 |
| 店長取消整堂，其中後面幾週在他店 | 他店的保留，回應也不列出 |
| 店長取消他店的課 | 404 |
| 教練排一對二、4 週 | 教練 1 則，寫「共 4 堂」並有兩人姓名；每位會員 1 則、不含夥伴姓名 |
| 取消整堂與加入同時送出，跑 8 輪 | 沒有死鎖；成功取消後不得有殘留的 `BOOKED` |
| 其中一人的合約暫停、轉讓、全額退款 | 只取消這位 |
| 其中一人暫停合約，影響 4 堂小班課 | 夥伴只收到 1 則人數通知 |

- [x] **步驟 2：確認失敗，再實作**
- [x] **步驟 3：驗證** — 任務 2 的測試加 `tests/pt-sessions.test.ts`，再跑 `bun run test --run`、lint、兩個 typecheck
- [x] **步驟 4：提交** — `feat(pt): cancel one seat or a whole small-group lesson`
- [x] **步驟 5：推送分支，交第一次稽核**，先不要做任務 4

---

### 任務 4：點名、薪資與還原

**檔案**
- 修改：`backend/src/services/personal-training.ts`、`backend/src/routes/hr-payroll.ts`、`backend/src/services/revert/bookings.ts`
- 測試：`backend/tests/pt-qr.test.ts`、`backend/tests/payroll-incentives.test.ts`、`backend/tests/revert-bookings.test.ts`

**實作要點**
- QR 仍簽單一 `session id`。`scanPtAttendance` 先不加鎖讀出該筆；屬於小班課時，換成同一 `group_id` 中掃描者自己未取消的那筆，再走現有流程。找不到回現有的 404。
- `hr-payroll.ts` 的 `ptBonus` 子查詢，先以 `coalesce(group_id, id)` 去重再加總，條件（已扣堂、日期、狀態）放在去重**之前**。
- 還原取消：把原 `groupId`、`groupSize` 傳給 `bookPtSession`，`mustExist` 不設，組內沒有人時以同一個 `group_id` 重建。該時段已被其他課占用時，沿用現有錯誤。
- 還原排課與取消的效果說明，堂數以 `group_id` 去重，並寫出影響人數。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 兩人掃同一個 QR | 各自 `COMPLETED`，各扣自己 1 堂 |
| 組外會員、已取消名額的會員掃 | 404，不扣堂 |
| 兩人出席，每堂 300 | 獎金 300 |
| 一人出席、一人未到不扣 | 300；出席者更正為未到後，重新試算為 0 |
| 兩人未到且設定扣堂 | 300 |
| 一堂小班課加兩堂一對一 | 900 |
| 還原教練排的 4 週一對二 | 8 筆取消，說明寫 4 堂、2 人 |
| 還原整堂取消 | 兩筆回到原 `group_id`、人數與原合約 |
| 只還原其中一人的取消，夥伴仍在 | 加回同一堂 |
| 原名額已被別人補上 | 拒絕，說明已額滿 |

- [x] **步驟 2：確認失敗，再實作並確認通過**（現有薪資與還原測試不修改）
- [x] **步驟 3：提交** — `feat(pt): count a small-group lesson once in payroll and undo`

---

### 任務 5：邀請通知（後端）

**檔案**
- 修改：`backend/src/routes/member-pt.ts`、`backend/src/services/personal-training.ts`、`backend/src/services/push.ts`
- 新增：`backend/src/services/pt-invites.ts`、`backend/tests/pt-invites.test.ts`

**產出的介面**

```ts
// services/pt-invites.ts
export function invitePartner(tx: DbTransaction, input: { tenantId: string; memberId: string; groupId: string; phone: string; now?: Date }):
  Promise<{ ok: true; notice: MemberNotice | null } | Failure>   // null 表示沒有通知任何人，路由的回應不變
export function openInvites(tx: Reader, input: { tenantId: string; memberId: string; now?: Date }):
  Promise<{ groupId: string; coachName: string; sessionDate: string; startTime: string }[]>
export function pushAllowed(preferences: unknown, now: Date): boolean  // 推播偏好、預約確認、勿擾時段
export type MemberNotice = { memberId: string; title: string; message: string; url: string }
```

**實作要點**
- 不建新表。邀請就是一筆 `notifications`：`notificationType` 為 `pt_invited`，`referenceType` 為 `pt_group`，`referenceId` 為 `group_id`，`expiresAt` 為開課時間。
- `invitePartner` 先確認邀請者仍在名單內，否則回 `GROUP_NOT_FOUND`。課程已開始或額滿時回現有代碼；這些訊息只透露邀請者自己那堂課的狀態。
- 號碼用 `normalizeMemberPhone` 比對同場館 `ACTIVE` 會員。查無、停權、不隸屬該分店、本人、已在名單或已通知過，一律 `notice: null`，回應同為 202 與相同文字。
- 同一課程、同一對象以 `lockMemberBookings`（鎖被邀請者）避免同時送出兩則。
- 推播在交易提交**之後**送出，並且**不等待結果就回應**，否則回應時間會透露對方是不是會員。寫法參考 `issue-reports.ts` 的 `sendToMember`，錯誤用 `errorForLog` 記錄。號碼不寫入日誌與通知內容。
- 勿擾時段的判斷目前在 `cron/reminders.ts` 的 `deliver` 內，抽成共用函式給兩邊使用，不要複製。
- `openInvites` 以通知對照目前課程計算：仍有人在、未額滿、未開始、自己不在名單。
- `joinPtGroup` 成功時，通知其他仍在名單內的會員。約課、取消等其他通知維持現在的 APP 內通知，不加推播。
- 限流：`max: 10`、`windowMs: 3_600_000`，鍵為會員 id。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 邀請本場館會員 | 202；對方 1 則 `pt_invited`，含遮罩姓名、日期、時間；不含完整姓名與號碼 |
| 邀請非會員、他場館會員、不隸屬該分店的會員、停權會員、本人 | 狀態碼與 body 與上一項完全相同，通知 0 則 |
| 號碼帶空白、連字號或 +886 | 找到同一位會員 |
| 同一人邀請兩次；兩次同時送出 | 只有 1 則 |
| 不在名單內的會員送邀請 | 404 |
| 第 11 次 | 429 |
| 首頁清單：可加入、已額滿、已取消、已開始、已加入 | 只列第一種 |
| 夥伴加入 | 邀請者 1 則「夥伴已加入，目前 2／2 人」，不含姓名 |
| 對方關閉推播、在勿擾時段、場館關閉推播 | 有 APP 內通知，沒有呼叫推播 |
| 推播丟出錯誤 | 仍為 202，通知保留 |

- [x] **步驟 2：確認失敗，再實作並確認通過**，另跑 `tests/cron-real-db.test.ts` 確認提醒的勿擾時段沒有改變
- [x] **步驟 3：提交** — `feat(pt): notify invited partners`

---

### 任務 6：會員端

**檔案**
- 修改：`frontend/apps/member-app/app/components/MemberPtBooking.vue`、`BookingCard.vue`、`composables/useMemberPt.ts`、`useBookings.ts`（`Booking` 型別）、`useMemberContracts.ts`、`middleware/auth.ts`、`pages/bookings.vue`、`pages/index.vue`、`pages/login.vue`
- 新增：`frontend/apps/member-app/app/components/PtInvite.vue`、`PtInvite.test.ts`、`middleware/auth.test.ts`
- 測試：`MemberPtBooking.test.ts`、`BookingCard.test.ts`、`useMemberPt.test.ts`

**實作要點**
- 「上課人數」選項的預設值依設計第 6.3 節第 1 點。合約下拉的「自動選擇（最早到期）」改為「自動選擇」。
- 邀請連結為 `/bookings?join=<groupId>&openExternalBrowser=1`。`openExternalBrowser` 是 LINE 的參數，前端不讀取。支援 `navigator.share` 時用系統分享，否則複製連結；複製失敗時顯示可手動選取的連結。
- `PtInvite.vue` 在 `join` 是有效 UUID 時顯示，加入成功或關閉後把 `join` 與 `openExternalBrowser` 從網址移除。
- 邀請區塊另有選填的「夥伴手機號碼」與「傳送 APP 通知」，成功後一律顯示「若對方是本館會員，會收到通知」。
- 首頁載入與回到前景時讀取 `GET /invites`，有邀請就在最上方顯示卡片，點擊前往 `/bookings?join=<groupId>`。讀取失敗不影響首頁其他內容。
- 推播的網址為 `/bookings?join=<groupId>`，現有的 `push-events.js` 已能開啟，不必修改。
- 從邀請進入登入頁時顯示「若無法登入，請改用手機瀏覽器開啟」與複製連結。
- 未登入：`middleware/auth.ts` 在導向 `/login` 前，把有效的 `join` 存進 `sessionStorage`。登入後第一次通過驗證、且目的地是首頁 `/` 時取出，**先刪除**再導向 `/bookings?join=`。補填個人資料等中間頁面不受影響。只存 UUID，不存完整網址，避免被用來導向其他網站。社群登入會離開再回到同一分頁，這個做法仍有效。
- `class_name` 依人數顯示「一對一教練課」或「小班課・一對二」。邀請按鈕只在未開始、未額滿且自己仍在名單時顯示。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 可用套票全是一對二 | 預設一對二；同時有一般套票時預設一對一 |
| 選一對二並送出 | body 有 `groupSize: 2` |
| 卡片：1／2 人、2／2 人、已開始 | 只有第一種有「邀請夥伴」 |
| 不支援 `navigator.share` | 複製的連結含正確的 `join` 與 `openExternalBrowser=1` |
| 首頁有邀請、沒有邀請、讀取失敗 | 顯示卡片；不顯示；其他內容照常 |
| 傳送 APP 通知 | 送出號碼，成功後顯示固定文字並清空欄位 |
| 邀請畫面：正常、額滿、404、已加入 | 可加入；後三者顯示原因且沒有加入按鈕 |
| 未登入開連結 → 登入後先到補填資料頁 | 不被導走；完成後到首頁時才導向邀請畫面 |
| 未登入開連結 → 登入 | 導向 `/bookings?join=<同一 UUID>`，`sessionStorage` 已清空 |
| `join=https://example.com` | 不儲存、不顯示邀請畫面 |

- [x] **步驟 2：確認失敗，再實作並確認通過**
- [x] **步驟 3：提交** — `feat(member): book small-group lessons and invite partners`

---

### 任務 7：教練端與後台

**檔案**
- 修改（教練端）：`frontend/apps/coach-app/app/composables/useCoachPt.ts`、`components/RecurringPtPreview.vue`、`pages/students/[id].vue`、`pages/schedule/index.vue`
- 修改（後台）：`frontend/apps/admin-web/app/schemas/plan.schema.ts`、`components/PlanForm.vue`、`pages/plans/new.vue`、`pages/plans/[planId]/edit.vue`、`composables/usePlans.ts`、`composables/usePtSessions.ts`、`pages/pt/index.vue`、`constants/audit-labels.ts`
- 測試：以上頁面與元件現有的測試檔

**實作要點**
- 教練排課：人數大於 1 時出現夥伴勾選清單，資料用現有的學員清單，不含目前學員。選滿後其餘停用。改變夥伴或人數後必須重新預覽，舊的預覽回應不可覆蓋新的。
- 行事曆：同一 `groupId` 合併成一格，標題「一對二・2／2 人」。展開後每人一列點名按鈕，整組只有一個 QR 按鈕。當日堂數與空檔以合併後計算。通知連結 `?pt=<session id>` 要能展開含該筆的那一格。
- 取得 QR 的端點只接受尚未點名的課，所以一律用組內仍為 `BOOKED` 的那筆 id。視窗開著時，任一人簽到就顯示姓名並改用下一位的 id 更新 QR，全員簽到才顯示完成。
- 取消視窗在小班課多「只取消這位／取消整堂」，預設「只取消這位」。整堂取消一律先顯示預覽，載入中不可確認。
- 後台列表依設計第 9 節加標籤，`pt-sessions.ts` 的清單須回傳套票的人數。
- 方案的「上課人數」在已有合約時停用。目前的方案資料若沒有「是否已有合約」，不要另加查詢：照常送出，顯示後端的 409 訊息即可。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 一對二選滿一位 | 其他學員停用；送出含 `partnerIds`、`groupSize` |
| 改選夥伴時，較慢的舊預覽才回來 | 畫面保留新預覽 |
| 行事曆兩筆同組 | 一格、兩個姓名、堂數 1、一個 QR 按鈕 |
| QR 視窗開著，第一位簽到 | 顯示姓名，QR 仍可給第二位掃；第二位簽到後才完成 |
| 以夥伴那筆的 id 開啟通知連結 | 該格展開 |
| 取消整堂，預覽載入中 | 確認按鈕停用；完成後顯示堂數與人數 |
| 方案選一對二 | 送出 `groupSize: 2`；期間制不送 |
| 後台列表：一對二套票上一對一 | 顯示套票類別標示 |

- [x] **步驟 2：確認失敗，再實作並確認通過**
- [x] **步驟 3：提交** — 教練端 `feat(coach): plan small-group lessons`、後台 `feat(admin): sell and manage small-group lessons` 各一個

---

### 任務 8：端對端測試、文件與開 PR

**檔案**
- 新增：`frontend/e2e/coach-app/small-group-pt.spec.ts`、`frontend/e2e/member-app/small-group-pt.spec.ts`
- 修改：`docs/product-decisions.md`

- [x] **步驟 1：端對端測試**
  - 教練：選夥伴 → 預覽 4 週 → 建立 → 行事曆一格兩人 → 取消整堂與之後的同一時段
  - 會員：約一對二 → 取得連結 → 以未登入的第二位會員開啟 → 登入 → 加入 → 兩人都看到「2／2 人」且看不到對方姓名
  - 會員：用手機號碼邀請 → 第二位會員的首頁出現卡片 → 點擊加入 → 卡片消失
- [x] **步驟 2：產品決策** — 依現有最大編號往後新增一條，寫入第 6.1、6.3、6.5、6.6 節的規則，並在決策 48、54、55、71 加註
- [x] **步驟 3：完整驗證** — 前後端全套測試、lint、typecheck、三端端對端測試、`init.sql` 與 `schema.ts` 一致
- [x] **步驟 4：看畫面** — 會員預約、邀請畫面、教練排課、行事曆、兩端取消視窗、方案表單、後台列表，各看 375、390、820、1440 寬度與深淺色
- [ ] **步驟 5：用實體手機確認**（本機無實體裝置，已列入 PR 待驗項目） — 測試環境的連結貼到 LINE（iPhone 與 Android 各一次）與另一個通訊軟體，確認能開啟、登入並回到邀請畫面。無法測試的項目寫進 PR 說明
- [x] **步驟 6：提交、推送、開 PR**，先不要合併，把編號交給 Claude 做最終稽核
