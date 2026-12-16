# 帳號權限與登入安全補強 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 關掉 QA R5/R6 剩下的五項：H1（職稱越權）、決策 46（櫃檯權限）、N2/N3（店長自鎖與離職店長）、決策 52 的通知、H7 與 G6。

**Architecture:** 全部是既有路由上的守衛補強，不加資料表、不加相依套件。越權判斷集中成 `services/account-protection.ts` 的一個函式，其餘是各路由一到數行的檢查。

**Tech Stack:** Hono、Drizzle、Vitest（對真實測試資料庫）、Nuxt 4 admin-web。

**Spec:** `docs/product-decisions.md` 決策 45、46、51、52；`docs/qa-reports/r6-security.md` N1–N3；`docs/qa-reports/r5-security.md` H7、G6。

**不在本計畫內：** 決策 52 的「稽核紀錄」本體。它有獨立規格 `docs/superpowers/specs/2026-12-10-audit-log-design.md`（狀態：待業主核可，另有兩項【待業主決定】），核可後另寫一份計畫。本計畫只做決策 52 後半的通知（Task 4）。

## Global Constraints

- 套件管理一律 `bun`；不新增相依套件。
- 錯誤訊息用繁體中文，回應格式維持 `{ success: false, error }`。
- 「店長以上」＝ `admin`、`manager`。副店長（`vice_manager`）、行銷、人資、櫃檯都不算。
- 每個 Task 一個 commit；commit 訊息不加 Claude 署名。
- 每個 Task 結束跑 `cd backend && bun run test <該 Task 的測試檔> && bun run lint && bun run typecheck`，全綠才 commit。
- 行號是 2026-12-10 的位置，你正在改 `users.ts`（移除 Lucia），以函式與字串為準。

## Review Focus

稽核時我會特別看這五點，每點的測試已寫進對應 Task：

1. 職稱 `level` 為 0（admin-web 建職稱時不送 level，都是 0）但 `permissionsConfig` 很大的職稱：店長不得指派。→ Task 1
2. 店長改**別人**的角色（staff → manager），而那個帳號連結的員工職稱高於店長：要擋。→ Task 1
3. 櫃檯編輯會員時表單照常帶 `status`（未變動）：不可因此 403。→ Task 2
4. 店長編輯自己的員工資料並帶 `status: 'ACTIVE'`（未變動）：不可因此 403。→ Task 3
5. Email 服務未設定或寄送失敗：重設密碼與改 Email 仍須回 200。→ Task 4

---

### Task 1: H1：不可指派高於自己的職稱（決策 51）

**Files:**
- Modify: `backend/src/services/account-protection.ts`
- Modify: `backend/src/routes/job-titles.ts`（`createJobTitleSchema.level`）
- Modify: `backend/src/routes/employees.ts`（`POST /`）
- Modify: `backend/src/routes/users.ts`（`POST /`、`PATCH /:id`）
- Test: `backend/tests/permission-escalation.test.ts`

**決定：**
- 單一刻度是 **0–100**（種子資料的刻度）。`createJobTitleSchema.level` 改成 `.min(0).max(100)`。不寫資料遷移：admin-web 的職稱表單沒有 level 欄位，現有自建職稱都是 0。
- 只比 level 不夠（level 0 的職稱可以帶總經理的權限），所以同時比**權限內容**。
- 等級相同視為不高於（決策 51：店長互為同級）。`employees.ts` 建立員工時原有的 `actorLevel <= title.level` 較嚴，保留不動，只**加**新檢查。

**Interfaces:**
- Produces（`account-protection.ts`）:

```ts
type Actor = { role: string; employeeId: string | null };
type Target = { employeeId: string } | { jobTitleId: string };
/** true = target 的職稱等級或任一權限高於 actor，不可指派。admin / super_admin 一律 false。 */
export async function outranksActor(tx: DbTransaction | typeof db, actor: Actor, tenantId: string, target: Target): Promise<boolean>
```

