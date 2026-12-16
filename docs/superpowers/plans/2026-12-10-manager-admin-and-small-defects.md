# 店長管理職稱與底薪、團課點名與小缺陷 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 完成決策 43 剩下的兩項（店長管理職稱、設定員工底薪），修掉「方案關閉團課後已確認預約無法點名」，以及退款頁與會員端的四個小缺陷。

**Architecture:** 全部是既有路由與頁面上的小改動，沒有新資料表、沒有資料遷移。店長管理職稱沿用上一份計畫的 `outranksActor`，多接受一個「尚未存檔的職稱內容」作為比較對象。

**Tech Stack:** Hono + Drizzle + PostgreSQL、Nuxt 4（admin-web、member-app）、Vitest、bun。

**Spec:** `docs/product-decisions.md`（決策 40–43、48、51）

## Global Constraints

- 套件管理一律用 bun。
- 每個 Task 一個 commit，先寫失敗的測試並確認它失敗，再實作。
- commit 與 PR 不加任何 Claude 署名。
- 錯誤訊息與 UI 文字用繁體中文，識別字用英文。
- 前端改動只動既有元件的條件與文字，不新增樣式。
- 計畫裡的行號是 2026-12-10 `main`（合併 PR #178 之後）的位置，以函式名與字串為準。

## Review Focus

1. 店長把**自己的職稱**加上自己原本沒有的權限 → 必須 403（否則 H1 重開）。
2. 店長修改或刪除**權限高於自己的職稱** → 必須 403。
3. 店長改**自己的底薪** → 仍然 403（`SELF_LOCKED_FIELDS` 不可因為放寬角色而失效）。
4. 計次合約的點名與未到扣堂行為不可改變（Task 3 只動期間制）。
5. 會員今天稍晚才開始的課仍要列出；只排除已經開始的。

---

### Task 1: 店長管理職稱（決策 43）

**Files:**
- Modify: `backend/src/services/account-protection.ts`（`outranksActor`）
- Modify: `backend/src/routes/job-titles.ts`（POST、PATCH、DELETE）
- Modify: `backend/src/middleware/staff-permissions.ts`（決策 43 的放行那一行）
- Modify: `frontend/apps/admin-web/app/composables/hr/useHrAccess.ts`（`canManageTitles`）
- Modify: `frontend/apps/admin-web/app/pages/hr/job-titles/new.vue`、`[id]/edit.vue`（「僅總部管理員可管理職位」文字）
- Test: `backend/tests/permission-escalation.test.ts`、`frontend/apps/admin-web/app/pages/hr/job-titles/job-titles.test.ts`

**Interfaces:**
- Produces: `outranksActor` 的 `target` 多一種形式
  `{ title: { level: number | null | undefined; permissionsConfig: unknown } }`，
  比較規則與既有的 `{ jobTitleId }` 相同（等級不可高於自己、每一項為 `true` 的權限自己都要有）。
  `level` 為 `undefined` 視為 0（資料庫預設值）。

**已替你決定的事：**
- 職稱是整個場館共用的，店長改職稱會影響其他分店同職稱的員工。依決策 41（店長是場館最高權限）接受，不加分店限制。
- 店長的規則，admin 不受限：
  - 新增：送出的 `level` 與 `permissionsConfig` 不可高於自己。
  - 修改：**修改前**的職稱不可高於自己，**修改後**的結果（原值套上這次送出的欄位）也不可高於自己。
  - 刪除：該職稱不可高於自己。
  - 全部用同一則訊息 403：`不可管理權限高於自己的職稱`。
- 與「自己原本的權限」比較時，用的是資料庫目前的值，所以店長替自己的職稱加權限會被擋。
- `staff-permissions.ts` 裡「Decision 43」那一行的資源清單加上 `'job-titles'`，店長不需要職稱設定裡的 `employees` 權限就能管理職稱。

- [ ] **Step 1: 寫失敗的測試**（`permission-escalation.test.ts`，沿用檔內的 `managerToken`、`patch`、`authRequest`）

