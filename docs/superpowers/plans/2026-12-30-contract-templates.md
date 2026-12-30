# 合約套票第 2 批實作計畫：合約範本與法定代理人簽名

> **給實作者：** 依任務順序逐項完成，用核取方塊記錄進度。本批由業主實作、Claude 稽核。若改由 agent 執行，須使用 superpowers:subagent-driven-development 或 superpowers:executing-plans。

**目標：** 管理員可自行維護合約條款；會員先讀完整條款再簽名；未滿 18 歲須由法定代理人一起簽名；簽的文字與存檔的 PDF 完全相同。

**做法：** 新增 `contract_templates`，每次修改產生新版本，合約記住建立時的版本。條款由後端一個函式帶入資料，簽名畫面與 PDF 都用它。畫面送出簽名時附上條款的雜湊值，內容有變就拒絕。

**技術：** Hono、Drizzle、PostgreSQL 17、Zod 4、Puppeteer、Vitest、Nuxt 4、Playwright。不加套件。

**依據：** [合約套票設計](../specs/2026-12-30-contracts-packages-design.md)第 4、5.1、5.2、6、7、9 節。驗收案例 C08。

## 全域限制

- 從最新的 main 建立 `feat/contract-templates`。
- 上線前不寫遷移檔：改 `schema.ts`，再以 `bun run db:bootstrap-sql` 重新產生 `drizzle/schema/init.sql`。
- 範本是純文字，用 `{{欄位}}` 帶入資料，不接受 HTML。所有值輸出到 PDF 前都經過 `escapeHtml`，畫面一律用文字插值，不用 `v-html`。
- 身分證號只印末四碼，直接用現有的 `maskIdNumber`。完整號碼不可進入回應、日誌或錯誤訊息。
- 未成年判斷一律在後端，以臺北日期 `localToday()` 計算。
- UI 文字用繁體中文，樣式依 `docs/UIUX-DESIGN-SYSTEM.md`。
- 測試與示範資料只用虛構內容。舊合約的 25 條條款不要放進儲存庫，儲存庫是公開的。
- 提交時逐一指定檔案，不用 `git add .`。不加 Claude 署名。

## 本批不做

歷史合約、舊資料匯入、退費試算、線上簽約、範本刪除與停用、草稿切換到新版本、分店各自的範本、代理人與會員的關係欄位。

## 相對設計的調整

寫計畫時核對程式，有五處與原設計不同，設計文件已同步。先建草稿再簽名、簽約日改為當天、移除只補代表簽名，三項由業主於 2026-12-30 同意：

| 調整 | 原因 |
|---|---|
| 新增合約頁改成先建立草稿，再到明細頁簽名 | 現在這頁是先簽名、後建立合約，簽名時還沒有條款可讀 |
| 簽名須附上條款雜湊值 `termsDigest` | 現有的版本檢查只看合約。會員改名、改地址或管理員換範本時，仍會簽到與畫面不同的內容 |
| 草稿簽名時，`sign_date` 改為當天 | 現在存的是草稿建立日，放幾天才簽，條款上的簽約日就是錯的 |
| 移除「只補代表簽名」的流程 | 簽名與 PDF 一直是同時存入，正式環境不會有只簽一半的合約。留著會讓舊簽名套用到新條款 |
| 預覽分成畫面文字與下載 PDF | 後台的 CSP 不允許頁面內嵌 PDF，平板內嵌也常只顯示第一頁 |

## 最容易出錯的情況

| 情況 | 正確行為 | 測試在 |
|---|---|---|
| 店長直接呼叫新增範本的 API | 403。權限中介層不認得新模組，會放行店長，必須由路由自己擋 | 任務 1 |
| 會員姓名是 `{{總金額}}` 或含 `$&` | 照原字印出，不會再被代換一次 | 任務 2 |
| 開著簽名視窗時，會員改了姓名 | 409，重新顯示條款並清空簽名 | 任務 3 |
| 三張簽名都接近大小上限 | 不會被 2 MB 的請求上限擋下 | 任務 3 |
| 未成年會員只送本人簽名 | 400，沒有留下任何檔案 | 任務 3 |
| 375 × 667 要簽三次名 | 每個簽名板都捲得到，按鈕固定看得到 | 任務 5 |