判斷規則（照這個寫）：
1. `actor.role` 是 `admin` 或 `super_admin` → `false`。
2. 取 actor 的員工：`level`（職稱）與有效權限 `employees.customPermissions ?? jobTitles.permissionsConfig`。actor 沒有連結員工或 level 為 null → `true`。
3. 取 target：`{ jobTitleId }` 用該職稱的 `level` 與 `permissionsConfig`；`{ employeeId }` 用該員工的職稱 `level` 與 `customPermissions ?? permissionsConfig`。查詢都要帶 `tenantId`；查不到 → `true`。
4. target level 為 null 或 `> actor level` → `true`。
5. target 權限中任何 `config[module][action] === true`，而 actor 的同一格不是 `true` → `true`。權限不是物件時當成空物件（與 `staff-permissions.ts` 的 `policy` 判斷一致）。
6. 其餘 `false`。

- [ ] **Step 1: 寫失敗測試**（加在 `permission-escalation.test.ts`，沿用檔內的 `managerToken`、`subordinateTitleId`；測試職稱 level 8，`FRONT` level 3）

```ts
it('accepts job-title levels on the 0-100 scale only', async () => {
  const make = (level: number) => authRequest('/api/job-titles', { method: 'POST', token: adminToken,
    body: JSON.stringify({ name: `Scale ${level}`, code: `S${level}`, level }) });
  expect((await make(100)).status).toBe(201);
  expect((await make(101)).status).toBe(400);
});

it('a manager cannot assign a title that grants more than their own, whatever its level', async () => {
  // level 0，但帶店長職稱沒有的權限
  const [wide] = await db.insert(jobTitles).values({ code: 'WIDE', name: 'Wide', level: 0, tenantId: TEST_TENANT_ID,
    permissionsConfig: { settings: { update: true } } }).returning();
  const res = await authRequest('/api/employees', { method: 'POST', token: managerToken, body: JSON.stringify({
    fullName: 'Wide Title', branchId: TEST_BRANCH_ID, jobTitleId: wide.id, employmentType: 'FULL_TIME' }) });
  expect(res.status).toBe(403);
});

it('a manager cannot link or promote an account onto a higher-title employee', async () => {
  // senior: 未連結、職稱 level 9 的員工；junior: 未連結、FRONT 職稱的員工（各自 insert）
  const post = (employeeId: string, email: string) => authRequest('/api/users', { method: 'POST', token: managerToken,
    body: JSON.stringify({ email, password: PASSWORD, role: 'manager', employeeId }) });
  expect((await post(seniorId, 'senior@gym-nexus.test')).status).toBe(403);
  const created = await post(juniorId, 'junior@gym-nexus.test');
  expect(created.status).toBe(201);
  const juniorUserId = (await created.json()).data.id;
  // 改別人的連結到高職稱員工
  expect((await patch(`/api/users/${juniorUserId}`, managerToken, { employeeId: seniorId })).status).toBe(403);
  // 帳號已連到高職稱員工（直接改資料庫模擬 admin 的操作），店長再把它升成 manager
  await db.update(users).set({ role: 'staff', employeeId: seniorId }).where(eq(users.id, juniorUserId));
  await db.update(employees).set({ branchId: TEST_BRANCH_ID, userId: juniorUserId }).where(eq(employees.id, seniorId));
  expect((await patch(`/api/users/${juniorUserId}`, managerToken, { role: 'manager' })).status).toBe(403);
});

it('a manager cannot relink their own account', async () => {
  const res = await patch(`/api/users/${MANAGER_USER_ID}`, managerToken, { employeeId: juniorId });
  expect(res.status).toBe(403);
});
```

店長職稱（`TEST_JOB_TITLE_ID`）的 `permissionsConfig` 若已含 `settings.update`，改用它沒有的任一格。新建的資料在 `afterAll` 清掉。

- [ ] **Step 2: 跑測試確認失敗**

Run: `cd backend && bun run test tests/permission-escalation.test.ts`
Expected: 新增的四個測試 FAIL（101 回 400 那一半會過，100 會被現行 max 10 擋成 400）。

- [ ] **Step 3: 實作 `outranksActor`**（規則如上）

