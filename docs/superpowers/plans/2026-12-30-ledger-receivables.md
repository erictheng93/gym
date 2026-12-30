# 甲線實作計畫：收支流水帳與分期應收

> **給實作者：** 先讀[總表](2026-12-30-next-batch-overview.md)的共同規則。使用 superpowers:executing-plans 或 superpowers:subagent-driven-development，依序完成並勾選。

**目標：** 店長能登錄與合約無關的收入和所有支出；合約能分期，並看得到應收與逾期。

**做法：** 每一筆錢只存一張表。合約的收款與退款仍在 `payments`；其他收入和支出放新表 `ledger_entries`。收支頁把兩張表合併讀取，不複製。分期放 `contract_receivables`，只存到期日與金額，**已收多少一律由合約的 `paid_amount` 依到期日先後推算**，不另存分配結果，所以作廢、線上付款都不會讓兩邊對不起來。

**技術：** Hono、Drizzle、PostgreSQL 17、Zod 4、Nuxt 4、Vitest、Playwright。不加套件。

**依據：** D1（業主 2026-12-30 核定）；決策 46、71、81、83、97、98、123。

## 本計畫的限制

- 金額計算沿用 `toCents`，不用浮點數相加。
- 新增與修改限店長、管理員（`requireRole('admin','manager')`）。櫃檯可照既有權限收合約款項，不能退款、沖銷或看收支頁。
- 日期一律是臺北日曆日。逾期＝到期日早於今天。

## 開工後確認的規則（2026-12-30，主導 session 回覆）

1. 應收清單的讀取權限與現有收款相同，櫃檯可看所屬分店；排分期、改日期、沖銷限店長以上。
2. `state = open` 包含沒排分期但有未付金額的 `ACTIVE`、`PAUSED` 合約，推算成一筆「未排期」（`id`、`dueDate` 為 `null`），不算逾期。`GET /contracts/:id/receivables` 相同，付清回空陣列。`ended` 只列有分期的合約。`DRAFT` 不列。沒有分期的合約收款不需要 `receivableId`。
3. 「已確認」的收支日期不可晚於今天，待確認改為已確認時也檢查；「待確認」可以是未來日期。
4. 作廢收支須送 `expectedStatus`，與目前狀態不符回 409。
5. 有沖銷的合約未付清就不能轉讓，沿用現有規則（寫進決策 128）。
6. 已排分期的合約不能還原「啟用」，訊息說明須先還原排分期。
7. 到期日順序：`PUT` 的各期到期日必須嚴格遞增；`PATCH` 的新日期必須晚於前一期、早於後一期，否則 400 並說明原因。只在 API 檢查，不加資料庫唯一限制，因為匯入的舊資料可能有同日的兩期。

## 本批不做

舊資料匯入與重複比對、會員端顯示分期、催收通知、分類自訂、附件、會計結帳、營運儀表板改版。

## 最容易出錯的情況

| 情況 | 正確行為 | 任務 |
|---|---|---|
| 兩個視窗同時收同一期最後 2,500 | 一筆 201、一筆 400，不會流到下一期 | 4 |
| 應收 2,500 卻收 2,501 | 400，不新增付款 | 4 |
| 收 1,500 後，逾期算成整期 4,000 | 逾期 2,500 | 3 |
| 作廢誤登的收款 | 應收自動恢復，不需另外修正 | 4 |
| 退款 1,000 | 淨收減少；**應收不會增加** | 4 |
| 合約已到期或取消，仍有未收 | 列在「已結束待處理」，不算逾期；店長可收款或沖銷 | 3、4 |
| 合約退款被再記成一筆支出 | 沒有「退費」分類，後端拒絕未知分類 | 1 |
| A 店長查 B 店收支或匯出 | 看不到、不外洩筆數 | 1 |

---

### 任務 1：收支表與 API