```ts
it('lets a manager manage titles up to their own authority (decision 43)', async () => {
  const post = (body: object) => authRequest('/api/job-titles', { method: 'POST', token: managerToken, body: JSON.stringify(body) });
  const del = (id: string) => authRequest(`/api/job-titles/${id}`, { method: 'DELETE', token: managerToken });

  // 自己有的權限、等級不高於自己 → 可以
  const ok = await post({ code: 'MGR-OK', name: 'Assistant', permissionsConfig: { members: { read: true } } });
  expect(ok.status).toBe(201);
  const { id } = (await ok.json()).data;

  // 等級高於自己、或帶自己沒有的權限 → 403
  expect((await post({ code: 'MGR-HI', name: 'High', level: 100 })).status).toBe(403);
  expect((await post({ code: 'MGR-WIDE', name: 'Wide', permissionsConfig: { members: { delete: true } } })).status).toBe(403);

  // 修改：加上自己沒有的權限 → 403；改名稱 → 200
  expect((await patch(`/api/job-titles/${id}`, managerToken, { permissionsConfig: { members: { delete: true } } })).status).toBe(403);
  expect((await patch(`/api/job-titles/${id}`, managerToken, { name: 'Assistant 2' })).status).toBe(200);

  // 自己的職稱：加權限 → 403
  expect((await patch(`/api/job-titles/${MANAGER_TITLE_ID}`, managerToken, { permissionsConfig: { members: { read: true, delete: true } } })).status).toBe(403);

  // 高於自己的職稱：改名與刪除都 403，資料不變
  const [senior] = await db.insert(jobTitles).values({ code: 'MGR-SR', name: 'Senior', level: 100, tenantId: TEST_TENANT_ID }).returning();
  expect((await patch(`/api/job-titles/${senior.id}`, managerToken, { name: 'x' })).status).toBe(403);
  expect((await del(senior.id)).status).toBe(403);
  expect((await del(id)).status).toBe(200);
});
```

`MANAGER_TITLE_ID` 用檔內店長員工實際連結的職稱；`members.delete` 要是該店長沒有的權限（檔內既有的 WIDE 案例用的是同一個前提，照它的設定）。副店長、櫃檯打 POST 仍是 403（加一行斷言）。

- [ ] **Step 2: 跑測試確認失敗**

Run: `cd backend && bun run test --run tests/permission-escalation.test.ts`
Expected: 新案例 FAIL，第一個斷言拿到 403。

- [ ] **Step 3: 實作**
  - `outranksActor`：`assigned` 的來源多一個分支，`'title' in target` 時直接用 `{ level: target.title.level ?? 0, defaults: target.title.permissionsConfig }`。
  - `job-titles.ts`：三個寫入路由改成 `requireRole('admin', 'manager')`；PATCH 與 DELETE 先讀出現有職稱（不存在照舊回 404），依上面的規則檢查後再寫入。PATCH 的讀取、檢查、更新放在同一個交易並鎖住該列。
  - `staff-permissions.ts`：清單加 `'job-titles'`。

- [ ] **Step 4: 前端**
  - `canManageTitles`：`mounted.value && ['admin', 'manager'].includes(user.value?.role ?? '')`。
  - 兩頁的提示文字改成 `僅店長以上可管理職位`。
  - `job-titles.test.ts`：店長看得到「新增」按鈕；副店長看不到。

- [ ] **Step 5: 跑測試**

Run: `cd backend && bun run test --run tests/permission-escalation.test.ts tests/job-titles.test.ts tests/role-permissions.test.ts`
Run: `cd frontend && bun run test --run apps/admin-web/app/pages/hr/job-titles`
Expected: PASS

- [ ] **Step 6: Commit** — `Let store managers manage job titles within their own authority (decision 43)`

---

### Task 2: 店長設定員工底薪（決策 43）

**Files:**
- Modify: `backend/src/routes/employees.ts`（POST 與 PATCH 各一行 `basicSalary` 的角色清單）
- Modify: `frontend/apps/admin-web/app/pages/hr/employees/new.vue`、`[employeeId]/edit.vue`（`canEditSalary`）
- Test: `backend/tests/permission-escalation.test.ts`、`frontend/apps/admin-web/app/pages/hr/employees/employee-detail-edit.test.ts`