- [ ] **Step 4: 接上三個呼叫點**

| 位置 | 條件 | 回應 |
|---|---|---|
| `job-titles.ts` schema | `level` 上限 10 → 100 | — |
| `employees.ts` `POST /`，既有 level 檢查的同一個 `if (!PERMISSION_ADMIN_ROLES…)` 區塊內 | `await outranksActor(db, actor, tenantId, { jobTitleId: data.jobTitleId })` | 403 `不可指派權限高於自己的職稱` |
| `users.ts` `POST /`，交易內、確認員工存在之後 | `data.employeeId && await outranksActor(tx, user, tenantId, { employeeId: data.employeeId })` | 同上 |
| `users.ts` `PATCH /:id`，交易內、`lastManagerError` 之後 | (a) `c.get('managedBranchId')` 且對象是自己且 `data.employeeId !== undefined && data.employeeId !== existingUser.employeeId` | 403 `不可變更自己帳號連結的員工` |
| 同上 | (b) `data.role !== undefined \|\| data.employeeId` 時，令 `resulting = data.employeeId ?? existingUser.employeeId`；`resulting && await outranksActor(tx, currentUser, tenantId, { employeeId: resulting })` | 403 `不可指派權限高於自己的職稱` |

(b) 只在有送 `role` 或 `employeeId` 時檢查；只改 `email` / `isActive` 不受影響（決策 51 允許店長互相管理）。

- [ ] **Step 5: 跑測試**

Run: `cd backend && bun run test tests/permission-escalation.test.ts tests/users.test.ts tests/employees.test.ts tests/job-titles.test.ts`
Expected: 全 PASS。

- [ ] **Step 6: Commit** — `Refuse titles and account links that outrank the acting manager (decision 51)`

---

### Task 2: 決策 46：四項操作改為店長以上

**Files:**
- Modify: `backend/src/routes/members.ts`（`GET /export`、`PATCH /:id`）
- Modify: `backend/src/routes/leads.ts`（`GET /export`、`DELETE /:id`）
- Modify: `backend/src/routes/contracts.ts`（`GET /export`、`POST /:id/cancel` 的退款分支）
- Modify: `backend/src/routes/payments.ts`（`GET /export`、`POST /`）
- Modify: `backend/src/middleware/staff-permissions.ts`（行銷的 `export` 例外）
- Create: `frontend/apps/admin-web/app/composables/useStoreManager.ts`
- Modify: admin-web `pages/members/index.vue`、`pages/members/[memberId]/index.vue`、`pages/members/[memberId]/edit.vue`、`pages/leads/index.vue`、`pages/contracts/index.vue`、`pages/contracts/[contractId].vue`、`pages/payments/index.vue`、`pages/payments/new.vue`
- Test: `backend/tests/role-permissions.test.ts`、`frontend/apps/admin-web/app/composables/useStoreManager.test.ts`

**決定：**
- 「匯出會員」涵蓋四個個資清單匯出：members、leads、contracts、payments（R5 把後三個列為同一漏洞的替代路徑）。`reports/*/export` 不動。
- 行銷目前被明確允許匯出會員（`staff-permissions.ts` 的 `id !== 'export'`）。照決策文字一併收回，並把該例外刪掉。**這是行為變更，稽核報告會標出來請你確認。**
- 停權／封鎖：會員的狀態**進入或離開** `SUSPENDED`／`BANNED` 都要店長以上（櫃檯也不能自己解除封鎖）。狀態沒變就不檢查。

**Interfaces:**
- Produces（前端）: `useStoreManager(): { isStoreManager: ComputedRef<boolean> }`。`admin` 或 `manager` 為 true；比照 `composables/hr/useHrAccess.ts` 的 `canManageTitles`，掛載前為 false。

- [ ] **Step 1: 寫失敗測試**（`role-permissions.test.ts`，沿用檔內建立各角色 token 的方式；需要 `staff`、`vice_manager`、`marketing`、`manager` 四個 token）

