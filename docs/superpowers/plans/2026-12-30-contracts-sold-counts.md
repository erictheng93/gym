# 合約套票第 1 批實作計畫：售出堂數、每堂有效天數、購買紀錄

> **給實作者：** 依任務順序逐項完成，用核取方塊記錄進度。本批由業主實作、Claude 稽核。若改由 agent 執行，須使用 superpowers:subagent-driven-development 或 superpowers:executing-plans。

**目標：** 合約記住售出堂數；計次合約的有效期改由方案的「每堂有效天數」決定，預設 7 天；會員頁看得到每次購買的堂數、剩餘與銷售人員。

**做法：** 方案加 `days_per_count`，合約加 `sold_counts`。新增與續約共用的 `computeContractTerm` 一次算出兩者，畫面改讀合約上的數字。

**技術：** Hono、Drizzle、PostgreSQL 17、Zod 4、Vitest、Nuxt 4、Playwright。不加套件。

**依據：** [合約套票設計](../specs/2026-12-30-contracts-packages-design.md)第 4、5.3、5.4 節。驗收案例 C03（新合約部分）、C09。

## 全域限制

- 從最新的 main 建立 `feat/contract-sold-counts`。
- 上線前不寫遷移檔：改 `schema.ts`，再以 `bun run db:bootstrap-sql` 重新產生 `drizzle/schema/init.sql`。
- 到期日 = 起始日 + 售出堂數 × 每堂有效天數。日期一律用 `addDays()`、`localToday()`。
- 每堂有效天數 1 到 365，預設 7；堂數 × 天數不得超過 3,650。
- 預設 7 天仍由業主向店長確認中。數字只寫在 `schema.ts` 的欄位預設值與後台表單初始值，日後要改時不必動其他程式。
- 期間制方案與合約的堂數、到期日算法不變。任務 2 的「過期草稿不能啟用」與「起始當天不提醒」適用所有合約。
- 改方案不影響已建立的合約與草稿。
- UI 文字用繁體中文，樣式依 `docs/UIUX-DESIGN-SYSTEM.md`。
- 提交時逐一指定檔案，不用 `git add .`。不加 Claude 署名。

## 本批不做

合約範本與條款、法定代理人簽名、歷史合約、舊資料匯入、小班課的人數欄位、在新增合約頁自訂到期日（API 已支援，畫面沒有）。

## 最容易出錯的情況

| 情況 | 正確行為 | 測試在 |
|---|---|---|
| 編輯計次方案，只改價格 | 每堂有效天數不變，不會被重設為 7 | 任務 1 |
| 剩 0 堂的合約轉讓 | 仍可轉讓，受讓合約售出 0 堂，不能出現 500 | 任務 2 |
| 單堂體驗草稿放了 8 天才啟用 | 400，提示已過到期日，不會啟用一份過期合約 | 任務 2 |
| 買單堂體驗（7 天）的當天 | 不發「即將到期」通知 | 任務 2 |
| 方案由 10 堂改成 20 堂 | 舊合約仍顯示共 10 堂，會員端也一樣 | 任務 3 |

---

### 任務 1：方案的每堂有效天數

**檔案**
- 修改：`backend/src/db/schema.ts`、`drizzle/schema/init.sql`、`backend/src/routes/membership-plans.ts`、`backend/src/routes/member-plans.ts`
- 測試：`backend/tests/membership-plans.test.ts`、`backend/tests/member-plans.test.ts`

**產出的介面**

```ts
// membershipPlans
daysPerCount: integer('days_per_count').notNull().default(7)
check('membership_plans_days_per_count_valid', sql`${table.daysPerCount} BETWEEN 1 AND 365`)
```

後台與會員端的方案回應都多 `daysPerCount: number`。