---

### 任務 1：範本資料表與 API

**檔案**
- 修改：`backend/src/db/schema.ts`、`drizzle/schema/init.sql`、`backend/src/db/audit-tables.ts`、`backend/src/app.ts`、`backend/tests/helpers.ts`
- 新增：`backend/src/routes/contract-templates.ts`、`backend/src/services/contract-terms.ts`
- 測試：`backend/tests/contract-templates.test.ts`、`backend/tests/audit-triggers.test.ts`

**產出的介面**

```ts
// schema.ts
contractTemplates: id, tenantId, name varchar(100), planType, version integer, body text,
                   isActive boolean, createdAt,          // 以上皆不可空
                   createdBy → users.id（可空，onDelete: 'set null'，否則發布過範本的帳號刪不掉）
uniqueIndex('uq_contract_templates_active').on(tenantId, planType).where(sql`is_active`)
uniqueIndex('uq_contract_templates_version').on(tenantId, planType, version)

// services/contract-terms.ts
export const TERM_FIELDS = ['會員姓名', '電話', '地址', '身分證末四碼', '分店名稱', '分店地址', '方案名稱',
  '售出堂數', '單堂價', '總金額', '起始日', '到期日', '簽約日', '銷售人員'] as const
export type TermValues = Record<(typeof TERM_FIELDS)[number], string | null>
export function templateError(body: string): string | null
export function renderTerms(body: string, values: TermValues): string
```

| 路由 | 權限 | 內容 |
|---|---|---|
| `GET /api/contract-templates` | `requireRole('admin', 'manager')` | `{ templates, fields: TERM_FIELDS }`，新版在前 |
| `POST /api/contract-templates` | `requireRole('admin')` | 收 `{ name, planType, body, baseVersion: number \| null }`，回 201 與新版本 |

**實作要點**
- `body` 1–20,000 字，`name` 1–100 字，前後空白先去除。
- `templateError` 找出不存在的欄位，錯誤文字為「不認得的欄位：{{會員性名}}」。大括號不成對也要拒絕。欄位名前後允許空白，例如 `{{ 會員姓名 }}`。
- `renderTerms` 只代換一次，並用函式形式的 `replace`，否則值裡的 `$&` 會被當成特殊語法。沒有資料印「—」。
- 發布新版在同一交易：先把 `version = baseVersion` 且啟用中的那筆停用，沒有更新到就回 409；再新增 `baseVersion + 1`。`baseVersion` 為 `null` 時直接新增版本 1，撞到唯一索引（23505）也回 409。錯誤文字：「範本已被更新，請重新載入」。
- 不提供修改與刪除。要改回舊條款，就用舊內容發布成新版本，所以操作紀錄的「還原」不必支援這張表，現有規則會自動拒絕。
- 稽核設定用 `contract_templates: tenantLevel`。`helpers.ts` 的清理順序要在合約之後、使用者之前刪除範本。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 管理員發布第一版、第二版 | 版本為 1、2，只有版本 2 啟用，版本 1 的內容不變 |
| 期間制與計次制各發布一版 | 兩者同時啟用 |
| 店長 GET／POST | 200／403 |
| 櫃檯、人資、行銷 GET | 403 |
| 另一場館的管理員 GET | 看不到本場館的範本 |
| 內容含 `{{會員性名}}` | 400，錯誤文字指出這個欄位，資料庫沒有新增 |
| 內容含 `{{會員姓名` | 400 |
| 內容 20,001 字、空白內容 | 各回 400 |
| 內容含 `<script>` | 201，原字保存 |
| 兩位管理員同時以同一 `baseVersion` 發布 | 一個 201、一個 409，只有一個啟用中 |
| 兩位管理員同時發布第一版 | 同上 |
| 發布後查稽核紀錄 | 有新增一筆與停用一筆 |