**檔案**　修改 `backend/src/db/schema.ts`（放在 `payments` 後）、`drizzle/schema/init.sql`、`audit-tables.ts`、`backend/tests/helpers.ts`、`backend/src/app.ts`、`services/export.ts`、`audit-labels.ts`、`services/revert/`；新增 `backend/src/routes/ledger.ts`、`backend/tests/ledger.test.ts`。

**產出的介面**

```ts
LEDGER_DIRECTION = ['INCOME', 'EXPENSE']
LEDGER_STATUS = ['PENDING', 'CONFIRMED', 'VOIDED']
LEDGER_CATEGORY = {
  INCOME: ['SINGLE_ENTRY', 'VENUE_RENTAL', 'OTHER_INCOME'],              // 單次入場、場地租借、其他收入
  EXPENSE: ['MARKETING', 'SUPPLIES', 'UTILITIES', 'MAINTENANCE', 'OTHER_EXPENSE'], // 行銷廣告、耗材採購、水電瓦斯、維修保養、其他支出
}
ledgerEntries = pgTable('ledger_entries', { id, tenantId 不可空, branchId 不可空, direction, category varchar(30),
  amount numeric(12,2), description varchar(500) 不可空, entryDate date, paymentMethod（沿用 PAYMENT_METHOD）,
  status 預設 'CONFIRMED', voidReason varchar(500), createdBy → employees 可空, createdAt, updatedAt })
check amount > 0；check (status = 'VOIDED') = (void_reason IS NOT NULL)；index (branch_id, entry_date)
```

| API | 行為 |
|---|---|
| `GET /api/ledger` | 合併清單。篩選 `branchId, from, to, direction, category, method, status, page, limit`。每列有 `source: 'LEDGER' \| 'CONTRACT'`；合約列另有 `contractId, contractNo, memberName` |
| `GET /api/ledger/summary` | 同樣的篩選，回傳 `{ contractIncome, contractRefund, otherIncome, expense, net, pendingIncome, pendingExpense }` |
| `GET /api/ledger/export` | 與清單相同的篩選與欄位，`csv`／`xlsx`；沿用 `EXPORT_ROW_LIMIT` 與 `recordExport` |
| `POST /api/ledger` | 新增，沿用 `runIdempotent` |
| `PATCH /api/ledger/:id` | 只能改 `PENDING`，也用來確認入帳 |
| `POST /api/ledger/:id/void` | 需 `reason`、`expectedStatus`；狀態不符或已作廢回 409 |

**實作要點**
- 清單用 SQL `UNION ALL` 後再篩選、排序與分頁，不在程式裡合併兩份結果。
- `payments` 只取 `COMPLETED`（顯示為已確認）與 `VOIDED`。`PENDING`、`FAILED` 是金流訂單，不列入。方向為 `INCOME` 或 `REFUND`，分類為 `CONTRACT_PAYMENT`、`CONTRACT_REFUND`。
- `net = contractIncome − contractRefund + otherIncome − expense`，只算已確認。
- 已確認的列不能改，只能作廢後重登。`PATCH`、作廢都把狀態放進 `UPDATE ... WHERE`，不先讀後寫。
- 還原「新增」改為作廢（理由「由操作紀錄還原」），不刪列。其他還原走通用流程。
- 他店、他租戶的列一律 404。

**測試**

| 測試 | 斷言 |
|---|---|
| F01：收入 1,200、支出 300、待確認收入 500 | `net = 900`、`pendingIncome = 500`；沒有新增 `payments`、佣金不變 |
| 合約收 1,000、退 200 | 清單有兩列 `CONTRACT`；`contractIncome 1000`、`contractRefund 200` |
| 分類與方向不符、未知分類、金額 0 或三位小數 | 400 |
| 櫃檯、教練、副店長讀寫 | 403 |
| A 店長篩 `branchId = B` | 空清單；匯出只有標題列 |
| 同一待確認列同時確認與作廢 | 一個成功、一個 409 |
| 臺北 00:30 的合約收款 | 落在臺北當天 |
| 匯出列數與金額 | 與清單逐筆相同；以 `=` 開頭的說明不會變成公式 |