```ts
it('decision 46: export, lead delete, refund and suspend/ban need a store manager', async () => {
  for (const token of [staffToken, viceManagerToken]) {
    for (const path of ['/api/members/export', '/api/leads/export', '/api/contracts/export', '/api/payments/export']) {
      expect((await authRequest(path, { token })).status, path).toBe(403);
    }
    expect((await authRequest(`/api/leads/${leadId}`, { method: 'DELETE', token })).status).toBe(403);
    expect((await authRequest('/api/payments', { method: 'POST', token, body: JSON.stringify(refundBody) })).status).toBe(403);
    for (const status of ['SUSPENDED', 'BANNED']) {
      expect((await authRequest(`/api/members/${memberId}`, { method: 'PATCH', token, body: JSON.stringify({ status }) })).status).toBe(403);
    }
  }
  expect((await authRequest('/api/members/export', { token: marketingToken })).status).toBe(403);
  expect((await authRequest(`/api/leads/${leadId}`, { method: 'DELETE', token: marketingToken })).status).toBe(403);

  // 櫃檯仍可：收款、編輯會員（表單帶著未變動的 status）、把名單標為無效
  expect((await authRequest('/api/payments', { method: 'POST', token: staffToken, body: JSON.stringify(incomeBody) })).status).toBe(201);
  expect((await authRequest(`/api/members/${memberId}`, { method: 'PATCH', token: staffToken,
    body: JSON.stringify({ fullName: 'Edited', status: 'ACTIVE' }) })).status).toBe(200);

  // 店長可以，且櫃檯不能解除店長設下的封鎖
  expect((await authRequest(`/api/members/${memberId}`, { method: 'PATCH', token: managerToken, body: JSON.stringify({ status: 'BANNED' }) })).status).toBe(200);
  expect((await authRequest(`/api/members/${memberId}`, { method: 'PATCH', token: staffToken, body: JSON.stringify({ status: 'ACTIVE' }) })).status).toBe(403);
  expect((await authRequest('/api/members/export', { token: managerToken })).status).toBe(200);
  expect((await authRequest('/api/payments', { method: 'POST', token: managerToken, body: JSON.stringify(refundBody) })).status).toBe(201);
  expect((await authRequest(`/api/leads/${leadId}`, { method: 'DELETE', token: managerToken })).status).toBe(200);
});
```

「把名單標為無效」用 leads 既有的狀態更新端點再加一行斷言（200）。`refundBody` / `incomeBody` 照 `payment-routes.test.ts` 的建法。

- [ ] **Step 2: 跑測試確認失敗**

Run: `cd backend && bun run test tests/role-permissions.test.ts`
Expected: 新測試 FAIL（第一個 403 斷言收到 200）。

- [ ] **Step 3: 後端守衛**

| 路由 | 做法 |
|---|---|
| 四個 `GET /export` | 加 `requireRole('admin', 'manager')` |
| `leads.ts` `DELETE /:id` | 加 `requireRole('admin', 'manager')` |
| `payments.ts` `POST /` | 驗證後最前面：`data.paymentType === 'REFUND'` 且角色不是 admin／manager → 403 `權限不足` |
| `contracts.ts` `POST /:id/cancel` | 該路由沒有 `requireRole`。確認「帶退款金額」的分支只有 admin／manager 能走；不是的話同樣回 403。附一個測試（櫃檯與副店長帶退款取消 → 403） |
| `members.ts` `PATCH /:id` | 交易內讀出目前 `status`；`data.status !== undefined && data.status !== current` 且兩者之一是 `SUSPENDED`／`BANNED`、角色不是 admin／manager → 403 `權限不足`。該交易在 `data.phone !== undefined` 時已讀一次自己的列，合併成一次查詢 |
| `staff-permissions.ts` 行銷那一行 | `(!read \|\| (id && id !== 'export'))` → `(!read \|\| id)` |

- [ ] **Step 4: 跑後端測試**

Run: `cd backend && bun run test tests/role-permissions.test.ts tests/members.test.ts tests/leads-convert.test.ts tests/payment-routes.test.ts tests/export.test.ts tests/front-desk-workflow.test.ts tests/contracts.test.ts`
Expected: 全 PASS。原本斷言櫃檯／行銷可以做這四件事的測試要改成 403，不要刪。