**實作要點**
- 欄位設 `NOT NULL DEFAULT 7`，期間制方案也有值但不使用。這樣變更方案類型時不必清空欄位。
- `planFieldsSchema` 加 `daysPerCount: z.number().int().min(1).max(365).optional()`。**不要加 `.default(7)`**，否則 PATCH 會重設（同檔案的註解已說明這個陷阱），預設值交給資料庫。
- 3,650 天的上限在 POST 與 PATCH 都要檢查。PATCH 可能只送其中一欄，須先讀現有的列再合併計算。讀取時沿用該路由現有的 `managerBranchFilter` 範圍。
- 錯誤文字：「堂數 × 每堂有效天數不可超過 3,650 天」。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 建立計次方案，不送天數 | 201，`daysPerCount` 為 7 |
| 建立時送 10 | 201，`daysPerCount` 為 10 |
| 送 0、366、1.5 | 各回 400 |
| 天數為 10 的方案，PATCH 只送 `price` | 200，天數仍為 10 |
| 建立 100 堂、每堂 37 天 | 400，錯誤文字如上 |
| 現有 100 堂、7 天，PATCH 只送 `daysPerCount: 37` | 400，資料庫仍為 7 |
| 現有 10 堂、365 天，PATCH 只送 `classCounts: 11` | 400，資料庫仍為 10 |
| `GET /api/member/plans` | 每個方案有 `daysPerCount` |

- [x] **步驟 2：確認失敗** — `cd backend && bunx vitest run tests/membership-plans.test.ts tests/member-plans.test.ts`
- [x] **步驟 3：實作並重新產生 `init.sql`** — `bun run db:bootstrap-sql > ../drizzle/schema/init.sql`，再重建測試資料庫：`bun run test:db`
- [x] **步驟 4：確認通過**，並執行 `bun run lint && bun run typecheck && bun run typecheck:tests`
- [x] **步驟 5：提交** — `feat(plans): set how many days each lesson is valid`

---

### 任務 2：合約的售出堂數與到期日

**檔案**
- 修改：`backend/src/db/schema.ts`、`drizzle/schema/init.sql`、`backend/src/routes/contracts.ts`、`backend/src/services/contract-resume.ts`（`CONTRACT_RETURNING`）、`backend/src/routes/members.ts`（`MEMBER_CONTRACT_SELECT`）、`backend/src/routes/payment-webhooks.ts`、`backend/src/cron/reminders.ts`、`backend/src/db/seed.ts`、`backend/src/db/seed-demo.ts`
- 測試：`backend/tests/contracts.test.ts`、`backend/tests/contracts-transfer-renew-signature-real-db.test.ts`、`backend/tests/payment-webhook-routes.test.ts`、`backend/tests/cron-real-db.test.ts`

**使用的介面**：任務 1 的 `membershipPlans.daysPerCount`。

**產出的介面**

```ts
// contracts
soldCounts: integer('sold_counts')
check('contracts_sold_counts_valid', sql`${table.soldCounts} >= 0 AND ${table.remainingCounts} <= ${table.soldCounts}`)

// routes/contracts.ts
type PlanTerm = { planType: string; durationMonths: number | null; classCounts: number | null; daysPerCount: number }
function computeContractTerm(plan: PlanTerm, startDate: string, requestedEndDate?: string):
  { endDate: string; remainingCounts: number | null; soldCounts: number | null }
```

合約的列表、明細與寫入回應都多 `soldCounts: number | null`。

