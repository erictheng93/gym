# 決策 93、94（回溯離職日、早於薪資期別的佣金）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 儲存離職日時列出已核准／已發放而多付底薪的月份（決策 93）；佣金所屬月份已掉出薪資期別、卻沒進過任何已核准薪資單的收款、退款與作廢，改計入薪資期別的第一個月（決策 94）。

**Architecture:** 93 是一個唯讀查詢，掛在員工 PATCH／DELETE 的回應上，前端用對話框顯示；另外讓核准時比對底薪，避免過期的待核准單照舊底薪核准。94 分三處：觸發器不再把新款項記到期別之外的月份；`calculateSalaries` 把「逾期未入帳」的項目併入期別第一個月；核准該月時把收款的 `commission_period` 改寫成該月，之後退款才找得到當初發放的費率。不加資料表、不加欄位、不需遷移。

**Tech Stack:** Hono + Drizzle + PostgreSQL（plpgsql 觸發器）、Nuxt 4 admin-web、Vitest、bun。

**Spec:** `docs/product-decisions.md` 決策 93、94（相關：80、81、83、84、85、89）

## Global Constraints

- 套件管理一律用 bun。每個 Task 一個 commit，先寫失敗的測試並確認失敗，再實作。
- commit 與 PR 不加任何 Claude 署名。
- 錯誤訊息與 UI 文字用繁體中文，識別字用英文。前端照 `docs/UIUX-DESIGN-SYSTEM.md`，用既有的對話框元件，不新做。
- 已核准或已發放的薪資單，任何路徑都不可改寫金額。
- 行號是 2026-12-15 `main` 的位置，以函式名為準。
- 名詞：**期別** = `payrollWindow()` 的 `first`～`last`（當月與前兩個月）。**已結** = 狀態 `APPROVED` 或 `PAID`。**closed** = 該員工已結薪資單的最大 `period`（沒有則為空字串）。**逾期月份** = `< first` 且 `> closed` 的佣金月份。**死單** = `period < first` 的 `PENDING` 薪資單（再也無法核准）。

## Review Focus

1. 逾期項目只付一次：核准期別第一個月後，重算後面的月份不可再出現同一筆。
2. 從沒發過佣金的逾期收款被作廢，不可產生扣回。
3. 逾期收款發放後才退款，扣回費率 = 當初發放的費率，不受之後調整費率影響。
4. 死單上的結轉不可和併入的逾期項目重複抵扣。
5. 回溯離職日後，任何已結薪資單的 `base_salary`、`net_salary` 一個數字都不變。

---

### Task 1: 決策 93 後端：多付底薪清單與核准前的底薪比對

**Files:**
- Create: `backend/src/services/payroll-base.ts`
- Modify: `backend/src/routes/hr-payroll.ts`（`resignedOn`、`baseSalaryFor` 搬走改成 import；`approveSalaries`）
- Modify: `backend/src/routes/employees.ts`（`app.patch('/:id')`、`app.delete('/:id')`）
- Test: `backend/tests/employees.test.ts`、`backend/tests/payroll-commission-clawback.test.ts`

**Interfaces:**
- Produces（`payroll-base.ts`）：
  - `resignedOn`、`baseSalaryFor`：原樣從 `hr-payroll.ts` 搬過來並 export。
  - `overpaidSalaries(exec: typeof db | DbTransaction, employeeId: string): Promise<{ period: string; status: 'APPROVED' | 'PAID'; baseSalary: number; expectedBaseSalary: number }[]>`
    讀員工目前的 `status`、`basicSalary`、`resignedOn`，再讀該員工所有已結薪資單，回傳 `Number(slip.baseSalary) > baseSalaryFor(emp, slip.period)` 的那幾張，依 `period` 排序。員工不是 `RESIGNED` 時回 `[]`。
- API：`PATCH /api/employees/:id` 的 `data` 與 `DELETE /api/employees/:id` 的回應都多一個 `overpaidSalaries`（同上形狀）。呼叫者 `canSeeSalary(user, id)` 為 false 時，`baseSalary`、`expectedBaseSalary` 回 `null`，月份與狀態照列。

- [ ] **Step 1: 寫失敗的測試**

`employees.test.ts`（員工底薪 30000，直接用 db 插入三張薪資單：`first` APPROVED、`last` PAID、`month` PENDING，`baseSalary` 都是 `'30000'`；`first`/`last`/`month` 的算法照 `payroll-commission-principle.test.ts:14-16`）：