- [ ] **Step 5: 前端——先寫 `useStoreManager.test.ts`**（照 `useHrAccess.test.ts` 的寫法）

```ts
it.each([['admin', true], ['manager', true], ['vice_manager', false], ['staff', false], ['marketing', false]])(
  '%s → %s', (role, expected) => { /* mock useAuth 回傳該角色 */ expect(useStoreManager().isStoreManager.value).toBe(expected) })
```

- [ ] **Step 6: 實作 `useStoreManager`，並在各頁用 `v-if="isStoreManager"` 隱藏：**

| 頁面 | 隱藏的控制項 |
|---|---|
| `members/index.vue` | 兩個匯出按鈕 |
| `members/[memberId]/index.vue`、`edit.vue` | 停權、封鎖的按鈕或狀態選項（非店長時，狀態下拉不列 `SUSPENDED`／`BANNED`；會員已是這兩種狀態時整個狀態欄位唯讀） |
| `leads/index.vue` | 匯出、單筆刪除、批量刪除 |
| `contracts/index.vue` | 兩個匯出按鈕 |
| `contracts/[contractId].vue` | 取消合約對話框裡的退款金額欄位 |
| `payments/index.vue` | 匯出（`data-testid="export-payments"`）與退款入口 |
| `payments/new.vue` | 付款類型的 `REFUND` 選項 |

只隱藏，不改版面；樣式不動。

- [ ] **Step 7: 跑前端檢查**

Run: `cd frontend && bun run test apps/admin-web/app/composables/useStoreManager.test.ts && bun run lint && bun run typecheck`
Expected: PASS。這些頁面既有的測試若斷言按鈕存在，改用店長角色的 mock。

- [ ] **Step 8: Commit** — `Limit exports, lead deletion, refunds and member suspension to store managers (decision 46)`

---

### Task 3: 店長不可自鎖；離職店長不可管理帳號（R6 N2、N3）

**Files:**
- Modify: `backend/src/routes/employees.ts`（`PATCH /:id` 的自我保護）
- Modify: `backend/src/middleware/staff-permissions.ts`
- Test: `backend/tests/permission-escalation.test.ts`

**決定：**
- 任何人都不可把**自己**的員工狀態改成 `ACTIVE` 以外的值（含 admin，規則才單純）。帶著未變動的 `status: 'ACTIVE'` 不擋。
- 自鎖擋掉後，「最後一個最高權限帳號被 PATCH 成離職」就不可達：非 admin 改不到同級店長的員工（既有的 `protectedUser`），而 admin 在場時 admin 自己就是最高權限帳號。所以不另加 `lastManagerError` 呼叫。
- `/api/users` 目前在員工狀態檢查**之前**就放行。把放行移到狀態檢查之後。

- [ ] **Step 1: 寫失敗測試**

```ts
it('nobody sets their own employee record to a non-active status', async () => {
  for (const status of ['RESIGNED', 'LEAVE']) {
    expect((await patch(`/api/employees/${MANAGER_EMPLOYEE_ID}`, managerToken, { status })).status).toBe(403);
  }
  // 表單帶著未變動的 ACTIVE 仍可存
  expect((await patch(`/api/employees/${MANAGER_EMPLOYEE_ID}`, managerToken, { phone: '0912000111', status: 'ACTIVE' })).status).toBe(200);
});

it('a resigned manager loses account administration', async () => {
  await db.update(employees).set({ status: 'RESIGNED' }).where(eq(employees.id, MANAGER_EMPLOYEE_ID));
  await invalidateAuthChecks();
  try {
    expect((await authRequest('/api/users', { token: managerToken })).status).toBe(403);
    expect((await authRequest(`/api/users/${TEST_USER_ID}/reset-password`, { method: 'POST', token: managerToken,
      body: JSON.stringify({ newPassword: 'Another123!' }) })).status).toBe(403);
  } finally {
    await db.update(employees).set({ status: 'ACTIVE' }).where(eq(employees.id, MANAGER_EMPLOYEE_ID));
    await invalidateAuthChecks();
  }
});
```