- [x] **步驟 2：確認失敗，再實作**
- [x] **步驟 3：驗證** — `cd backend && bun run test:db && bunx vitest run tests/contract-templates.test.ts tests/audit-triggers.test.ts && bun run lint && bun run typecheck && bun run typecheck:tests`
- [x] **步驟 4：提交** — `feat(contracts): add versioned contract templates`

---

### 任務 2：帶入資料的條款與 PDF

**檔案**
- 修改：`backend/src/db/schema.ts`、`drizzle/schema/init.sql`、`backend/src/services/contract-terms.ts`、`backend/src/services/pdf.ts`、`backend/src/routes/contracts.ts`、`backend/src/routes/contract-templates.ts`、`backend/src/db/seed.ts`
- 測試：`backend/tests/contract-terms.test.ts`、`backend/tests/contract-templates.test.ts`

**產出的介面**

```ts
// contracts
templateId: uuid('template_id').references(() => contractTemplates.id)   // 可空

// services/contract-terms.ts
export async function activeTemplateId(exec, tenantId: string, planType: string): Promise<string | null>

// services/pdf.ts
export type ContractTerms = { templateId: string; name: string; version: number; text: string; digest: string }
export type ContractDocument = { memberVersion: string; data: ContractData; birthday: string | null; terms: ContractTerms | null }
export async function loadContractDocument(contractId, tenantId, branchIds): Promise<ContractDocument | null>
export async function renderContractPdf(document: ContractDocument, signatures?: ContractSignatures): Promise<Buffer>
```

`digest` 是條款文字、範本 ID、文件欄位、簽約日及合約與會員資料列版本一起計算的 SHA-256。即使範本未使用變更的欄位，簽名前也要重讀。前端原樣回傳 `digest`。`ContractSignatures` 在任務 3 定義，本任務先沿用現有的雙方簽名。

| 路由 | 權限 | 內容 |
|---|---|---|
| `GET /api/contracts/:id/terms` | 可看該合約者 | `{ terms: { name, version, text, digest } \| null, guardianRequired: boolean \| null }` |
| `POST /api/contract-templates/preview` | `requireRole('admin')` | 收 `{ planType, body, format: 'text' \| 'pdf' }`，用虛構資料產生，不儲存 |

