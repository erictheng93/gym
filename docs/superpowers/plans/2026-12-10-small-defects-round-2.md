# 小缺陷第二輪 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修掉待辦第 13、14、16、17 項：方案價格可為負數、會員端通知說明與實際不符、四個後台頁面沒有角色守衛、`line_message_logs` 資料表未移除。

**Architecture:** 四個互不相干的小改動。只有 Task 4 動資料庫（刪一張沒有程式使用的表）。

**Tech Stack:** Hono + Drizzle + PostgreSQL、Nuxt 4（admin-web、member-app）、Vitest、bun。

**Spec:** `docs/product-decisions.md`（決策 29、36、38、43）

## Global Constraints

- 套件管理一律用 bun。
- 每個 Task 一個 commit，先寫失敗的測試並確認它失敗，再實作。
- commit 與 PR 不加任何 Claude 署名。
- 錯誤訊息與 UI 文字用繁體中文，識別字用英文。
- 行號是 2026-12-10 `origin/main` 的位置，以函式名與字串為準。

## Review Focus

1. 價格 `0` 必須仍可建立（體驗方案）；`"abc"` 這種非數字字串要回 400，不可變成 500。
2. 修改方案時不送 `price` 仍要成功（`updatePlanSchema` 是 partial）。
3. 守衛表新增後，admin 仍可開全部頁面；行銷仍可開 ROI 報表。
4. 遷移在「表已不存在」的資料庫上重跑不可失敗。
5. 全新資料庫（`db:push` 與 `init.sql` 兩條路）建出來都沒有這張表。

---

### Task 1: 方案價格的下限與格式（第 13 項）

**Files:**
- Modify: `backend/src/routes/membership-plans.ts`（`planFieldsSchema.price`）
- Test: 方案路由既有的測試檔

**現況：** `price: z.string().or(z.number())`，負數與任意字串都會通過驗證。

**已替你決定的事：**
- 允許 `0`（體驗方案）。所以不能直接用 `paymentAmountSchema`，它要求大於 0。
- 規則：轉成數字後 `>= 0`、`<= 99_999_999.99`、最多兩位小數。寫法照 `api-contracts/admin-writes.ts` 的 `paymentAmountSchema`，只把 `positive()` 換成 `min(0)`。
- 錯誤訊息：`價格不可為負數`（負數）；其他情況用 zod 預設訊息即可。

- [ ] **Step 1: 寫失敗的測試**：以 admin 建立方案，`price` 分別為 `-1`、`"-0.01"`、`"abc"`、`1.234` → 都是 400，資料庫沒有新增；`0` 與 `"1999.50"` → 201。PATCH `{ price: -5 }` → 400；PATCH `{ name: 'x' }`（不送 price）→ 200。
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3: 實作**（寫入處的 `String(data.price)` 保留）
- [ ] **Step 4: 跑測試**：方案路由測試檔與 `tests/booking-group-plans.test.ts`
- [ ] **Step 5: Commit** — `Reject negative and malformed membership plan prices`

---

### Task 2: 會員端通知說明（第 14 項）

**Files:**
- Modify: `frontend/apps/member-app/app/pages/profile/notifications.vue`
- Test: 同頁既有的測試檔（沒有就加在最接近的元件測試）

**現況：** 會籍到期寫「到期前 7 天、3 天、1 天」，實際預設是 30／14／7 天且場館可調（決策 38）。課程提醒寫「24 小時和 2 小時」，同樣是可調的設定。

**已替你決定的事：** 不把數字寫死，也不為了這行字去讀場館設定。
- `notify_contract_expiry` 的說明改成 `會籍即將到期時提醒（提醒時間依場館設定）`
- `notify_booking_reminder`（課程提醒那一項）的說明改成 `課程開始前提醒（提醒時間依場館設定）`

- [ ] **Step 1: 寫失敗的測試**：頁面文字不含 `7 天、3 天、1 天`，含上面兩句。
- [ ] **Step 2–3: 確認失敗、改文字**
- [ ] **Step 4: Commit** — `Stop quoting fixed reminder times in member notification settings`

---

### Task 3: 四個後台頁面補上角色守衛（第 16 項）

**Files:**
- Modify: `frontend/apps/admin-web/app/utils/staff-navigation.ts`（`routes` 表）
- Test: `frontend/apps/admin-web/app/utils/staff-navigation.test.ts`

**現況：** 後台已有依角色的頁面守衛（`middleware/auth.ts` 呼叫 `canOpenStaffPage`，不符時顯示 403 錯誤頁）。但 `routes` 表沒列到的區段一律放行，有四個頁面漏列：

