# 已決定功能 A 批 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 完成五項互不相干的已決定功能：店長改派員工職稱（決策 43）、指派教練給會員、教材分公用與私人（決策 22）、問題回報後台（決策 26）、移除 hr-service 與 `supervisor_id`（決策 32）。

**Architecture:** 每個 Task 可以獨立開分支、獨立發 PR。Task 3 與 Task 5 各有一支資料庫遷移。

**Tech Stack:** Hono + Drizzle + PostgreSQL、Nuxt 4（admin-web、coach-app）、Vitest、bun。

**Spec:** `docs/product-decisions.md`（決策 22、26、30、32、43、51）

## Global Constraints

- 套件管理一律用 bun；commit 與 PR 不加任何 Claude 署名。
- 每個 Task 一個 commit（或一個 PR），先寫失敗的測試並確認它失敗，再實作。
- 遷移檔放 `drizzle/migrations/`，手寫 SQL、可重複執行，編號用當下最大號加一；同一個 commit 更新 `drizzle/schema/init.sql`。不需要登記 `_journal.json`（`0003` 之後都沒有登記）。
- 錯誤訊息與 UI 文字用繁體中文；admin-web 新頁面依 `docs/UIUX-DESIGN-SYSTEM.md`，照 `pages/marketing/coupons/` 的清單頁寫法與 `useCoupons.ts` 的 composable 寫法。
- 新的 admin-web 區段要同時加進 `layouts/default.vue` 的選單與 `utils/staff-navigation.ts` 的 `routes` 表。

## Review Focus

1. 店長把下屬改派到**與自己同級或更高**的職稱 → 403（否則 H1 重開）。
2. 教練 A 用 id 直接讀、改、刪教練 B 的私人教材 → 一律 404。
3. 同一位教練與會員「指派 → 解除 → 再指派」→ 不可撞唯一索引。
4. 他店店長處理本店會員的問題回報 → 404。
5. 刪除 `hr-service` 後，CI 其餘 job 與 Docker 建置仍通過。

---

### Task 1: 店長改派員工職稱（決策 43）

**Files:**
- Modify: `backend/src/routes/employees.ts`（`PATCH /:id`）
- Modify: `frontend/apps/admin-web/app/pages/hr/employees/[employeeId]/edit.vue`
- Test: `backend/tests/permission-escalation.test.ts`、`employee-detail-edit.test.ts`

**現況：** `jobTitleId` 與 `customPermissions` 同一個條件擋住，只有 admin 能改。前端用同一個 `permissionsLocked` 鎖住兩者。

**已替你決定的事：**
- `customPermissions` 維持只有 admin 能改。
- 店長改 `jobTitleId` 的規則與建立員工（POST）完全相同：新職稱等級必須**低於**自己，且 `outranksActor(db, actor, tenantId, { jobTitleId })` 為假。訊息沿用 POST 的兩則。
- 對象本身的限制沿用既有的「只能修改較低職級的員工」檢查，不另外加。
- 改自己的職稱仍由 `SELF_LOCKED_FIELDS` 擋住。
- 升遷紀錄路由（`hr-payroll.ts` 的 `無權限變更此職稱`）不動。

- [ ] **Step 1: 寫失敗的測試**
  - 店長把下屬改到另一個較低職稱 → 200，資料庫的 `jobTitleId` 已更新。
  - 改到與自己同級的職稱 → 403；改到等級低但帶有自己沒有的權限的職稱（檔內的 WIDE 設定）→ 403；兩者資料庫都沒變。
  - 店長送 `customPermissions` → 仍是 403；副店長送 `jobTitleId` → 403。
  - 既有的 `a manager cannot change a job title's permissionsConfig` 案例裡有一行斷言「店長改派職稱是 403」，要依新規則改寫（改派到 `TEST_JOB_TITLE_ID` 是否允許取決於等級，照實際等級寫）。
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3: 實作後端**：把 `jobTitleId` 從 admin-only 的條件拆出來，店長走上述兩個檢查。
- [ ] **Step 4: 前端**：職稱下拉改由 `isSelf || !['admin','manager'].includes(role)` 鎖定；自訂權限區塊維持原本的鎖定。測試：店長看得到可用的職稱下拉、看不到可編輯的權限區塊。
- [ ] **Step 5: 跑測試**：`permission-escalation`、`role-permissions`、`employees`、admin-web `pages/hr/employees`
- [ ] **Step 6: Commit** — `Let store managers reassign staff to lower job titles (decision 43)`