**實作要點**
- 合約有三個建立點：新增、續約、轉讓。三處都在交易內寫入 `templateId`。
- 簽約前 `template_id` 為空的合約（建立時還沒有範本，或日後匯入的舊合約），使用目前啟用中的範本。
- `generateContractPdf` 改為組合上面兩個函式。已有存檔的合約仍直接回傳存檔，不重新產生。
- `generateContractHtml` 刪除寫死的 6 條，改印 `terms.text`，用 `white-space: pre-wrap` 保留換行。沒有範本時印「尚未設定合約條款，本文件不可用於簽約」。
- 簽名區加 `break-inside: avoid`，條款很長時簽名不會被切成兩頁。
- `signDate` 帶入值：草稿用當天，其他狀態用合約的 `sign_date`。
- 單堂價 = 總金額 ÷ 售出堂數，四捨五入到元；售出堂數為空或 0 時印「—」。金額格式 `NT$ 12,000`，日期格式 `YYYY-MM-DD`。
- 會員不在可管理分店時，`/terms` 回 404「會員不在您可管理的分店，請由管理員協助」。
- 生日為空時 `guardianRequired` 為 `null`。滿 18 歲的判斷：`today < 生日年份加 18 年的同月同日` 即未成年。用 `YYYY-MM-DD` 字串比較，2 月 29 日出生者會在 3 月 1 日成年，不必另外處理。
- `seed.ts` 為兩種方案類型各建一份範本，標題寫明「示範條款，不可用於正式簽約」。正式環境不執行 seed，所以不會帶入。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| `renderTerms` 14 個欄位都有值 | 全部代入，沒有殘留 `{{` |
| 地址、銷售人員為空 | 印「—」 |
| 會員姓名是 `{{總金額}}`；另一位是 `A$&B` | 兩者都照原字出現 |
| 會員姓名是 `王<b>` | HTML 中為 `王&lt;b&gt;`，`/terms` 回傳原字 |
| 有身分證號的會員 | 條款只有 `****` 加末四碼，回應內搜尋不到完整號碼 |
| 建立草稿後發布新版範本 | 草稿的 `/terms` 仍是舊版文字；新建的合約是新版 |
| 續約、轉讓的新合約 | `templateId` 是當時啟用中的版本 |
| 沒有範本時建立合約，之後才發布 | `/terms` 使用新發布的範本 |
| 沒有任何範本 | `terms` 為 `null`；未簽 PDF 印出不可簽約的說明 |
| 10 堂、總價 9,999 | 單堂價 `NT$ 1,000` |
| 他店合約、他場館合約的 `/terms` | 404 |
| 預覽 `text` 與 `pdf` | 分別回文字與 `%PDF-`，`files` 與 `contract_templates` 筆數不變 |
| 預覽含未知欄位 | 400 |

- [x] **步驟 2：確認失敗，再實作**
- [x] **步驟 3：看一份長條款 PDF** — 用約 5,000 字的虛構條款產生，確認換頁、換行、中文字型與簽名區完整
- [x] **步驟 4：驗證** — 同任務 1，改跑這兩個測試檔與 `tests/contracts*.test.ts`
- [x] **步驟 5：提交** — `feat(contracts): print contracts from the saved template version`

---

### 任務 3：簽名規則與法定代理人

**檔案**
- 修改：`backend/src/db/schema.ts`、`drizzle/schema/init.sql`、`backend/src/routes/contracts.ts`、`backend/src/services/pdf.ts`、`backend/tests/helpers.ts`
- 測試：`backend/tests/contract-signing.test.ts`（新）、`backend/tests/contracts-transfer-renew-signature-real-db.test.ts`、`backend/tests/front-desk-workflow.test.ts`

**產出的介面**

```ts
// contracts
guardianName: varchar('guardian_name', { length: 100 })
guardianPhone: varchar('guardian_phone', { length: 50 })
guardianSignature: uuid('guardian_signature')   // files.id
check('contracts_guardian_complete', sql`num_nonnulls(guardian_name, guardian_phone, guardian_signature) IN (0, 3)`)

// POST /api/contracts/:id/signature
{ image: string, representativeImage: string, termsAccepted: true, termsDigest: string,
  guardian?: { name: string, phone: string, image: string } }

// services/pdf.ts
export type ContractSignatures = { member: string; representative: string; guardian?: { name: string; phone: string; image: string } }

// tests/helpers.ts
export async function signatureBody(contractId: string, token: string, overrides?: object): Promise<object>
```