**已替你決定的事：**
- 兩處 `['super_admin', 'admin', 'hr']` 加上 `'manager'`。分店範圍已由既有的 `getStaffBranchIds` 擋住，不另外加。
- 店長不可改自己的底薪：既有的 `SELF_LOCKED_FIELDS` 保留不動。
- 前端的 `canEditSalary` 改用 `PAYROLL_READ_ROLES`（已含 manager）；不要動 `PAYROLL_ROLES`，它還控制薪資單的操作。

- [ ] **Step 1: 寫失敗的測試**

```ts
it('lets a manager set base salary for local staff but not their own (decision 43)', async () => {
  const employeeId = await newEmployee('SAL001', subordinateTitleId);
  expect((await patch(`/api/employees/${employeeId}`, managerToken, { basicSalary: 42000 })).status).toBe(200);
  const [row] = await db.select().from(employees).where(eq(employees.id, employeeId));
  expect(row.basicSalary).toBe('42000.00');
  expect((await patch(`/api/employees/${MANAGER_EMPLOYEE_ID}`, managerToken, { basicSalary: 99000 })).status).toBe(403);
});
```

另加兩個斷言：店長對**他店**員工設底薪不是 200；副店長對本店員工設底薪是 403。

- [ ] **Step 2: 跑測試確認失敗**（第一個斷言拿到 403）
- [ ] **Step 3: 實作後端兩行與前端兩行**
- [ ] **Step 4: 前端測試**：店長開編輯頁看得到底薪欄位；開自己的編輯頁時送出的內容不含 `basicSalary`（既有的 `isSelf` 邏輯）。
- [ ] **Step 5: 跑測試**

Run: `cd backend && bun run test --run tests/permission-escalation.test.ts tests/hr-tenant-scope.test.ts tests/front-desk-workflow.test.ts`
Run: `cd frontend && bun run test --run apps/admin-web/app/pages/hr/employees`

- [ ] **Step 6: Commit** — `Let store managers set base salary for their branch staff (decision 43)`

---

### Task 3: 方案關閉「包含團課」後，已確認的預約仍可點名

**Files:**
- Modify: `backend/src/services/booking.ts`（`markBookingAttendance` 的 `charge`）
- Test: `backend/tests/booking-group-plans.test.ts`

**原因：** `charge` 目前是 `COUNT_BASED || (attended && !includesGroupClasses)`。期間制方案在預約成立後被關掉團課，點名時 `charge` 變成真，接著因為不是計次合約而回 `CHARGE_UNAVAILABLE`，排程再把它標成未到。

**已替你決定的事：** 預約成立時合約有資格，就照常點名。方案開關只管**新的**預約與候補遞補（那兩處不動）。

- [ ] **Step 1: 寫失敗的測試**（接在檔內 `covered` 那筆預約之後，方案已被設成 `includesGroupClasses: false` 的區段內）

```ts
const attended = await db.transaction(tx => markBookingAttendance(tx, covered.booking.id, {
  attended: true, now: new Date(tomorrow + 'T12:00:00+08:00'), branchIds: [branchId],
}));
expect(attended).toMatchObject({ ok: true, status: 'ATTENDED' });
const [row] = await db.select().from(bookings).where(eq(bookings.id, covered.booking.id));
expect(row).toMatchObject({ bookingStatus: 'ATTENDED', countDeducted: false, deductedCounts: 0 });
```

`now` 要落在該場次的點名開放時段內，照同檔計次合約那段的寫法調整。

- [ ] **Step 2: 跑測試確認失敗**（`ok: false`、`CHARGE_UNAVAILABLE`）
- [ ] **Step 3: 實作**：`charge` 改成 `!!contract && contract.planType === 'COUNT_BASED'`；下面那行 `if (contract.planType !== 'COUNT_BASED') return … '此合約未包含團課，請選擇計次合約'` 變成走不到，刪掉。
- [ ] **Step 4: 跑測試**

Run: `cd backend && bun run test --run tests/booking-group-plans.test.ts tests/bookings.test.ts tests/class-attendance-cron.test.ts`
Expected: PASS（計次合約的案例不可有任何變動）