Commit：`feat(ledger): record income and expenses outside contracts`

### 任務 2：後台收支頁

**檔案**　新增 `frontend/apps/admin-web/app/pages/payments/ledger.vue`、`composables/useLedger.ts` 與測試；修改 `layouts/default.vue`（「收款管理」下加「收支明細」）、`utils/staff-navigation.ts`。

- 上方四張數字卡：收入、退款、支出、淨額；待確認另列一行，不加進淨額。
- 清單、篩選、匯出、新增、確認、作廢。合約列只能點進合約，沒有編輯鈕。
- 手機寬度改為分行排列，不橫向捲動。
- 櫃檯看不到選單；直接輸入網址也進不去。

**測試**　數字卡與 API 一致；篩選條件會帶到匯出；作廢沒填理由不能送出；載入中切換篩選時只顯示最後一次結果。

Commit：`feat(admin): add the income and expense page`

### 任務 3：分期表與推算

**檔案**　修改 `schema.ts`、`init.sql`、`audit-tables.ts`（範圍循 `contract_id`）、`helpers.ts`、`audit-labels.ts`；新增 `backend/src/services/contract-receivables.ts`、`backend/src/routes/receivables.ts`、`backend/tests/receivables.test.ts`；修改 `routes/contracts.ts`。

**產出的介面**

```ts
contractReceivables = pgTable('contract_receivables', { id, tenantId, contractId, dueDate date, amount numeric(12,2),
  writtenOffAmount numeric(12,2) 預設 0, writtenOffReason varchar(500), writtenOffAt, writtenOffBy → employees 可空, createdAt, updatedAt })
check amount > 0；check written_off_amount BETWEEN 0 AND amount

type ReceivableState = { id: string | null; dueDate: string | null; amount: string; paid: string; writtenOff: string; outstanding: string; overdue: boolean };
receivableStates(contract: { totalAmount; paidAmount; status }, rows, today): ReceivableState[]
```

**推算方法**（這段是規則，照做）
1. `base = totalAmount − 各期 amount 合計`，是排分期前就已收的部分。
2. 先用 `paidAmount` 抵 `base`；不足時，差額列成第一筆「未排期」（`id` 與 `dueDate` 為 `null`）。
3. 剩下的依 `(due_date, id)` 逐期抵，每期最多抵 `amount − writtenOffAmount`。
4. `outstanding = amount − writtenOffAmount − 已抵`。只有 `ACTIVE`、`PAUSED` 合約才會有 `overdue`。

| API | 行為 |
|---|---|
| `GET /api/contracts/:id/receivables` | 上述推算結果 |
| `PUT /api/contracts/:id/receivables` | `{ items: [{ dueDate, amount }], expectedPaidAmount }`。合約須為 `ACTIVE`；1–24 期；到期日嚴格遞增；合計必須等於未付金額；`expectedPaidAmount` 不符回 409。已有任何一期收過款或沖銷就不能整份重排 |
| `PATCH /api/receivables/:id` | 店長以上，改尚未收清那期的到期日，須填理由，且須介於前後兩期之間 |
| `POST /api/receivables/:id/write-off` | 店長以上，`{ reason, expectedOutstanding }`；沖銷該期剩餘全部。金額已變回 409 |
| `GET /api/receivables` | `state = open \| overdue \| ended`、`branchId`、分頁。`ended` 是 `EXPIRED`、`CANCELLED` 仍有未收者。附合計 |

所有寫入先 `FOR UPDATE` 鎖合約，再動分期。改到期日的理由記在稽核事件。還原「排分期」只在完全沒收款時允許；沖銷可還原。

**測試**

