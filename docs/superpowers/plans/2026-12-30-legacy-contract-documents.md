# 合約套票第 3 批實作計畫：歷史合約的保存、檢視與連結

> **給實作者：** 依任務順序逐項完成，用核取方塊記錄進度。本批由業主實作、Claude 稽核。若改由 agent 執行，須使用 superpowers:subagent-driven-development 或 superpowers:executing-plans。

**目標：** 舊系統的已簽合約有地方可放、查得到原文與筆跡，並能由店長連結到新系統的合約。

**做法：** 新增一張 `legacy_contract_documents`，原文與筆跡用現有的 `encryptField` 加密。後端在會員路由下加三個 API，後台會員頁加一個「歷史合約」區塊。每次開啟全文，都在操作紀錄留下查閱紀錄。本批只做表、API 與畫面，**真實資料由第 4 批匯入**，所以本批全部用虛構資料驗證。

**技術：** Hono、Drizzle、PostgreSQL 17、Zod 4、Vitest、Nuxt 4、Playwright。不加套件。

**依據：** [合約套票設計](../specs/2026-12-30-contracts-packages-design.md)第 3.2、4、5.5、6、7、9 節。驗收案例 C01、C02 的檢視與連結部分；匯入 164 份與產生候選清單屬於第 4 批。

## 全域限制

- 從最新的 main 建立 `feat/legacy-contracts`。
- 上線前不寫遷移檔：改 `schema.ts`，再以 `bun run db:bootstrap-sql` 重新產生 `drizzle/schema/init.sql`。
- 正文含身分證全碼。正文、筆跡與標題都不可進入日誌、錯誤訊息或網址。
- 測試與示範資料只用虛構內容。儲存庫是公開的，**舊合約的條款與任何真實筆跡都不要放進來**。
- UI 文字用繁體中文，樣式依 `docs/UIUX-DESIGN-SYSTEM.md`。
- 提交時逐一指定檔案，不用 `git add .`。不加 Claude 署名。

## 本批不做

匯入程式、自動配對、批次確認、下載或列印歷史合約、全文搜尋、會員端與教練端檢視、修改或刪除、合約明細頁反向顯示、查閱時要求填理由、其他頁面的查閱紀錄。

## 舊資料的樣子

已核對備份的格式（只看結構）。寫程式與測試時以此為準：

| 項目 | 實際情況 |
|---|---|
| 正文 | 純文字，約 5,700 字、201 行，沒有 HTML。含 Unicode 相容字元，**照原字保存與顯示，不做正規化** |
| 筆跡 | JSON：`[[{ x, y, time, color }]]`，外層是筆畫，內層是點。1–39 筆、共 9–443 點 |
| 座標 | x 為 −17 至 752，y 為 −213 至 246，有小數。負值是簽到框外 |
| 筆畫 | 有些只有一個點，沒有空筆畫。顏色全為黑色 |
| 狀態 | 全部是已簽署，所以不建狀態欄，畫面固定顯示「已簽署」 |
| 時間 | 建立時間與更新時間完全相同 |
| 每位會員 | 1–5 份 |

## 最容易出錯的情況

| 情況 | 正確行為 | 測試在 |
|---|---|---|
| 櫃檯直接呼叫全文 API | 403。清單仍看得到標題與簽約日 | 任務 2 |
| 店長打開全文，日後查不出是誰看的 | 每次開啟留一筆紀錄；紀錄寫不進去就不回傳全文 | 任務 2 |
| 連結後自動重讀全文，多記一筆沒發生的查閱 | 連結 API 直接回傳新狀態，畫面不重讀 | 任務 2、3 |
| 用甲會員的網址讀乙會員的歷史合約 | 404 | 任務 2 |
| 兩位店長同時連結到不同合約 | 一個 200、一個 409，不互相覆蓋 | 任務 2 |
| 連結後，舊系統的更新時間被改掉 | 維持原值 | 任務 2 |
| 單點筆畫與負座標 | 都畫得出來，不被裁掉 | 任務 3 |
| 開甲文件，未載入完就關閉改開乙文件 | 只顯示乙，不會跳出甲的內容 | 任務 3 |
| 深色模式 | 黑色筆跡在白底上，看得見 | 任務 3 |

---

### 任務 1：資料表、加密與稽核範圍