- [ ] **Step 2: 跑測試確認失敗**

Run: `cd backend && bun run test tests/permission-escalation.test.ts`
Expected: 兩個新測試 FAIL（收到 200）。

- [ ] **Step 3: 實作**

- `employees.ts`：在既有的 `SELF_LOCKED_FIELDS` 檢查旁加一條：`id === user.employeeId && data.status !== undefined && data.status !== 'ACTIVE'` → 403 `不可變更自己的在職狀態`。不要把 `status` 加進 `SELF_LOCKED_FIELDS`（那會連未變動的 `ACTIVE` 一起擋）。
- `staff-permissions.ts`：
  - `if (user.role === 'admin' || resource === 'users') return next();` → `if (user.role === 'admin') return next();`
  - 在 `if (user.employeeId && employee?.status !== 'ACTIVE') return deny();` 的**下一行**加 `if (resource === 'users') return next();`
  - 副作用：非店長角色打 `/api/users` 改由這裡回 403 `權限不足`（原本由 `users.ts` 回 403 `需要管理員權限`）。狀態碼相同；斷言訊息文字的測試跟著改。

- [ ] **Step 4: 跑測試**

Run: `cd backend && bun run test tests/permission-escalation.test.ts tests/users.test.ts tests/role-permissions.test.ts tests/middleware-auth.test.ts`
Expected: 全 PASS。

- [ ] **Step 5: Commit** — `Stop self-resignation and cut account administration for inactive managers`

---

### Task 4: 決策 52 後半：重設密碼與變更 Email 的通知

**Files:**
- Modify: `backend/src/services/email.ts`
- Modify: `backend/src/routes/users.ts`（`PATCH /:id`、`POST /:id/reset-password`）
- Test: `backend/tests/users.test.ts`

**決定：**
- 管道用 Email：被重設密碼的人已被登出，站內通知看不到。
- 重設密碼 → 寄到該帳號的 Email。變更 Email → 寄到**舊**地址（新地址是操作人填的，寄去沒有警示作用）。
- 自己改自己不寄。交易提交後才寄；寄送失敗只 `console.error`，不影響回應。
- 信件內容不含密碼、不含操作人 Email，只說發生了什麼與時間。

**Interfaces:**
- Produces（`emailService` 新方法，沿用 `send` 與檔內既有 HTML 樣板的寫法）:

```ts
sendAccountChanged(to: string, change: 'password_reset' | 'email_changed'): Promise<boolean>
```

主旨：`您的 Gym Nexus 帳號密碼已被重設` ／ `您的 Gym Nexus 帳號登入信箱已被變更`。內文一段：`管理人員於 {台北時間 yyyy-MM-dd HH:mm} 重設了您的密碼／變更了您的登入信箱。若這不是您預期的操作，請立即聯絡場館管理員。`

- [ ] **Step 1: 寫失敗測試**（`users.test.ts`；`vi.spyOn(emailService, 'sendAccountChanged')`）