```ts
it('decision 93: lists approved and paid months overpaid by a back-dated resign date, and rewrites none', async () => {
  const res = await api.patch(`/api/employees/${id}`, { status: 'RESIGNED', resignDate: first + '-15' });
  const days = new Date(Date.UTC(+first.slice(0, 4), +first.slice(5), 0)).getUTCDate();
  expect((await res.json()).data.overpaidSalaries).toEqual([
    { period: first, status: 'APPROVED', baseSalary: 30000, expectedBaseSalary: Math.round(30000 * 15 / days) },
    { period: last, status: 'PAID', baseSalary: 30000, expectedBaseSalary: 0 },
  ]);
  // 三張薪資單的 baseSalary、netSalary 與測試前完全相同（含 PENDING：儲存離職日本身不重算）
});
it('decision 93: an empty list when no closed slip is overpaid', ...);        // 離職日 = 今天、無已結薪資單 → []
it('decision 93: hides the amounts from a caller who may not see salary', ...); // vice_manager → 金額為 null，period/status 照列
it('decision 93: archiving reports the current month when it is already approved', ...); // DELETE，當月 APPROVED 30000 → 列出當月
```

`payroll-commission-clawback.test.ts`：

```ts
it('decision 93: a pending slip takes the new resign date on recalculation and cannot be approved before it', async () => {
  await db.update(employees).set({ basicSalary: '30000' }).where(eq(employees.id, coach));
  const slip = await generate(month);                       // baseSalary '30000.00'
  await db.update(employees).set({ status: 'RESIGNED', resignDate: last + '-15' }).where(eq(employees.id, coach));
  const res = await api.post(`/api/payroll/salary-records/${slip.id}/approve`, {});
  expect(res.status).toBe(409);
  expect((await res.json()).error).toBe('底薪或離職日有變動，請先重新計算再核准');
  expect((await generate(month)).baseSalary).toBe('0.00');
  expect((await api.post(`/api/payroll/salary-records/${slip.id}/approve`, {})).status).toBe(200);
});
```

- [ ] **Step 2: 跑測試確認失敗**

Run: `cd backend && bun run test -- tests/employees.test.ts tests/payroll-commission-clawback.test.ts`
Expected: 新增的測試 FAIL（`overpaidSalaries` undefined；核准回 200）。

- [ ] **Step 3: 實作**

1. 建 `payroll-base.ts`，搬 `resignedOn`、`baseSalaryFor`，寫 `overpaidSalaries`。
2. `employees.ts` PATCH：更新成功後，若更新後狀態是 `RESIGNED` 且 `data.status !== undefined || data.resignDate !== undefined`，呼叫 `overpaidSalaries(db, id)`，否則 `[]`。DELETE：在同一個 transaction 內、更新之後呼叫。
3. `approveSalaries`：`slips` 多選 `baseSalary`；比對式加 `&& row.baseSalary === slip.baseSalary`。佣金、獎金、結轉都相同而只有底薪不同時，`reason` 用 `'底薪或離職日有變動，請先重新計算再核准'`。

- [ ] **Step 4: 跑測試確認通過**

Run: `cd backend && bun run test -- tests/employees.test.ts tests/payroll-commission-clawback.test.ts tests/payroll-commission-principle.test.ts tests/payroll-incentives.test.ts`
Expected: 全 PASS。

- [ ] **Step 5: Commit** — `feat(payroll): 回溯離職日時列出已核准薪資單多付的底薪（決策 93）`

---

### Task 2: 決策 93 前端：儲存後的追回提示