**檔案**
- 修改：`backend/src/db/schema.ts`、`drizzle/schema/init.sql`、`backend/src/db/audit-tables.ts`、`backend/src/services/personal-data.ts`、`backend/tests/helpers.ts`、`frontend/apps/admin-web/app/constants/audit-labels.ts`
- 修改文件：`docs/disaster-recovery.md`、`docs/SECURITY.md`、`docs/environment-variables.md`、`docs/deployment-runbook.md`、`docs/launch-checklist.md`
- 測試：`backend/tests/personal-data.test.ts`、`backend/tests/audit-triggers.test.ts`

**產出的介面**

```ts
// schema.ts
legacyContractDocuments = pgTable('legacy_contract_documents', {
  id uuid PK, tenantId → tenants.id 不可空, memberId → members.id 不可空,
  contractId → contracts.id 可空, coachEmployeeId → employees.id 可空,
  title varchar(255) 不可空, content text 不可空, signature text 不可空,
  signedAt、createdAt、updatedAt timestamptz 不可空、無預設值,
  linkReason varchar(500) 可空,
})
index('idx_legacy_contracts_member').on(memberId, signedAt)
check('legacy_contract_documents_encrypted', content LIKE 'v1.%' AND signature LIKE 'v1.%')
check('legacy_contract_documents_link_reason', contract_id IS NULL OR link_reason IS NOT NULL)

// tests/helpers.ts，也供任務 4 的 e2e fixture 使用
export function legacyContractRow(overrides?: { memberId?, tenantId?, content?: string, signature?: string, … })
```

**實作要點**
- 加密的 context 為 `legacy_contract_documents.content:<id>` 與 `legacy_contract_documents.signature:<id>`，`id` 用小寫。`legacyContractRow` 收明碼、回傳加密後的資料列。筆跡存原始 JSON 字串，不改格式。
- 三個時間都不給預設值。匯入漏填時直接失敗，不會默默寫成今天。
- `audit-tables.ts` 用 `{ ...viaMember, redact: ['content', 'signature'] }`。不要加進 `audit-revert.ts` 的 `GENERIC_TABLES`，操作紀錄就會自動拒絕還原。
- `assertPersonalDataKey` 的抽樣清單加入這兩欄。
- `helpers.ts` 的清理順序：在合約與會員**之前**刪除，兩個測試場館都要。
- 後台欄位名稱：表名「歷史合約」，其餘缺的欄位照 `audit-labels.test.ts` 的失敗訊息補齊。
- 文件凡是列出 `PERSONAL_DATA_KEY` 保護範圍的地方，都加上歷史合約的正文與筆跡。`disaster-recovery.md` 換金鑰那段寫著「all six columns」，改為八欄並列出兩個新欄位。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 正文是明碼、筆跡是明碼，各寫入一次 | 都被資料庫拒絕 |
| 有連結但沒有理由 | 被資料庫拒絕 |
| 只有歷史合約、且用另一把金鑰加密 | `assertPersonalDataKey` 指出是哪一欄；兩欄各測一次 |
| 新增一筆後查稽核紀錄 | 有紀錄，`content`、`signature` 都不在 `new_values`，會員與場館歸屬正確 |

- [x] **步驟 2：確認失敗，再實作**
- [x] **步驟 3：驗證** — `cd backend && bun run test:db && bunx vitest run tests/personal-data.test.ts tests/audit-triggers.test.ts && bun run lint && bun run typecheck && bun run typecheck:tests`，再執行 `cd ../frontend && bunx vitest run apps/admin-web/app/constants/audit-labels.test.ts`
- [x] **步驟 4：提交** — `feat(contracts): store encrypted legacy contract documents`

---

### 任務 2：清單、全文與連結 API

**檔案**
- 新增：`backend/src/routes/member-legacy-contracts.ts`
- 修改：`backend/src/routes/members.ts`（掛上路由；會員範圍檢查 `scopedMemberCondition` 改為匯出或移到共用檔，不要複製一份）
- 修改：`backend/src/services/audit-context.ts`、`backend/src/services/audit-revert.ts`、`backend/src/routes/audit-logs.ts`（查閱紀錄）
- 測試：`backend/tests/legacy-contracts.test.ts`

**產出的介面**