- [ ] **Step 5: Commit** — `Honour confirmed bookings after a plan stops including group classes`

---

### Task 4: 退款頁保留從合約頁帶入的已付清合約

**Files:**
- Modify: `frontend/apps/admin-web/app/pages/payments/new.vue`
- Test: 同目錄既有的收款頁測試檔

**原因：** 頁面預設是「收款」，已付清的合約不在收款可選清單內，帶入的 `?contract=` 一載入就被清掉；切到「退款」後不會回來。

- [ ] **Step 1: 寫失敗的測試**：以店長身分、`?contract=<已付清且 ACTIVE 的合約>&member=<會員>` 掛載。初始合約下拉為空；點「退款」後下拉的值等於該合約 id。再切回「收款」，下拉為空。
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3: 實作**：把 `route.query.contract` 存成常數；目前選取的合約不在 `availableContracts` 時，依序改選「帶入的合約（若在清單內）→ 清單只有一筆時的那一筆 → 空」。`loadMemberContracts` 與監看 `paymentType` 的 watcher 共用這一段。
- [ ] **Step 4: 跑測試**：`cd frontend && bun run test --run apps/admin-web/app/pages/payments`
- [ ] **Step 5: Commit** — `Keep the preset contract when switching the payment form to refund`

---

### Task 5: 會員端三個小缺陷

**Files:**
- Modify: `backend/src/routes/member-contracts.ts`（清單回應加 `availableCounts`）
- Modify: `frontend/apps/member-app/app/composables/useMemberContracts.ts`、`pages/bookings.vue`
- Modify: `backend/src/routes/member-classes.ts`（`GET /sessions`）
- Modify: `backend/src/routes/member-auth.ts`、`backend/src/routes/coach-auth.ts`（`/change-password`）
- Test: 各路由既有的測試檔、`useMemberContracts.test.ts`

**5a. 堂數已被預約佔滿的計次合約**
`bookings.vue` 已經排除 `remainingCounts` 為 0 的合約。還會被後端拒絕的是「剩 1 堂、但已有 1 筆未上課的預約」這種：後端用「剩餘 − 已預約」判斷，前端只看剩餘。
- 回應每筆合約加 `availableCounts`：計次合約為 `max(0, remainingCounts − reservedClassCounts)`，其他為 `null`。`reservedClassCounts` 已在 `services/booking.ts` 匯出。
- `bookings.vue` 的 `eligibleContracts` 改用 `availableCounts > 0`；選項文字改成 `` `可預約 ${c.availableCounts} 堂` ``。
- 測試：剩 1 堂且有 1 筆 `CONFIRMED` 預約（場次 `SCHEDULED`）的合約，回應 `remainingCounts: 1, availableCounts: 0`；前端不把它列入可選合約。

**5b. 已開始的課**
`GET /sessions` 目前只排除昨天以前的。加上排除「今天且開始時間已過」（台北時間）。`GET /sessions/:id` 不動。
- 測試：今天 1 分鐘前開始的場次不在清單內；今天 1 小時後開始的在清單內。用固定時間，不要讓測試在午夜前後失敗。

**5c. 改成相同的密碼**
會員與教練的 `/change-password`：`newPassword === currentPassword` 時回 400、`新密碼不可與目前密碼相同`，放在驗證目前密碼之後。
- 測試：兩個端點各一個，400 且訊息相符；之後仍能用原密碼登入。

- [ ] **Step 1: 三項的失敗測試**
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3: 實作**
- [ ] **Step 4: 跑後端相關測試檔與** `cd frontend && bun run test --run apps/member-app`
- [ ] **Step 5: Commit** — `Hide unbookable class packs and started sessions from members; refuse an unchanged password`

---

## 不在這份計畫內

- **系統設定頁「16 項而非 14 項」**：不是缺陷。規格表有 14 列，最後一列「啟用 Email／推播／簡訊」是三個開關，頁面上 4 + 5 + 2 + 5 = 16 個控制項，一一對應。不改。
- **第 8 項的八個功能**（決策 16、18、19、20、22、23、24、26、32）：各自獨立，每個另寫規格與計畫。
- **第 9 項**：等業主提供課時獎金與銷售佣金的計算方式。