**實作要點**
- `PLAN_CONTRACT_SELECT` 加 `daysPerCount`，續約的 `RENEW_PLAN_SELECT` 會一併取得。
- 計次方案沒有指定到期日時，用 `addDays(startDate, classCounts * daysPerCount)`。有指定時維持現狀，用指定的日期。
- 共三處寫入 `contracts`：新增、續約用 `computeContractTerm` 的 `soldCounts`；**轉讓用 `original.remainingCounts`**，期間制時為 `null`。
- 剩 0 堂的合約現在可以轉讓，所以檢查式允許 0。
- 示範資料：`seed.ts` 與 `seed-demo.ts` 的計次合約填上方案堂數，期間制留空。
- **啟用時檢查到期日**：`endDate < localToday()` 回 400「合約已過到期日，請取消草稿後重新建立」。一年有效期時幾乎不會發生，改為 7 天後很容易遇到。條件要放進 `UPDATE` 的 `WHERE`，不只檢查事先讀到的列。
- **線上付款自動啟用**（`payment-webhooks.ts` 收足款項時由 `DRAFT` 改 `ACTIVE`）加上同樣條件：**款項照常入帳，只是不啟用**，由櫃檯處理。webhook 仍須回成功，否則金流會重送。現有的「activated」日誌只在真的啟用時才印。
- **到期提醒**：`runTenantReminders` 的 `due` 加上 `c.start_date <` 臺北今天，避免購買當天就收到「7 天後到期」。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 新增 10 堂、每堂 7 天的合約 | `soldCounts` 10、`remainingCounts` 10，到期日為起始日加 70 天，`originalEndDate` 相同（取代 `contracts.test.ts` 現有「一年」的斷言） |
| 24 堂、每堂 7 天，起始日 2027-01-01 | 到期日 2027-06-18 |
| 指定到期日 | 用指定的日期，`soldCounts` 仍為 10 |
| 新增期間制合約 | `soldCounts` 為 `null`，到期日照月數 |
| 建立後把方案改成 20 堂、10 天 | 原合約的 `soldCounts` 與到期日不變 |
| 續約計次合約 | 新草稿依**目前**方案計算堂數與到期日（修改續約測試現有的「加 12 個月」斷言） |
| 轉讓剩 4 堂的 10 堂合約 | 受讓合約 `soldCounts` 4、`remainingCounts` 4，到期日沿用；原合約 `soldCounts` 仍為 10 |
| 轉讓剩 0 堂的合約 | 200，受讓合約 `soldCounts` 0 |
| 點名扣堂後更正為未到 | 剩餘堂數回到 10，不超過 `soldCounts` |
| 直接寫入剩餘 11、售出 10 | 資料庫拒絕，約束名稱為 `contracts_sold_counts_valid` |
| 啟用昨天到期的已簽名草稿 | 400，狀態仍為 `DRAFT` |
| 啟用今天到期的已簽名草稿 | 200 |
| 昨天到期的草稿，線上付款收足全額 | webhook 回成功，收款為 `COMPLETED`、`paidAmount` 正確，合約仍為 `DRAFT`，會員狀態不變 |
| 今天起始、7 天後到期的合約跑提醒 | 0 則通知 |
| 昨天起始、7 天後到期的合約跑提醒 | 會員收到 1 則 |

- [x] **步驟 2：確認失敗** — `bunx vitest run tests/contracts.test.ts tests/contracts-transfer-renew-signature-real-db.test.ts tests/payment-webhook-routes.test.ts tests/cron-real-db.test.ts`
- [x] **步驟 3：實作**，重新產生 `init.sql` 並重建測試資料庫
- [x] **步驟 4：驗證** — 上述測試、`bun run test --run`、lint、兩個 typecheck；在空白資料庫跑一次 `bun run db:seed`
- [x] **步驟 5：提交** — `feat(contracts): record sold lessons and derive the end date from the plan`
- [x] **步驟 6：推送分支，交第一次稽核**，先不要做任務 3

---

### 任務 3：後台畫面

**檔案**
- 修改：`frontend/apps/admin-web/app/schemas/plan.schema.ts`、`components/PlanForm.vue`、`pages/plans/new.vue`、`pages/plans/[planId]/edit.vue`、`pages/plans/index.vue`、`pages/contracts/new.vue`、`pages/contracts/[contractId].vue`、`pages/members/[memberId]/index.vue`、`composables/usePlans.ts`、`composables/useContracts.ts`、`constants/index.ts`、`constants/audit-labels.ts`
- 修改：`backend/src/routes/contracts.ts`（`CONTRACT_LIST_JOIN_SELECT` 加 `salesPerson: { id, fullName }`）
- 測試：`pages/plans/new.test.ts`、`composables/usePlans.test.ts`、`pages/contracts/new.test.ts`、`pages/contracts/[contractId].test.ts`、`pages/members/[memberId]/index.test.ts`、`backend/tests/contracts.test.ts`