| 路由 | 權限 | 回傳 |
|---|---|---|
| `GET /api/members/:id/legacy-contracts` | 可看該會員者 | `{ id, title, signedAt, linked: boolean }[]`，依 `signedAt`、`id` 由新到舊 |
| `GET /api/members/:id/legacy-contracts/:docId` | `requireRole('admin', 'manager')` | 上列欄位加 `content: string`、`signature: { x: number; y: number }[][] \| null`、`version: string`、`coachName: string \| null`、`createdAt`、`updatedAt`、`linkReason: string \| null`、`contract: { id, contractNo } \| null` |
| `PUT /api/members/:id/legacy-contracts/:docId/link` | `requireRole('admin', 'manager')` | 收 `{ contractId: uuid \| null, reason, expectedVersion?: string }`，回更新後的 `{ linked, linkReason, contract, version }` |

**實作要點**
- 三個路由都先確認會員在可管理範圍內，否則 404「會員不存在」。文件以 `id`、`memberId`、`tenantId` 三個條件查，查不到回 404「歷史合約不存在」。網址的 ID 都用 uuid 驗證並轉小寫。
- 全文路由設 `Cache-Control: private, no-store`。清單查詢不要選取 `content`、`signature`。
- 筆跡解密後用 Zod 驗證並只留 `x`、`y`。JSON 損壞或格式不符時回 `signature: null`，正文照常回傳。**不要記錄 `JSON.parse` 的原始錯誤**，它的訊息會帶出部分內容。
- 正文無法解密時回 500「歷史合約無法解密，請聯絡系統管理員」，日誌只記文件 ID。
- `contract` 只在該合約屬於可管理分店時回傳；`linked` 為 `true` 而 `contract` 為 `null`，代表連到其他分店的合約。
- `reason` 去除前後空白後 1–500 字，連結與解除都必填，存進 `link_reason`。
- 連結在同一交易：先以 `for('share')` 鎖住可管理的會員，避免等待時轉店，再以 `for('update')` 鎖住文件並檢查：
  - 後台每次送出都帶上次取得的 `version` 作為 `expectedVersion`。比對文件的 `xmin`，不同時回 409，避免舊視窗解除別人剛換上的合約。直接呼叫 API 未帶版本時仍檢查連結狀態。
  - 已有連結又送 `contractId`，或沒有連結卻送 `null`：409「連結已變更，請關閉後重新開啟」。畫面正常操作不會送出這兩種，只有別人先改過才會發生。
  - 合約不是這位會員的，或不在可管理分店：400「請選擇這位會員的合約」。兩種情況訊息相同，不透露其他合約是否存在。
- 只更新 `contract_id` 與 `link_reason`，**不更新 `updated_at`**。不寫合約紀錄，也不動合約。

**查閱紀錄**
- 全文路由在解密成功後、回傳之前，用現有的 `recordAuditEvent` 寫一筆：`action: 'read'`、`resourceType: 'legacy_contract_documents'`、`resourceId` 為文件 ID、`branchId` 為會員主店、`metadata: { memberId }`。人員、時間、IP 由函式自動帶入。標題、正文、筆跡都不要放進去。
- `branchId` 一定要給。少了它，店長在操作紀錄頁看不到這筆，只有管理員看得到。
- 寫入失敗就讓請求失敗（500），**不要 catch 後照樣回傳**。這點和登入紀錄不同，登入紀錄寫不進去仍會放行。
- `AuditEvent` 的 `action` 加上 `'read'`。資料庫的動作清單已經有這個值，不必改表。
- `audit-revert.ts` 判斷「這是查核用的紀錄」的清單加上 `'read'`。
- `audit-logs.ts` 的 `subject` 加上 `legacy_contract_documents`，顯示會員姓名。查閱與連結的紀錄都不含姓名，不加就看不出是誰的合約。
- 每次開啟都記，不合併同一人的重複查閱。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 櫃檯讀清單 | 200，每筆只有 `id`、`title`、`signedAt`、`linked` |
| 櫃檯、副店長讀全文與連結 | 各回 403 |
| 店長讀全文 | 200，正文逐字相同（含相容字元與換行），筆跡點數相同且沒有 `time`、`color`，回應標頭含 `no-store` |
| 其他分店的店長、另一場館的管理員 | 三個路由都是 404 |
| 用甲會員的網址讀寫乙會員的文件 | 404，沒有寫入 |
| 大寫的文件 ID | 可以解密 |
| 店長開啟全文兩次 | 操作紀錄多兩筆 `read`，有正確的人員、文件 ID、會員主店；整筆紀錄不含標題、正文與筆跡 |
| 讀清單、櫃檯讀全文（403）、會員不符（404）、正文損壞（500） | 都沒有 `read` 紀錄 |
| 模擬紀錄寫入失敗 | 500，回應不含正文 |
| 店長在操作紀錄頁查 `action=read` | 看得到，對象顯示會員姓名；其他分店的店長看不到 |
| 還原查閱紀錄 | 拒絕，說明這是查核用的紀錄 |
| 筆跡解密後不是合法 JSON | 200，`signature` 為 `null`，正文正常；日誌不含筆跡內容 |
| 正文密文損壞 | 500，回應與日誌都不含密文 |
| 連結同會員的合約，解除，再連另一份 | 都是 200，回傳更新後的連結，沒有新增 `read` 紀錄；合約的堂數、金額、期限、狀態與 `updated_at` 不變，文件的 `updated_at` 不變 |
| 已連結時直接改連 | 409，維持原連結 |
| 兩位店長同時連結到不同合約 | 一個 200、一個 409 |
| 會員轉出分店後，原店長的連結請求才取得鎖 | 404，文件不變 |
| 另一位店長已解除並改連，舊視窗再次解除 | 409，保留新連結 |
| 連到其他會員的合約、其他分店的合約、不存在的合約 | 都是 400，訊息相同 |
| 理由為空白、501 字，或沒有送 | 400 |
| 已連到其他分店合約時讀全文 | `linked` 為 `true`，`contract` 為 `null` |
| 連結後查操作紀錄並嘗試還原 | 看得到連結前後與理由；還原被拒絕 |