**實作要點**
- 檢查順序：合約存在 → 狀態可簽 → 有範本 → 有生日 → 雜湊值相符 → 未成年須有代理人 → 圖片格式。**全部通過才上傳第一個檔案。**
- 先讀合約的 `xmin`，再用 `loadContractDocument` 讀一次資料。雜湊值檢查與 PDF 都用同一個 `ContractDocument`，不可再查一次會員資料。
- 錯誤文字：沒有範本「尚未設定合約範本，請管理員先完成設定」；沒有生日「請先補上會員生日再簽約」；雜湊值不符回 409「條款或會員資料已變更，請重新閱讀後簽名」；缺代理人「會員未滿 18 歲，須由法定代理人一起簽名」。
- 代理人電話用現有的 `contactPhoneSchema`。成年會員送來的 `guardian` 不儲存。
- 更新時一併比對會員資料列版本，未綁定範本的合約另確認該範本仍啟用。若產生 PDF 期間資料變更，清除暫存檔並回 409。
- 更新合約時一起寫入 `templateId`、代理人三欄，草稿另寫 `signDate: localToday()`。重簽時沒有代理人就把三欄清成 `null`，並刪除舊的代理人簽名檔。
- **`SIGNATURE_MAX_BYTES` 改為 400 KB。** 請求上限是 2 MB，三張 512 KB 的圖編碼後剛好超過。錯誤文字一起改。
- 移除 `keepMember` 及 `pdf.ts` 讀取舊簽名的分支。刪除「preserves a legacy member signature」測試中補簽代表的部分，保留「缺任一方簽名回 400」。
- PDF 的簽名區：有代理人時排三格，標示「法定代理人」與姓名、電話。
- 合約明細回傳代理人姓名與電話；會員端與合約列表不回傳。
- 代理人簽名存在 `contract-signatures` 資料夾，現有的檔案刪除保護已涵蓋，不必改 `files.ts`。
- `helpers.ts` 的測試會員加上成年生日與兩份範本。`signatureBody` 先讀 `/terms` 再組出送出內容，現有簽約測試都改用它。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 成年會員完整簽約 | 200，`termsAccepted` 為 true，`templateId` 有值，代理人三欄為 `null` |
| 缺 `termsAccepted`、送 `false`、缺 `termsDigest` | 各回 400 |
| 讀條款後會員改名，再簽 | 409，合約未簽，檔案數不變 |
| 合約沒有 `templateId`，讀條款後管理員換版，再簽 | 409 |
| 17 歲會員只送本人與代表簽名 | 400，檔案數不變 |
| 17 歲會員，代理人缺姓名、電話、簽名或圖片損壞 | 各回 400，檔案數不變 |
| 17 歲會員三方簽名 | 200，三欄有值，`ContractData` 有三張簽名 |
| 當天滿 18 歲；隔天才滿 18 歲 | 前者不需代理人，後者需要 |
| 2008-02-29 出生，於 2026-02-28 與 2026-03-01 | 前者需要代理人，後者不需要 |
| 會員沒有生日 | 400，提示補生日 |
| 沒有範本 | 400，提示管理員設定 |
| 合約轉讓給 17 歲會員後補簽 | 需要代理人 |
| 三天前建立的草稿今天簽 | `signDate` 為今天，條款上的簽約日相同 |
| 已生效合約補簽 | `signDate` 不變 |
| 三張各約 390 KB 的有效 PNG | 200，不是 413 |
| 17 歲的草稿簽完，生日更正為成年後重簽 | 代理人三欄清空，三個舊檔案都刪除 |
| PDF 產生失敗 | 503，檔案數不變 |
| 代理人簽名檔用檔案 API 刪除 | 409 |
| 會員端合約列表與明細 | 沒有任何代理人欄位 |
| 直接寫入只有代理人姓名的合約 | 資料庫拒絕 |

- [x] **步驟 2：確認失敗，再實作**
- [x] **步驟 3：完整驗證** — `cd backend && bun run test:db && bun run test --run && bun run lint && bun run typecheck && bun run typecheck:tests`，並確認 `init.sql` 與 `schema.ts` 一致
- [x] **步驟 4：提交、推送** — `feat(contracts): require read terms and guardian signatures`

**停在這裡，交第一次稽核。** 不用開 PR，把 commit 編號與測試結果交給 Claude。

---

### 任務 4：後台「合約範本」頁

**檔案**
- 新增：`frontend/apps/admin-web/app/pages/admin/contract-templates.vue` 與同名 `.test.ts`、`frontend/apps/admin-web/app/composables/useContractTemplates.ts`
- 修改：`frontend/apps/admin-web/app/layouts/default.vue`、`frontend/apps/admin-web/app/utils/staff-navigation.ts`、`frontend/apps/admin-web/app/constants/audit-labels.ts`
- 測試：`frontend/apps/admin-web/app/utils/staff-navigation.test.ts`、`frontend/apps/admin-web/app/constants/audit-labels.test.ts`