**實作要點**
- 表單欄位 `days_per_count`，標籤「每堂有效天數」，計次方案才顯示。下方即時顯示「10 堂，有效 70 天」。輸入框清空時不顯示 `NaN`。
- `planFormToInput` 只在計次方案送 `daysPerCount`；`planToForm` 讀回現值。新增頁與編輯頁各有自己的初始值與驗證，**兩頁都要改**。
- 新增合約頁的方案預覽加「有效期限」，顯示天數與依起始日算出的到期日。
- 合約明細改為 `剩餘 / soldCounts`；`soldCounts` 為 `null` 時只顯示剩餘堂數，不顯示「/ 0」。
- **購買紀錄**：會員頁已有「合約紀錄」區塊，直接在每張卡片補上簽約日、「剩 4／共 10 堂」與銷售人員，不另做第二份清單。該頁取合約時帶 `limit: 100`，否則超過 20 份時會少列。
- 列表的銷售人員 join 不可改變筆數，沒有銷售人員的合約仍要列出。
- 操作紀錄標籤：`sold_counts` 為「售出堂數」，`days_per_count` 為「每堂有效天數」。

- [ ] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 新增計次方案，改為每堂 10 天 | 送出 `daysPerCount: 10`，畫面顯示「10 堂，有效 100 天」 |
| 新增期間制方案 | 送出的內容沒有 `daysPerCount` |
| 編輯每堂 10 天的方案，只改名稱 | 送出 `daysPerCount: 10` |
| 編輯頁把天數清空 | 不送出，顯示欄位錯誤 |
| 合約明細：售出 10、剩 4、方案現為 20 堂 | 顯示「4 / 10」，沒有 20 |
| 合約明細：`soldCounts` 為 `null`、剩 4 | 顯示「4」，沒有「/ 0」 |
| 會員頁的合約卡片 | 顯示簽約日、剩餘與售出堂數、銷售人員；期間制卡片不顯示堂數 |
| 後端合約列表 | 有銷售人員時帶姓名；沒有時為 `null`，且該合約仍在列表中 |

- [ ] **步驟 2：確認失敗，再實作**
- [ ] **步驟 3：驗證** — `cd frontend && bun run test --run && bun run lint && bun run typecheck`
- [ ] **步驟 4：提交** — `feat(admin): show sold lessons and plan validity`

---

### 任務 4：會員端、端對端測試與開 PR

**檔案**
- 修改：`backend/src/routes/member-contracts.ts`、`frontend/apps/member-app/app/composables/useMemberPlans.ts`、`docs/product-decisions.md`
- 測試：`backend/tests/member-contracts-checkins.test.ts`、`frontend/apps/member-app/app/composables/useMemberPlans.test.ts`
- 新增：`frontend/e2e/25-contract-sold-counts.spec.ts`

**實作要點**
- `totalCounts` 改讀 `contracts.soldCounts`，欄位名稱不變；`null` 時 `usedCounts` 也為 `null`。會員首頁與合約頁都讀這個欄位，不必修改。
- `planTerm` 的計次方案改為「10 堂・70 天內使用」，不再看 `durationMonths`，因為計次合約從來不使用月數。
- 產品決策依現有最大編號往後新增一條：計次合約的有效期由方案的每堂有效天數決定，預設 7 天；合約保存售出堂數。並在決策 3 註記。

- [ ] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 售出 10、剩 4，方案改為 20 堂 | 會員端 `totalCounts` 10、`usedCounts` 6 |
| `soldCounts` 為 `null` | `totalCounts` 與 `usedCounts` 都是 `null` |
| `planTerm`：10 堂、每堂 7 天、月數 6 | 「10 堂・70 天內使用」 |

- [ ] **步驟 2：實作並確認通過**
- [ ] **步驟 3：端對端測試** — 後台建立 4 堂、每堂 10 天的方案 → 新增合約 → 明細顯示「4 / 4」與正確到期日 → 把方案改成 8 堂 → 重新載入仍是「4 / 4」 → 會員頁卡片顯示「剩 4／共 4 堂」
- [ ] **步驟 4：完整驗證** — 前後端全套測試、lint、typecheck、三端端對端測試、`init.sql` 與 `schema.ts` 一致
- [ ] **步驟 5：看畫面** — 方案表單、新增合約、合約明細、會員頁，各看 390、820、1440 寬度與深淺色
- [ ] **步驟 6：提交、推送、開 PR**，先不要合併，把編號交給 Claude 做最終稽核