- [x] **步驟 2：確認失敗，再實作**
- [x] **步驟 3：驗證** — `cd backend && bunx vitest run tests/legacy-contracts.test.ts tests/members.test.ts tests/audit-revert.test.ts && bun run lint && bun run typecheck && bun run typecheck:tests`
- [x] **步驟 4：提交** — `feat(contracts): view and link legacy contract documents`

---

### 任務 3：會員頁「歷史合約」

**檔案**
- 新增：`frontend/apps/admin-web/app/composables/useLegacyContracts.ts`、`frontend/apps/admin-web/app/components/LegacyContracts.vue` 與同名 `.test.ts`
- 修改：`frontend/apps/admin-web/app/pages/members/[memberId]/index.vue` 與 `index.test.ts`
- 修改：`frontend/apps/admin-web/app/constants/audit-labels.ts`、`frontend/apps/admin-web/app/pages/admin/audit-logs/index.vue` 與 `index.test.ts`

**介面**

```ts
// LegacyContracts.vue，放在「合約紀錄」下方
defineProps<{ memberId: string; contracts: ContractView[] }>()   // 直接用頁面已載入的合約當選項
```

**畫面**
- 沒有歷史合約時，整個區塊不顯示。清單載入失敗時顯示原因與「重試」，不影響頁面其他部分。
- 每筆一列：標題、簽約日（臺北時間）、「已連結」或「未連結」標籤。只有管理員與店長（`useStoreManager`）看得到「查看」按鈕。
- 按「查看」開 `AppModal`，標題列與按鈕固定，中間可捲動，依序為：簽約時間（到秒）、簽約教練、已簽署、原建立與更新時間、筆跡、連結、正文。正文很長，所以連結放在正文前面。
- 正文用文字插值加 `white-space: pre-wrap; overflow-wrap: anywhere`，不用 `v-html`。
- 筆跡用 `<svg role="img" aria-label="會員簽名">`：
  - `viewBox` 由所有點的最小與最大座標各外擴 10 算出，不寫死大小。
  - 每筆一個 `path`，`d` 為 `M x y L x y …`。**只有一點時也要補 `L x y`**，再配合 `stroke-linecap="round"` 才會畫出圓點。
  - 白底、`#1c1c1e` 筆跡，深色模式不變。`signature` 為 `null` 時顯示「筆跡無法顯示」。
- 連結區：
  - 未連結：選擇合約（合約編號、方案、起始日、堂數）、填理由、按「連結合約」。會員沒有合約時顯示「這位會員沒有可連結的合約」。
  - 已連結：顯示合約編號（可點進明細）與理由，填理由後可「解除連結」。`contract` 為 `null` 時顯示「已連結其他分店的合約」。
  - 理由空白或未選合約時停用按鈕。送出中停用按鈕與關閉。
  - 成功後用回傳的狀態更新連結區，並重新載入清單。**不要重新載入全文**，否則會多記一筆查閱。失敗時顯示後端原因，保留已填的理由。