**實作要點**
- 選單放在「系統管理 › 合約範本」。`/admin/contract-templates` 開放給店長，但店長只能看，沒有編輯區與發布按鈕。
- 上方切換「教練課（計次）」與「會籍（期間制）」。左邊編輯，右邊預覽，下方為歷史版本；900 px 以下改為上下排列。
- 可用欄位以按鈕列出，點一下插入到游標位置。欄位清單讀 API 的 `fields`，前端不另存一份。
- 「更新預覽」取文字版顯示；「下載預覽 PDF」沿用 `utils/export-list.ts` 的下載方式。
- 歷史版本可「載入到編輯區」，再發布成新版本。
- 發布前確認：「新合約會使用這個版本。已建立的草稿仍用原本的條款。」
- 409 時保留輸入內容並顯示提示，不可清空使用者打好的條款。離開頁面前若有未發布內容，要先確認。
- 沒有啟用中的範本時，頁面上方提示「尚未設定，目前無法簽約」。

- [ ] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 管理員編輯並發布 | 送出 `baseVersion` 為目前版本 |
| 尚無範本時發布 | 送出 `baseVersion: null` |
| 店長開啟 | 看得到內容與歷史版本，沒有編輯與發布 |
| 點欄位按鈕 | 在游標位置插入 `{{會員姓名}}` |
| 後端回 400 未知欄位 | 顯示後端的錯誤文字 |
| 後端回 409 | 輸入內容仍在 |
| 切換方案類型 | 各自的草稿內容不會互相覆蓋 |
| 櫃檯 | 選單沒有這一項，直接開網址被擋 |

- [ ] **步驟 2：確認失敗，再實作**
- [ ] **步驟 3：驗證** — `cd frontend && bun run test --run && bun run lint && bun run typecheck`
- [ ] **步驟 4：提交** — `feat(admin): manage contract templates`

---

### 任務 5：簽名視窗與新增合約流程

**檔案**
- 新增：`frontend/apps/admin-web/app/components/ContractSignDialog.vue` 與同名 `.test.ts`
- 修改：`frontend/apps/admin-web/app/pages/contracts/[contractId].vue`、`frontend/apps/admin-web/app/pages/contracts/new.vue`、`frontend/apps/admin-web/app/composables/useContracts.ts`、`frontend/apps/admin-web/app/constants/index.ts`
- 測試：以上兩頁現有的 `.test.ts`

**產出的介面**

```ts
// ContractSignDialog.vue
props: { contractId: string; memberId: string }
emits: { signed: []; close: [] }

// useContracts.ts
getContractTerms(id): Promise<{ terms: { name; version; text; digest } | null; guardianRequired: boolean | null } | null>
signContract(id, body: SignContractBody): Promise<{ ok: true } | { ok: false; status: number; error: string }>
```

**實作要點**
- 由上到下：條款全文、「已閱讀並同意以上條款」、會員簽名、法定代理人（未成年才出現：姓名、電話、簽名）、健身房代表簽名。內容區捲動，標題與按鈕固定。條款不另設內層捲動，避免平板上捲錯區塊。
- 缺任何一項時「儲存簽名」停用，並以文字說明還缺什麼。
- 沒有生日：不顯示簽名板，提供前往會員編輯頁的連結。沒有範本：提示管理員先設定，管理員另有連結。
- 409：重新讀取條款，清空勾選與所有簽名，並顯示原因。其他失敗保留簽名，讓櫃檯直接重試。
- 新增合約頁改為兩步。第二步的按鈕為「建立並前往簽約」與「先存草稿」。前者建立後開啟 `/contracts/:id?sign=1`，明細頁載入後自動打開簽名視窗，並移除網址上的 `sign`，重新整理時不會再次跳出。
- 移除 `new.vue` 的簽名板、摘要條款與相關欄位，以及明細頁的 `keepMemberSignature`。`constants` 中不再使用的簽名文字一併刪除。
- 明細頁有代理人時顯示姓名與電話。