```ts
it('notifies the account owner after a password reset', async () => {
  const sent = vi.spyOn(emailService, 'sendAccountChanged').mockResolvedValue(true);
  const res = await authRequest(`/api/users/${targetId}/reset-password`, { method: 'POST', token: adminToken,
    body: JSON.stringify({ newPassword: 'ResetPass123!' }) });
  expect(res.status).toBe(200);
  expect(sent).toHaveBeenCalledWith(targetEmail, 'password_reset');
});

it('notifies the old address after an email change, and still succeeds when sending fails', async () => {
  const sent = vi.spyOn(emailService, 'sendAccountChanged').mockRejectedValue(new Error('smtp down'));
  const res = await authRequest(`/api/users/${targetId}`, { method: 'PATCH', token: adminToken,
    body: JSON.stringify({ email: 'New.Address@gym-nexus.test' }) });
  expect(res.status).toBe(200);
  expect(sent).toHaveBeenCalledWith(targetEmail, 'email_changed'); // 舊地址
});

it('does not notify on an unchanged email, another field, or a self-edit', async () => {
  const sent = vi.spyOn(emailService, 'sendAccountChanged').mockResolvedValue(true);
  await authRequest(`/api/users/${targetId}`, { method: 'PATCH', token: adminToken, body: JSON.stringify({ email: currentEmail.toUpperCase() }) });
  await authRequest(`/api/users/${targetId}`, { method: 'PATCH', token: adminToken, body: JSON.stringify({ isActive: true }) });
  await authRequest(`/api/users/${adminId}`, { method: 'PATCH', token: adminToken, body: JSON.stringify({ email: 'self-change@gym-nexus.test' }) });
  expect(sent).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: 跑測試確認失敗**

Run: `cd backend && bun run test tests/users.test.ts`
Expected: 三個新測試 FAIL（`sendAccountChanged` 不存在）。

- [ ] **Step 3: 實作**

- `USER_EXISTING_SELECT` 加 `email`，`PATCH` 才拿得到舊地址；`reset-password` 的 `.returning` 加 `email`。
- 兩處都在成功回應前呼叫，不 `await` 結果的成敗：`void emailService.sendAccountChanged(...).catch(e => console.error('[users] notify failed', e))`。
- 比較 Email 用小寫後的值。

- [ ] **Step 4: 跑測試**

Run: `cd backend && bun run test tests/users.test.ts`
Expected: 全 PASS。

- [ ] **Step 5: Commit** — `Notify account owners of password resets and email changes (decision 52)`

---

### Task 5: H7 單一帳號的總量上限；G6 錯誤回應不帶內部訊息

**Files:**
- Modify: `backend/src/middleware/rate-limiter.ts`
- Modify: `backend/src/routes/auth.ts`、`backend/src/routes/coach-auth.ts`、`backend/src/routes/member-auth.ts`（登入路由）
- Modify: `backend/src/routes/check-ins.ts`、`backend/src/routes/health.ts`
- Modify: `backend/src/services/pdf.ts`、`backend/src/services/export.ts`
- Test: `backend/tests/rate-limiter.test.ts`、`backend/tests/security-hardening.test.ts`

**決定（H7，對應 R5 的 Q3）：**
- 每個帳號（不分來源）**15 分鐘 20 次**登入嘗試，超過回 429。用既有的記憶體 `rateLimiter`，不加資料表。
- 代價：攻擊者可以用持續的錯誤嘗試讓某個帳號暫時登不進去（每 15 分鐘 20 次請求即可）。這是「限制總量」必然的另一面；現行的每來源鎖定保留不動。**稽核報告會把這個取捨列給業主確認。**
- 既有限制：記憶體儲存、單一程序（檔內已有同樣的 `ponytail:` 註記）。新的 limiter 沿用，不另外處理。

**Interfaces:**
- Changes: `accountLoginLimiter(fields: string[], max: number, options?: { perSource?: boolean; windowMs?: number })`。`perSource` 預設 `true`（現行行為）；`false` 時金鑰不含 `getClientIp(c)`。`windowMs` 預設 `60_000`。
- 三個登入路由在既有的 `accountLoginLimiter(..., 15)` **後面**再串一個：`accountLoginLimiter(同樣的 fields, 20, { perSource: false, windowMs: 15 * 60_000 })`。

- [ ] **Step 1: 寫失敗測試（H7）**（`rate-limiter.test.ts`；`NODE_ENV=test` 下 `limitMax` 把上限放寬成 100，所以送 101 次。換來源的方式照 `member-login-rate-limit.test.ts` 的 `socket(peer)`）

```ts
it('caps attempts on one account across sources', async () => {
  const mini = new Hono().post('/login', accountLoginLimiter(['email'], 20, { perSource: false, windowMs: 15 * 60_000 }), c => c.json({ ok: true }));
  const attempt = (i: number, email = 'victim@gym-nexus.test') => mini.request('/login', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) }, socket(`10.9.${i % 250}.${Math.floor(i / 250) + 1}`));
  for (let i = 0; i < 100; i++) expect((await attempt(i)).status).toBe(200);
  expect((await attempt(100)).status).toBe(429);
  // 大小寫與空白視為同一帳號；別的帳號不受影響
  expect((await attempt(101, ' VICTIM@gym-nexus.test ')).status).toBe(429);
  expect((await attempt(102, 'other@gym-nexus.test')).status).toBe(200);
});
```

- [ ] **Step 2: 寫失敗測試（G6）**（`security-hardening.test.ts`，用櫃檯或 admin token 皆可）

```ts
it('500 and 503 bodies carry no SQL, parameters or server paths', async () => {
  const leak = /select |insert |Failed query|params|\$1|node_modules|\/Users\/|\/app\/|\.ts:\d|Error:/i;
  for (const path of ['/api/pdf/contracts/bad/pdf', '/api/pdf/invoices/bad/pdf', '/api/check-ins?memberId=bad', '/api/check-ins?startDate=2026-99-99']) {
    const res = await authRequest(path, { token: adminToken });
    const body = await res.text();
    expect(body, path).not.toMatch(leak);
    expect(JSON.parse(body).details, path).toBeUndefined();
  }
});