| 測試 | 斷言 |
|---|---|
| F02：10,000 分 4,000＋6,000，今天在兩期之間，收 1,500 | 應收 8,500、逾期 2,500 |
| 再收 2,500 | 應收 6,000、逾期 0，兩個到期日都在 |
| 總額 3,000 已收 1,000，再排兩期各 1,000 | 可排；兩期都未收 |
| 合計差 1 分 | 400 |
| 作廢排分期前的那筆收款 | 出現「未排期 1,000」，總應收正確 |
| 收 1,500 後沖銷第一期 | 沖銷 2,500；下一筆收款抵第二期 |
| 沖銷與收款同時送出 | 其中一個被拒，金額守恆 |
| 合約到期 | 移到 `ended`，不算逾期 |
| 櫃檯沖銷；他店長讀取 | 403；404 |
| 已收清第一期後，把第二期改到第一期之前 | 400，各期狀態不變 |
| 沒排分期、未付清的有效合約 | 列在 `open`，一筆「未排期」，不算逾期 |

**完成任務 3 後推送，傳訊給主導 session 作期中稽核，不用等，繼續任務 4。**

Commit：`feat(contracts): schedule instalments and track what is due`

### 任務 4：依分期收款

**檔案**　修改 `backend/src/api-contracts/admin-writes.ts`、`routes/payments.ts`、`routes/payment-webhooks.ts`；`frontend/.../pages/payments/new.vue`、`pages/contracts/[contractId].vue`、`pages/payments/index.vue`；相關測試。

- `createPaymentSchema` 加選用的 `receivableId`（uuid 或 `null`）。合約有分期時**必填**，而且必須等於目前最早未收清的那一筆；金額不得超過它的 `outstanding`。沒有分期的合約不變。
- 檢查放在鎖住合約之後。`receivableId` 只用來核對，不寫進 `payments`。
- 收款狀態放寬：`ACTIVE` 不變；`PAUSED` 有分期可收；`EXPIRED`、`CANCELLED` 有分期未收時，限店長以上可收。`TRANSFERRED` 一律拒絕。
- 收款不會讓已結束的合約恢復有效。
- 收款頁帶出目前這期與可收上限。合約明細加「分期」區塊：排分期、改日期、沖銷。收款管理加「應收」分頁：未到期、逾期、已結束待處理。
- **線上付款漏洞**：webhook 全額付清時，若系統設定要求簽名而合約沒有簽名，就保留草稿，**款項照常入帳**，與過期草稿的現有處理相同。與 `POST /:id/activate` 共用同一個判斷，不要複製規則。

**測試**

| 測試 | 斷言 |
|---|---|
| F03：兩個請求同時收最後 2,500（不同冪等鍵） | 一筆付款；`paid_amount` 加 2,500；佣金基數加 2,500 |
| 相同冪等鍵重送 | 不新增 |
| 收 2,501；沒帶或帶錯 `receivableId` | 400 |
| F06：收 4,000 退 1,000 | 淨收 3,000，應收不變，獨立支出 0 |
| 作廢收款；重複作廢；櫃檯退款 | 應收恢復；被拒；403 |
| 櫃檯收已到期合約 | 403；店長 201，合約仍為已到期 |
| webhook 付清未簽名草稿 | 付款完成、合約仍為 `DRAFT`；已簽名者照常啟用 |

Commit：`feat(payments): collect against the earliest unpaid instalment`

### 任務 5：端對端、文件與 PR

- 新增 `frontend/e2e/28-ledger-receivables.spec.ts`：排兩期 → 收部分 → 逾期數字 → 沖銷 → 收支頁看到同一筆收款且只算一次。
- 檢查 390、820、1440 寬與深淺色；375 × 667 時對話框的送出鈕可捲到。
- `docs/product-decisions.md` 新增 **127**（每筆錢只存一張表）與 **128**（分期、抵帳順序、沖銷、已結束合約的收款權限）。
- 跑後端與前端全部測試、lint、型別檢查、`db:bootstrap-sql` 比對，再開 PR。把本計畫放進任務 1 的 commit。

Commit：`test(e2e): cover instalments and the ledger`