---

### Task 2: 指派教練給會員

**Files:**
- Modify: `backend/src/routes/members.ts`（三條新路由）
- Modify: `frontend/apps/admin-web/app/pages/members/[memberId]/index.vue`、`composables/useMembers.ts`（或同層新檔）
- Test: `backend/tests/coach-assignments.test.ts`、會員詳情頁測試

**現況：** `coach_member_assignments` 只有示範種子資料會寫入。教練端的學員清單、筆記、到期提醒都靠這張表，所以正式場館的教練看不到任何學員。

**Interfaces:**
- `GET /api/members/:id/coaches` → `{ id, coachId, coachName, role, assignedAt }[]`（只列 `unassignedAt` 為空的）
- `POST /api/members/:id/coaches`，內容 `{ coachId: uuid, role: 'PRIMARY' | 'SECONDARY' }` → 201
- `DELETE /api/members/:id/coaches/:assignmentId` → 200（把 `unassignedAt` 設為現在，不刪列）

**已替你決定的事：**
- 路由掛在 `/api/members` 下，所以權限就是「能修改會員的人」（櫃檯、副店長、店長、admin），由既有的權限中介層決定，不另加 `requireRole`。
- 教練必須是同場館、`status = 'ACTIVE'`、職稱通過 `isCoachJobTitle` 的員工，否則 400 `無效的教練`。不限制教練與會員同分店。
- 唯一索引是 `(coachId, memberId)` 且不含 `unassignedAt`：重新指派同一對時**更新舊列**（清掉 `unassignedAt`、更新 `assignedAt` 與 `role`），不要新增。已經是有效指派再指派一次 → 409 `此教練已指派給這位會員`。
- 每位會員最多一位有效的 `PRIMARY`。已有主要教練時再指派 `PRIMARY` → 409 `此會員已有主要教練`。
- 會員必須在操作人的分店範圍內（沿用該檔既有的會員範圍條件），否則 404。
- 不通知教練、不通知會員。

- [ ] **Step 1: 寫失敗的測試**：指派後教練端 `GET /api/coach/students` 看得到這位會員；解除後看不到；再指派成功且表內只有一列；兩條 409；無效教練 400；他店會員 404；行銷角色 403。
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3: 實作後端**
- [ ] **Step 4: 前端**：會員詳情頁加一張「教練」卡：列出有效指派（姓名、主要／協同、指派日期、解除按鈕）與一個新增列（教練下拉 + 角色 + 指派）。教練下拉的資料來源沿用 `components/classes/ClassForm.vue` 取授課教練的方式。
- [ ] **Step 5: 跑測試**
- [ ] **Step 6: Commit** — `Let staff assign coaches to members`

---

### Task 3: 教材分公用與私人（決策 22）

**Files:**
- Modify: `backend/src/db/schema.ts`（`teachingMaterials.isPublic`）
- Create: `drizzle/migrations/00NN_teaching_material_visibility.sql`；Modify: `drizzle/schema/init.sql`
- Modify: `backend/src/routes/coach-teaching-materials.ts`
- Create: `backend/src/routes/teaching-materials.ts`（員工端）；Modify: `backend/src/app.ts`
- Create: admin-web `pages/classes/materials/`（`index.vue`、`new.vue`、`[materialId].vue`）、`composables/useTeachingMaterials.ts`
- Modify: coach-app `types/coach.ts`、`pages/library/` 四頁
- Test: `backend/tests/coach-teaching-materials.test.ts`、`backend/tests/teaching-materials.test.ts`、前端對應測試

**現況（待辦的說法有一處不對）：** `teaching_materials` **沒有** `is_public` 欄位；`schema.ts` 裡那個 `isPublic` 是課程評價表的。目前每位教練都看得到全場館的教材，只有改與刪限本人。

**已替你決定的事：**
- 新欄位 `is_public boolean NOT NULL DEFAULT false`。**既有教材全部變成私人**（只有建立者看得到）。這會讓教練看不到別人以前建的教材，正是決策 22 要的結果；上線前請告知場館。
- 教練端：
  - 所有讀取（清單、分類、肌群、器材、搜尋、詳情、相關教材）的條件改成 `isActive AND (isPublic OR createdBy = coach.id)`。詳情目前連已刪除的都讀得到，一併修掉。
  - 新增一律 `isPublic = false`，請求內容帶 `is_public` 也忽略。
  - 改與刪的條件加上 `isPublic = false`。
  - 回應每筆多一個 `is_public`。