it('the health endpoint does not echo the database error', async () => {
  // 讓 health 的資料庫查詢丟出 new Error('connect ECONNREFUSED 10.0.0.5:5432')（vi.spyOn 該路由用的查詢）
  const body = await (await app.request('/api/health')).json();
  expect(body.status).toBe('unhealthy');
  expect(body.error).toBeUndefined();
});
```

health 的實際路徑以 `app.ts` 的掛載為準。

- [ ] **Step 3: 跑測試確認失敗**

Run: `cd backend && bun run test tests/rate-limiter.test.ts tests/security-hardening.test.ts`
Expected: 三個新測試 FAIL。

- [ ] **Step 4: 實作 H7**（介面如上）

- [ ] **Step 5: 實作 G6**

| 位置 | 改法 |
|---|---|
| `check-ins.ts` 的 `GET /` catch | 拿掉 `details: String(error)`（保留 `console.error`） |
| `health.ts` 的 catch | 拿掉回應裡的 `error` 欄位，改成 `console.error` |
| `services/pdf.ts` 兩個 catch（約 :225、:488） | `console.error('[pdf]', error)`；回 `{ success: false, error: 'PDF 產生失敗' }` |
| `services/export.ts` 兩個 catch（約 :90、:139） | `console.error('[export]', error)`；回 `{ success: false, error: '匯出失敗' }` |

只改 catch 區塊。函式內**主動**回傳的業務訊息（例如找不到合約）不要動，路由的 404 分支靠它。改在 service 層一次修好，呼叫端（`routes/pdf.ts`、各 `export` 路由約 28 處 `result.error || '…'`）不用改。

改完再 grep 一次確認沒有漏網：

Run: `cd backend && grep -rnE "String\((error|err|e)\)|(error|err|e)\.(message|stack)" src/routes src/services src/middleware | grep -v "console\."`
Expected: 剩下的每一行都是自訂錯誤類別的訊息（`CancelAttendanceError`、`CaptureRejected`、`HTTPException`）或不進回應的用途。逐行確認，有疑慮的列在 PR 說明。

- [ ] **Step 6: 跑測試**

Run: `cd backend && bun run test tests/rate-limiter.test.ts tests/security-hardening.test.ts tests/auth.test.ts tests/coach-auth.test.ts tests/member-auth-routes.test.ts tests/member-login-rate-limit.test.ts tests/export.test.ts tests/pdf-slot.test.ts tests/check-ins.test.ts`
Expected: 全 PASS。

- [ ] **Step 7: Commit** — `Cap login attempts per account and keep internal errors out of responses`

---

## 完成後

1. `cd backend && bun run test && bun run lint && bun run typecheck`；`cd frontend && bun run test && bun run lint && bun run typecheck`。
2. 更新 `docs/product-decisions.md`：決策 46、51 的狀態欄補上實作日期（若該表有此慣例）。
3. 告訴我分支或 commit 範圍，我依「Review Focus」與各 Task 的測試逐項稽核。