- [ ] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 開啟簽名視窗 | 顯示 API 回傳的條款全文，含換行 |
| 條款含 `<b>` | 顯示原字，沒有產生元素 |
| 未勾選同意 | 「儲存簽名」停用 |
| 成年會員 | 兩個簽名板，沒有代理人欄位，送出內容沒有 `guardian` |
| 未成年會員 | 三個簽名板；缺姓名或電話時不能送出；送出內容有 `guardian` |
| `guardianRequired` 為 `null` | 沒有簽名板，有前往補生日的連結 |
| `terms` 為 `null` | 沒有簽名板，有設定提示 |
| 送出後收到 409 | 重新讀取條款，勾選與簽名清空 |
| 送出後收到 503 | 簽名仍在，可再次送出 |
| 送出中連按兩次 | 只送一次 |
| 新增合約「建立並前往簽約」 | 只建立一次，導向 `?sign=1` |
| 新增合約「先存草稿」 | 導向明細，不開簽名視窗 |
| `?sign=1` 但合約已簽 | 不開簽名視窗 |

- [ ] **步驟 2：確認失敗，再實作**
- [ ] **步驟 3：驗證** — 同任務 4
- [ ] **步驟 4：提交** — `feat(admin): read the terms before signing a contract`

---

### 任務 6：端對端測試、文件與開 PR

**檔案**
- 新增：`frontend/e2e/26-contract-templates.spec.ts`
- 修改：`frontend/e2e/17-revenue-lifecycle.spec.ts`、`frontend/e2e/18-frontdesk-workflows.spec.ts`、`docs/product-decisions.md`、`docs/launch-checklist.md`、`docs/superpowers/specs/2026-12-30-contracts-packages-design.md`

**實作要點**
- 17、18 兩支現有測試會因新規則失敗：建立會員時要填生日；17 直接呼叫簽名 API，須先讀 `/terms`；18 改走新的建立流程。
- 產品決策新增第 125 條：條款由管理員以版本維護，合約固定使用建立時的版本；簽約前須閱讀並同意；未滿 18 歲須由法定代理人一起簽名。並在決策 5、25 註記。
- 上線清單新增兩項：正式條款經律師看過後，兩種方案類型都要發布；確認未成年會員都有生日。

- [ ] **步驟 1：端對端測試** — 管理員發布範本 → 櫃檯建立 17 歲會員與合約 → 條款顯示會員姓名與金額 → 只簽本人時不能送出 → 補上代理人後完成三方簽名 → 下載簽署版 PDF → 管理員再發布新版 → 已簽合約下載的 PDF 位元組不變
- [ ] **步驟 2：手機尺寸測試** — 375 × 667 開啟三方簽名視窗，每個簽名板都能捲到並簽名，「儲存簽名」實際按得到
- [ ] **步驟 3：完整驗證** — 前後端全套測試、lint、typecheck、三端端對端測試、`init.sql` 與 `schema.ts` 一致
- [ ] **步驟 4：看畫面** — 範本頁、簽名視窗（成年、未成年、缺生日、缺範本）、新增合約頁，各看 390、820、1440 寬度與深淺色；另看一份三方簽名 PDF
- [ ] **步驟 5：提交、推送、開 PR**，先不要合併，把編號交給 Claude 做最終稽核

PR 說明請列出：實體平板的手寫簽名尚待實機確認。

本批改了資料表。合併後，本機的 `gym_nexus` 要執行 `bun run db:push`，它會一併安裝新表的稽核觸發器；再由管理員發布範本，否則不能簽約。