- 員工端新路由 `/api/teaching-materials`，`requireRole('admin', 'manager')`：清單（只列公用）、詳情、新增（`isPublic = true`、`createdBy = user.employeeId`）、修改、刪除（軟刪除）。欄位與驗證沿用教練端的 schema，抽成共用常數，不要複製一份。
- 「發布」的意思是管理層自己建立公用教材。不做「把教練的私人教材轉成公用」。
- admin-web 頁面放在課程底下：`/classes/materials`，選單加在課程群組，`staff-navigation` 的規則沿用 `/classes`（區段鍵是 `/classes`，不用新增）。但只有店長以上看得到新增與編輯按鈕（用 `useStoreManager`）。
- coach-app：公用教材顯示「公用」標籤，詳情頁不顯示編輯與刪除。

- [ ] **Step 1: 寫失敗的測試**
  - 既有的 `can read shared materials but cannot modify those owned by another employee` 改成：教練 B 對教練 A 的私人教材 GET、PATCH、DELETE 都是 404，清單與搜尋也沒有它。
  - 店長建立公用教材 → 兩位教練的清單都有、`is_public: true`；教練對它 PATCH、DELETE 是 404。
  - 教練新增時帶 `is_public: true` → 存成私人。
  - 已軟刪除的教材 `GET /:id` → 404。
  - 員工端：櫃檯 403；他場館的公用教材讀不到。
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3–4: 實作後端、遷移、兩個前端**
- [ ] **Step 5: 跑測試**（另跑 `coach-lesson-plans` 的測試，教案會引用教材 id）
- [ ] **Step 6: Commit** — `Split teaching materials into public and coach-private (decision 22)`

---

### Task 4: 問題回報後台（決策 26）

**Files:**
- Modify: `backend/src/routes/issue-reports.ts`
- Create: admin-web `pages/issues/index.vue`、`composables/useIssueReports.ts`
- Modify: admin-web `layouts/default.vue`、`utils/staff-navigation.ts`
- Test: `backend/tests/issue-reports.test.ts`（新檔，目前這條路由完全沒有測試）、頁面測試、`staff-navigation.test.ts`

**現況：** 員工端只有 `PATCH /:id`（改狀態、指派、填處理結果），沒有清單、沒有詳情、不通知會員。會員端的詳情頁已經會顯示狀態歷程裡每一筆的備註與處理人，所以員工的回覆只要寫進歷程，會員就看得到。

**Interfaces:**
- `GET /api/issue-reports?status&branchId&page&limit` → 清單，每筆含會員姓名與編號、分店、類型、標題、狀態、負責人、建立時間
- `GET /api/issue-reports/:id` → 詳情加 `statusHistory`（格式與會員端 `member-issues.ts` 的詳情一致）
- `PATCH /api/issue-reports/:id`：既有內容再加 `reply?: string`（1–2000 字）

**已替你決定的事：**
- 三條路由都是 `requireRole('admin', 'manager')`，範圍用既有的 `getStaffBranchIds`。櫃檯不能看也不能處理（現有的 PATCH 就是這樣，維持一致）。
- 狀態：後台只提供三個選項（已提交、處理中、已解決）。`CLOSED` 留在列舉裡不動，後台不提供。
- 回覆：`reply` 會新增一筆 `issue_status_logs`，`fromStatus` 與 `toStatus` 都是當下狀態（同一請求也改狀態時，就是那一筆狀態變更的 `note`）。`resolution` 欄位照舊，只在填了的時候更新。
- 通知：狀態有變或有 `reply` 時，在同一個交易內新增一筆會員通知。
  `notificationType: 'issue_updated'`、`title: '問題回報有新進度'`、`message` 是回覆內容或「狀態已更新為 <中文狀態>」、`referenceType: 'issue_report'`、`referenceId` 是回報 id。
  交易提交後呼叫 `pushService.sendToMember`，失敗只記 log，不影響回應。只改負責人不通知。