- 全文上方加一行小字「開啟全文會留下查閱紀錄」。
- 視窗底部顯示文件編號（`id`），方便和操作紀錄對照。
- 操作紀錄頁：`actionLabels` 加上 `read: '查閱'`，篩選選單會自動出現；明細中動作為 `read` 時顯示「文件編號：…」，現在的明細不顯示編號。
- 關閉視窗時清空全文。載入中關閉再開另一份，晚到的回應要丟棄。不要把全文放進 `useState` 或 API 快取。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 沒有歷史合約 | 不顯示區塊 |
| 清單載入失敗後重試 | 先顯示原因，重試後顯示清單 |
| 櫃檯 | 看得到標題，沒有「查看」按鈕，沒有呼叫全文 API |
| 店長開啟 | 正文換行保留，`<b>` 印成文字；時間為臺北時間（用 UTC 17:00 的資料，日期要是隔天） |
| 筆跡含負座標與單點筆畫 | `viewBox` 包住全部點；單點的 `path` 有 `L` |
| `signature` 為 `null` | 顯示「筆跡無法顯示」，正文仍在 |
| 連結後再解除 | 送出選到的合約與理由，連結區更新、清單重新載入，全文 API 從頭到尾只呼叫一次 |
| 409 | 顯示原因、保留理由，沒有重新呼叫全文 API |
| 操作紀錄頁開啟一筆 `read` | 顯示「查閱歷史合約」、會員姓名與文件編號，沒有還原按鈕 |
| 開甲後關閉，再開乙，甲較晚回應 | 只顯示乙 |
| 關閉視窗 | 正文從畫面移除 |

- [x] **步驟 2：確認失敗，再實作**
- [x] **步驟 3：看畫面** — 320、375 × 667、820、1440，深淺色各一次。確認長正文捲得到底、按鈕固定、沒有橫向溢出
- [x] **步驟 4：驗證** — `cd frontend && bun run lint && bun run typecheck && bun run test --run`
- [x] **步驟 5：提交** — `feat(admin): show and link legacy contracts on the member page`

---

### 任務 4：端對端測試、文件與 PR

**檔案**
- 新增：`frontend/e2e/27-legacy-contracts.spec.ts`、`backend/tests/e2e-legacy-contract-fixture.ts`
- 修改：`docs/product-decisions.md`

- [x] **步驟 1：端對端測試**，全程用真實後端：
  1. fixture 為會員建立一份 201 行的虛構歷史合約，筆跡含負座標與單點，另建兩份合約。
  2. 櫃檯登入，看得到標題，沒有「查看」，直接呼叫全文 API 回 403。
  3. 店長在 375 × 667 開啟，捲到最後一行，連結第一份合約。
  4. 重新整理後顯示「已連結」，解除，再連結第二份。
  5. 店長到操作紀錄頁，篩選查閱動作，看得到自己開啟的紀錄與會員姓名。
- [x] **步驟 2：新增決策 126**：歷史合約原文與筆跡加密保存、不可修改或刪除；全文只有管理員與店長可看，每次開啟都留下查閱紀錄，紀錄寫不進去就不能看；櫃檯只看標題與簽約日；連結必填理由，改連須先解除，不影響合約的堂數、金額、期限與狀態。決策 97 的不可還原清單加註「查閱」。
- [x] **步驟 3：完整驗證**
  - `cd backend && bun run lint && bun run typecheck && bun run typecheck:tests && bun run test --run`
  - `cd frontend && bun run lint && bun run typecheck && bun run test --run`
  - `bun run db:bootstrap-sql` 的輸出與 `drizzle/schema/init.sql` 相同
- [x] **步驟 4：提交並開 PR**，不要合併，交稽核。提交：`test(contracts): cover legacy contract viewing and linking end to end`

## 稽核時會查

- 逐一拿掉保護，確認測試會失敗：角色限制、會員範圍、文件與會員的對應、合約與會員的對應、先解除才能改連、`no-store`、稽核排除欄位、明碼拒收、晚到回應、查閱紀錄的寫入、寫入失敗時擋下全文。
- 以真實 API 建立一份文件後，在 `pg_dump` 與 API 日誌搜尋正文與筆跡，須為 0 筆。
- 用正式模式換一把金鑰啟動，須拒絕啟動。
- 四種寬度與深淺色的實際畫面。

## 接下來（不在本批）

第 4 批匯入時才寫入 164 份真實合約、產生 `contract-links.csv`，並由店長確認 104 份候選。