| 頁面 | 區段鍵 | 後端實際允許 | 新增的規則 |
|---|---|---|---|
| `/dashboard/war-room` | `/dashboard` | admin、manager | `roles: ['manager']` |
| `/admin/member-analytics` | `/admin/member-analytics` | admin、manager | `roles: ['manager']` |
| `/marketing/reports/roi` | `/marketing/reports` | admin、manager、marketing | `roles: ['manager', 'marketing']` |
| `/settings/google-integration` | `/settings` | 見下 | `roles: ['manager']` |

（admin 在 `canOpenStaffPage` 開頭就放行，所以規則裡不用列。）

**需要你確認的一件事：** 我在 `backend/src/app.ts` 找不到 Google 試算表整合的路由，頁面用的 `useGoogleSheets` 也不在 `composables/` 下。請確認這個頁面是否還能運作；如果是死頁面，在這個 Task 回報即可，不要順手刪。

- [ ] **Step 1: 寫失敗的測試**

```ts
it.each([
  ['/dashboard/war-room', ['manager']],
  ['/admin/member-analytics', ['manager']],
  ['/marketing/reports/roi', ['manager', 'marketing']],
  ['/settings/google-integration', ['manager']],
])('%s is limited to %j', (path, allowed) => {
  for (const role of ['manager', 'vice_manager', 'staff', 'hr', 'marketing']) {
    expect(canOpenStaffPage({ role, permissions: {} } as never, path)).toBe(allowed.includes(role))
  }
  expect(canOpenStaffPage({ role: 'admin', permissions: {} } as never, path)).toBe(true)
})
```

- [ ] **Step 2: 跑測試確認失敗**（櫃檯、人資等目前都是 `true`）
- [ ] **Step 3: 在 `routes` 加四行**
- [ ] **Step 4: 跑測試**：`cd frontend && bun run test --run apps/admin-web/app/utils apps/admin-web/app/middleware apps/admin-web/app/layouts`
- [ ] **Step 5: Commit** — `Guard the war room, member analytics, ROI report and Google integration pages by role`

---

### Task 4: 移除 `line_message_logs`（第 17 項，決策 29）

**Files:**
- Modify: `backend/src/db/schema.ts`（`lineMessageLogs`、`lineMessageLogsRelations`，以及其他表的 relations 裡指向它的項目）
- Create: `drizzle/migrations/0026_drop_line_message_logs.sql`
- Modify: `drizzle/schema/init.sql`（建表、三條外鍵、六個索引）
- Test: 既有檢查遷移或 schema 的測試；沒有的話加一個斷言

**現況：** 表只出現在 `schema.ts` 與 `init.sql`，`backend/src`、測試、`scripts/`、`hr-service/` 都沒有任何讀寫。

**已替你決定的事：**
- 遷移內容只有一行：`DROP TABLE IF EXISTS "line_message_logs";`
- 檔案的登記方式（journal、snapshot 等）照 `0024`、`0025` 當時的做法。
- 這張表從未被寫入（決策 29：服務從未被呼叫），不做資料備份。

- [ ] **Step 1: 寫失敗的測試**：連測試資料庫查 `select to_regclass('public.line_message_logs')`，預期為 `null`。
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3: 實作**，然後 `git grep -i "line_message_logs\|lineMessageLogs"` 在 `backend/src`、`drizzle/schema` 應該沒有結果（舊的遷移檔與 `drizzle/meta` 的歷史快照除外）。
- [ ] **Step 4: 驗證兩條建庫路徑**：空資料庫跑 `bun run db:push`，以及用 `init.sql` 初始化，兩者都沒有這張表；在已套用過遷移的資料庫上再跑一次遷移不失敗。
- [ ] **Step 5: 跑完整後端測試、型別檢查**
- [ ] **Step 6: Commit** — `Drop the unused line_message_logs table (decision 29)`

**部署前：** 在正式資料庫先跑 `select count(*) from line_message_logs;`。預期為 0；不是 0 就先停下來回報。

---

## 不在這份計畫內

- **第 15 項（登入被鎖時沒有說明鎖定與剩餘時間）**：屬實，但這是刻意的設計，不建議改。被鎖時回的是與密碼錯誤完全相同的訊息「帳號或密碼錯誤。若已多次嘗試，請稍後再登入。」如果改成明講「已鎖定，還剩 N 分鐘」，任何人只要對一個 Email 連錯五次就能知道這個帳號存不存在。要改的話需要業主明確決定接受這個代價。