**Files:**
- Modify: `frontend/apps/admin-web/app/composables/useEmployees.ts`
- Modify: `frontend/apps/admin-web/app/pages/hr/employees/[employeeId]/edit.vue`（`handleSubmit`，約 244 行起）
- Modify: 呼叫 `deleteEmployee` 的頁面（`grep -rn deleteEmployee frontend/apps/admin-web/app`）
- Test: `frontend/apps/admin-web/app/composables/useEmployees.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `overpaidSalaries`。
- Produces: `ApiEmployee.overpaidSalaries?: OverpaidSalary[]`；`deleteEmployee(id): Promise<OverpaidSalary[] | null>`（失敗回 `null`；空陣列在 JS 是 truthy，既有的 `if (await deleteEmployee(id))` 不用改）。

- [ ] **Step 1: 寫失敗的測試**：`deleteEmployee` 成功時回傳回應裡的 `overpaidSalaries`，失敗回 `null`。
- [ ] **Step 2: 跑** `cd frontend && bun run test -- useEmployees` → FAIL。
- [ ] **Step 3: 實作**

`edit.vue` 與封存流程：清單非空時，**先顯示對話框、按下「我知道了」才離開頁面**（不可只用會自動消失的 toast）。文案固定：

- 標題：`已核准的薪資單不會自動修改`
- 內文：`以下月份的薪資單已核准或已發放，離職日變更後底薪多付，請手動追回：`
- 每列：`{period}（{已核准|已發放}）　已付底薪 NT$ {baseSalary}　應付 NT$ {expectedBaseSalary}　多付 NT$ {差額}`；金額為 `null` 時只顯示月份與狀態。
- 按鈕：`我知道了`

- [ ] **Step 4: 跑** `cd frontend && bun run test -- useEmployees && bun run typecheck && bun run lint` → PASS。
- [ ] **Step 5: Commit** — `feat(admin): 離職日儲存後提示需手動追回的底薪（決策 93）`

---

### Task 3: 決策 94 觸發器：新款項不再記到期別之外

**Files:**
- Modify: `backend/src/db/audit-triggers.sql:128,135`（`capture_commission` 的兩個呼叫點）
- Test: `backend/tests/payroll-commission-clawback.test.ts`

**Interfaces:**
- Produces: 新完成的收款與退款部分，`commission_period` 一律 `>= first`。作廢分支（`:139-141`）**不動**。

- [ ] **Step 1: 寫失敗的測試**

```ts
it('decision 94: posts a receipt dated before the payroll window to the first open window month', async () => {
  await configure(5, before + '-01');   // 起算日早於期別；before = first 的前一個月
  const [row] = await db.insert(payments).values({ ...payment, amount: '1000', paymentDate: at(before + '-10') }).returning();
  expect(row.commissionPeriod).toBe(first);
  expect((await generate(first)).commission).toBe('50.00');
});
it('decision 94: a receipt dated before the commission start date still earns nothing', ...); // 起算日 first-01、收款 before-10 → commission '0.00'
```

- [ ] **Step 2: 跑** `cd backend && bun run test -- tests/payroll-commission-clawback.test.ts` → FAIL（`commissionPeriod` 是 `before`）。

- [ ] **Step 3: 實作**

`capture_commission` 的 `DECLARE` 加：

```sql
window_first text := to_char((now() AT TIME ZONE 'Asia/Taipei') - interval '2 months','YYYY-MM');
```

兩個新增款項的呼叫點把 `month` 換成 `greatest(month, window_first)`。作廢分支仍傳 `OLD.commission_period`：沒發過佣金的舊收款作廢時必須維持「直接消失」，套了下限會變成扣回沒發過的錢。套用：`cd backend && bun run src/db/install-audit-triggers.ts`（照該檔既有的執行方式）。

- [ ] **Step 4: 跑全部薪資測試** `bun run test -- tests/payroll-` → PASS。既有測試若插入早於期別的款項而預期「不計」，那是決策 94 推翻的舊行為，改預期值並在 commit 訊息列出。
- [ ] **Step 5: Commit** — `feat(payroll): 早於薪資期別的新款項記入期別內第一個未結月份（決策 94）`

---

### Task 4: 決策 94 計算：逾期未入帳的佣金併入期別第一個月

**Files:**
- Modify: `backend/src/routes/hr-payroll.ts`（`commissionActivity`、`calculateSalaries` 的 `sales`、`approveSalaries`）
- Test: `backend/tests/payroll-commission-clawback.test.ts`

**Interfaces:**
- Produces（檔內 helper）：`lateMonth(col: SQL, tenantId: string, employee: SQL = sql\`employees.id\`): SQL`，展開為
  `(col < ${first} and col > coalesce((select max(period) from salary_records where employee_id=${employee} and tenant_id=${tenantId} and status in ('APPROVED','PAID')), ''))`。

規則（只在 `period === payrollWindow().first` 時生效；其他月份的計算完全不變）：

| 位置 | 改動 |
|---|---|
| `entries`（收款／作廢列） | `month`、`rated` 都改成 `case when lateMonth(p.commission_period) then ${period} else p.commission_period end` |
| `entries`（退款部分列） | `part.period` 同樣改寫；`rated` 用 `receipt.commission_period` 套同一個 case |
| `prior` | 加條件 `and (status in ('APPROVED','PAID') or period >= ${first})`：死單不當結轉基準 |
| `priced` 的 `original` join | 加同一個條件：死單上的費率不採用 |
| `commissionActivity` | 多一個 `or`：該員工有 `lateMonth` 的收款（COMPLETED 且費率 > 0，或 VOIDED）或退款部分 |
| `approveSalaries` | 核准 `period === first` 的薪資單時，**在把狀態改成 APPROVED 之前**執行：`update payments set commission_period=${first} where tenant_id=… and commission_employee_id=${slip.employeeId} and type='INCOME' and status='COMPLETED' and lateMonth(commission_period, tenantId, sql\`${slip.employeeId}\`)` |

為什麼這樣就夠：觸發器保證入帳當下的月份一定 `> closed`，所以「沒進過已結薪資單」等於「月份 `> closed`」。逾期月份存在時 `closed < first`，期別三個月都還沒結，而 `commissionActivity` 讓既有的依序核准規則（決策 84）擋住後面的月份，所以「下一張未核准的薪資單」必然是 `first`。核准後 `closed = first`，逾期月份自動變成空集合，不會付第二次。改寫 `commission_period` 只為了費率：之後的退款透過 `applied`（= `first` 這張已結薪資單）取得當初發放的費率。

- [ ] **Step 1: 寫失敗的測試**

模擬「放到過期」：款項先正常插入，再 `db.update(payments).set({ commissionPeriod: before })`（只改這一欄不會觸發 `capture_commission`）。每個測試開頭 `await configure(5, before + '-01')`。

```ts
it('decision 94: pays an aged-out receipt once, in the first window month', async () => {
  // 收款 1000，commissionPeriod 改成 before
  expect((await generate(first)).commission).toBe('50.00');
  expect((await generate(last)).commission).toBe('0.00');
  await approve(first);
  // 該筆 payments.commissionPeriod === first
  expect((await generate(last)).commission).toBe('0.00');
});
it('decision 94: claws an aged-out receipt back at the rate it was paid at', async () => {
  // 同上並 approve(first)；setRate(10)；今天退款 400
  expect(await generate(last)).toMatchObject({ commission: '0.00', commissionCarry: '20.00' });   // 5% × 400，不是 40
});
it('decision 94: refuses to approve a later month before the first window month takes the aged-out commission', async () => {
  // 逾期收款存在；直接核准 last → 409，error 含 `請先核准 ${first} 的薪資單`
});
it('decision 94: gives a resigned seller a slip for an aged-out receipt', async () => {
  // 員工 RESIGNED、resignDate 在 before 月；POST /generate { period: first } → generated: 1，commission '50.00'，baseSalary '0.00'
});
it('decision 94: voiding an aged-out receipt that was never paid claws nothing back', async () => {
  // 逾期收款 → status 改 VOIDED → generate(first) 的 commission '0.00'、commissionCarry '0.00'
});
it('decision 94: a dead pending slip neither hides the aged-out receipt nor offsets its carry twice', async () => {
  // 直接插入 before 月 PENDING 薪資單（commission '50.00'、commissionCarry '0.00'、commissionPercent '5.00'）
  // 再插入 before 的前一個月 APPROVED 薪資單，commissionCarry '30.00'
  expect((await generate(first)).commission).toBe('20.00');   // 50 − 30
});
it('decision 94: an aged-out refund part is clawed back in the first window month', async () => {
  // before 的前一個月發過的收款 1000（該月薪資單 PAID、5%，所以 closed < before）；退款 400 的 commission_clawback[].period 改成 before
  expect(await generate(first)).toMatchObject({ commission: '0.00', commissionCarry: '20.00' });
});
```

- [ ] **Step 2: 跑** `cd backend && bun run test -- tests/payroll-commission-clawback.test.ts` → 新測試 FAIL。
- [ ] **Step 3: 照上表實作。**
- [ ] **Step 4: 跑** `cd backend && bun run test -- tests/payroll- tests/hr-tenant-scope.test.ts && bun run typecheck && bun run lint` → PASS。`payroll-commission-principle.test.ts` 的不變式測試（156 行）必須原樣通過，不可改它的預期值。
- [ ] **Step 5: Commit** — `feat(payroll): 逾期未入帳的佣金併入期別第一個月並沿用發放費率（決策 94）`