- admin-web：單一頁面 `/issues`，清單加右側滑出的詳情（歷程、狀態下拉、負責人下拉、回覆輸入框、送出）。選單放在「營運」群組。`staff-navigation` 加 `'/issues': { roles: ['manager'] }`。

- [ ] **Step 1: 寫失敗的測試**
  - 清單：店長只看得到本店的回報；`status` 篩選；櫃檯 403。
  - 詳情：他店回報 404；`statusHistory` 依時間排序。
  - PATCH `{ status: 'IN_PROGRESS' }` → 多一筆歷程、多一筆會員通知。
  - PATCH `{ reply: '已請廠商維修' }` → 歷程多一筆且 `note` 是該文字、狀態不變、會員通知的 `message` 是該文字；會員端詳情 API 讀得到這筆。
  - PATCH `{ assignedTo }` 而已 → 沒有新通知。
  - 推播丟例外時 PATCH 仍回 200。
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3–4: 實作後端與頁面**
- [ ] **Step 5: 跑測試**（另跑 `member-issues.test.ts`）
- [ ] **Step 6: Commit** — `Add the issue report back office: list, assignment, replies and member notifications (decision 26)`

---

### Task 5: 移除 hr-service 與 `supervisor_id`（決策 32）

**Files:**
- Delete: `hr-service/`（整個目錄）、`backend/packages/hr-business-logic/`（整個目錄）
- Modify: `backend/src/db/schema.ts`（`employees.supervisorId`）
- Create: `drizzle/migrations/00NN_drop_supervisor.sql`；Modify: `drizzle/schema/init.sql`（欄位與外鍵兩處）
- Modify: `.github/workflows/ci.yml`（`hr-service` job；`docker` job 裡建置與啟動 `hr-api` 的步驟與健康檢查）、`.github/workflows/dependency-audit.yml`、`.github/dependabot.yml`、`.github/bun-audit-known.txt`
- Modify: `frontend/packages/shared/types/schema.ts`、`frontend/apps/admin-web/app/composables/useEmployees.ts`（`supervisor_id`、`supervisorId`、`supervisor`）
- Modify: `README.md`、`docs/deployment-runbook.md`、`docs/SECURITY_AUDIT_REPORT.md` 中提到 hr-service 的段落

**現況：** `backend/src` 與 `backend/tests` 完全沒有引用 `hr-business-logic`，也沒有讀寫 `supervisor_id`。實際的核准規則在 `hr-requests.ts` 的 `canReview`，依角色與分店判斷（決策 30）。

**已替你決定的事：**
- 決策 32 的文字只說移除 `hr-business-logic` 裡的「主管鏈核准邏輯」。但這個套件唯一的使用者就是 `hr-service`，刪掉 `hr-service` 後整包都沒人用，所以**整包刪除**。
- 遷移一行：`ALTER TABLE employees DROP COLUMN IF EXISTS supervisor_id;`（外鍵會跟著消失）。舊的 `0004_hr_requests.sql` 保留不動。
- `docs/qa-reports/` 是歷史報告，不改。
- 前端 `fetchPendingApprovals(supervisorId)` 之類的參數名只是命名，改成 `reviewerId` 可做可不做；不做也不影響。

**動工前要先確認的事（不是程式問題）：**
- GitHub 分支保護若把 `hr-service` 設為必要檢查，刪掉 job 之後 PR 會永遠卡在等待。合併前先到設定把它從必要檢查移除。
- 正式環境若有部署 `hr-api` 容器或它的資料庫，另外下線；這份計畫不處理。

- [ ] **Step 1: 寫失敗的測試**：連測試資料庫查 `information_schema.columns`，`employees` 沒有 `supervisor_id`。
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3: 實作**
- [ ] **Step 4: 驗證**
  - `git grep -n -i "hr-service\|hr-business-logic\|supervisor_id\|supervisorId"`，結果只剩 `docs/qa-reports/`、`docs/product-decisions.md`、舊遷移檔與計畫文件。
  - 後端：完整測試、`lint`、`typecheck`、`bun run build`。
  - 前端：`typecheck` 與 admin-web 的 hr 測試。
  - 本機照 CI 的 `docker` job 步驟建後端映像並打健康檢查。
- [ ] **Step 5: Commit** — `Remove hr-service, hr-business-logic and employees.supervisor_id (decision 32)`
