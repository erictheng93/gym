# 合約套票第 2 批實作計畫：合約範本與法定代理人簽名

> **給實作者：** 依任務順序逐項完成，用核取方塊記錄進度。本批由業主實作、Claude 稽核。若改由 agent 執行，須使用 superpowers:subagent-driven-development 或 superpowers:executing-plans。

**目標：** 管理員可自行維護合約條款；合約交付滿三日後，會員讀完整條款再簽名；未滿 18 歲須由法定代理人一起簽名；簽的文字與存檔的 PDF 完全相同。

**做法：** 新增 `contract_templates`，每次修改產生新版本，合約記住建立時的版本。條款由後端一個函式帶入資料，簽名畫面與 PDF 都用它。畫面送出簽名時附上條款的雜湊值，內容有變就拒絕。

**技術：** Hono、Drizzle、PostgreSQL 17、Zod 4、Puppeteer、Vitest、Nuxt 4、Playwright。不加套件。

**依據：** [合約套票設計](../specs/2026-12-30-contracts-packages-design.md)第 4、5.1、5.2、5.2.1、6、7、9 節。驗收案例 C08。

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
| 簽名時，`sign_date` 一律改為當天 | 現在存的是草稿建立日或轉讓日，放幾天才簽，條款上的簽約日就是錯的。已生效合約補簽原定不變，4A 稽核後業主同意一併改（任務 5） |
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
| PDF 印了金額，但條款沒寫金額 | 簽名前看得到同一份摘要；金額一改就要重讀 | 任務 3A |
| 簽名途中會員在手機登出 | 印出的內容沒變，簽名不作廢 | 任務 3A |
| 清空後重新簽名 | 舊筆跡真的消失，不會混進新簽名 | 任務 5 |
| 沒有交付，直接呼叫簽名 API | 400。前端停用按鈕不夠，後端必須自己擋 | 任務 4A |
| 審閱期吃掉合約效期 | 交付時起訖日順延同樣天數，總天數不變 | 任務 4A |
| 交付後又套用或還原優惠券 | 金額變了，交付日要清除 | 任務 4A |

## 2026-12-30 試作與審查後的修訂

計畫先經獨立審查，再在暫存副本試作並執行測試，也用任務 1–3 的正式程式搭配試作前端走過完整流程。任務 1–3 的程式可沿用，需補正的集中在任務 3A；任務 4–6 已直接改寫。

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

`digest` 是印出內容的 SHA-256，涵蓋範圍以任務 3A 為準。即使條款沒用到變更的欄位，只要 PDF 會印，簽名前就要重讀。前端原樣回傳 `digest`。`ContractSignatures` 在任務 3 定義，本任務先沿用現有的雙方簽名。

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
- 更新時一併比對會員、分店、方案及銷售人員資料列版本，未綁定範本的合約另確認該範本仍啟用。若產生 PDF 或上傳期間資料變更或跨日，清除暫存檔並回 409。
- 更新合約時一起寫入 `templateId`、代理人三欄與 `signDate: localToday()`，補簽也一樣。重簽時沒有代理人就把三欄清成 `null`，並刪除舊的代理人簽名檔。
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
| 已生效合約補簽 | `signDate` 不變（任務 5 改為當天） |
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

### 任務 3A：補正任務 1–3（先於任務 4）

**檔案**
- 修改：`backend/src/services/pdf.ts`、`backend/src/routes/contracts.ts`、`backend/src/routes/contract-templates.ts`、`backend/tests/helpers.ts`、`frontend/apps/admin-web/app/constants/audit-labels.ts`
- 測試：`backend/tests/contract-signing.test.ts`、`backend/tests/contract-terms.test.ts`、`backend/tests/contract-templates.test.ts`

**產出的介面**

```ts
// services/pdf.ts
export type SummaryRow = { label: string; value: string }
export function contractSummary(data: ContractData): SummaryRow[]
export type ContractTerms = { templateId: string; name: string; version: number; summary: SummaryRow[]; text: string; digest: string }
```

| 路由 | 回應 |
|---|---|
| `GET /api/contracts/:id/terms` | `{ success, data: { terms: { name, version, summary, text, digest } \| null, guardianRequired } }` |
| `GET /api/contract-templates` | `{ success, data: { templates, fields } }` |
| `POST /api/contract-templates` | `{ success, data: 新範本 }` |
| `POST /api/contract-templates/preview`（`text`） | `{ success, data: { text } }`；`pdf` 仍直接回檔案 |

**實作要點**
- **簽名前要看得到 PDF 印的所有資料。** PDF 開頭的會員與合約資料改由 `contractSummary` 產生，`/terms` 回傳同一份。依序為：合約編號、會員姓名、會員編號、聯絡電話、電子郵件、方案名稱、方案類型、合約期間、簽約分店、分店地址、合約金額；空值印「—」。
- **`digest` 只涵蓋印出的內容**：`summary`、`text`、範本 ID、簽約日。拿掉合約與會員的資料列版本，否則會員登出或櫃檯收款也會讓簽名作廢。寫入時的資料列版本比對照舊保留。
- 簽名區上方加一行「本頁為合約 <合約編號> 的簽署頁」並設 `break-after: avoid`，不論是否已簽都印。條款剛好排滿一頁時，簽名會獨立成頁，這行讓它仍指得出是哪份合約。**PDF 不可印「已閱讀」「已審閱」「同意」等字樣**：健身中心與健身教練服務的不得記載事項第一點都禁止（見設計第 11 節）。
- 回應格式與其他路由一致。前端的 `apiFetch` 只讀 `data`，照原計畫的寫法會拿不到內容。
- PDF 產生失敗的兩處（`generateContractPdf`、簽名路由的 503）以 `errorForLog` 記錄原因，目前沒有留下任何線索。
- `audit-labels.ts` 補上 `contract_templates` 與本批新增欄位的名稱。`plan_type` 改稱「方案類型」，並對應兩種類型的中文。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 讀條款後，只改會員的 `tokenVersion` 與備註，再簽 | 200 |
| 範本沒有寫金額，讀條款後金額改為 800，再簽 | 409；重讀的 `summary` 有「合約金額 NT$ 800」 |
| 目前是第 1 版，送出 `baseVersion: 2` | 409（原本的併發測試擋不住這種情況） |
| 簽署版 PDF 的 HTML | `summary` 每一列都有，含「本頁為合約 <合約編號> 的簽署頁」，且沒有「已閱讀」「已審閱」「同意」 |
| PDF 失敗的日誌 | 記錄的不是原始 `Error` 物件（`JSON.stringify` 會略過 `Error` 的訊息，只比對字串抓不到外洩） |

- [x] **步驟 2：確認失敗，再實作**
- [x] **步驟 3：驗證** — 後端完整測試、lint、兩組 typecheck；前端 `bunx vitest run apps/admin-web/app/constants/audit-labels.test.ts`（目前會失敗）
- [x] **步驟 4：提交** — `fix(contracts): show and sign everything the contract prints`

---

### 任務 4：後台「合約範本」頁

**檔案**
- 新增：`frontend/apps/admin-web/app/pages/admin/contract-templates.vue` 與同名 `.test.ts`、`frontend/apps/admin-web/app/composables/useContractTemplates.ts`
- 修改：`frontend/apps/admin-web/app/layouts/default.vue`、`frontend/apps/admin-web/app/utils/staff-navigation.ts`、`frontend/eslint.config.mjs`（加上 `onBeforeRouteLeave`、`HTMLTextAreaElement`）
- 測試：`frontend/apps/admin-web/app/utils/staff-navigation.test.ts`、`frontend/apps/admin-web/app/layouts/default.test.ts`

**實作要點**
- 選單放在「系統管理 › 合約範本」。`/admin/contract-templates` 用 `roles: ['manager']` 開放給店長，但店長只能看，沒有編輯區與發布按鈕。
- 編輯區要有「範本名稱」欄位，發布 API 必填。
- 上方切換「教練課（計次）」與「會籍（期間制）」。左邊編輯，右邊預覽，下方為歷史版本；900 px 以下改為上下排列。
- 可用欄位以按鈕列出，點一下插入到游標位置。欄位清單讀 API 的 `fields`，前端不另存一份。
- 「更新預覽」取文字版顯示；「下載預覽 PDF」用 POST 取得檔案，再以 blob 連結下載。`utils/export-list.ts` 只支援 GET 與 CSV，可參考寫法但不能直接呼叫。
- 歷史版本可「載入到編輯區」，再發布成新版本。
- 發布前確認：「新合約會使用這個版本。已建立的草稿仍用原本的條款。」
- 409 時保留輸入內容並顯示提示，不可清空使用者打好的條款。離開頁面前若有未發布內容，要先確認。
- 沒有啟用中的範本時，頁面上方提示「尚未設定，目前無法簽約」。

- [x] **步驟 1：寫會失敗的測試**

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

- [x] **步驟 2：確認失敗，再實作**
- [x] **步驟 3：驗證** — `cd frontend && bun run test --run && bun run lint && bun run typecheck`
- [x] **步驟 4：提交** — `feat(admin): manage contract templates`

---

### 任務 4A：合約審閱期（後端）

業主於 2026-12-30 同意加入，並核定天數算法與適用範圍（含續約、單堂體驗課）。規則見設計第 5.2.1 節。**完成後先交稽核，再做任務 5。**

**檔案**
- 新增：`backend/src/services/contract-review.ts`、`backend/tests/contract-review.test.ts`
- 修改：`backend/src/db/schema.ts`、`drizzle/schema/init.sql`、`backend/src/services/contract-resume.ts`、`backend/src/services/pdf.ts`、`backend/src/routes/contracts.ts`、`backend/src/routes/coupons.ts`、`backend/src/services/revert/contracts.ts`、`backend/tests/helpers.ts`、`frontend/apps/admin-web/app/constants/audit-labels.ts`
- 測試：`backend/tests/contract-terms.test.ts`、`backend/tests/contract-signing.test.ts`

**產出的介面**

```ts
// contract-review.ts
export const REVIEW_DAYS = 3;
/** 交付日不算，滿 REVIEW_DAYS 個整天後的次日。 */
export function signableOn(deliveredOn: string): string; // addDays(deliveredOn, REVIEW_DAYS + 1)

// contracts 新欄位
reviewDeliveredOn: date('review_delivered_on')

// POST /api/contracts/:id/review-delivery，沒有 body
// 200 { success: true, data: <CONTRACT_RETURNING，含 reviewDeliveredOn> }

// GET /api/contracts/:id 的 data 加上
review: { deliveredOn: string | null; signableOn: string; signableIfDeliveredToday?: string } | null
```

`review.signableOn` 以 `deliveredOn ?? 今天` 計算，未交付時就是「今天交付的話，最早哪天可簽」。草稿，以及尚未簽名的有效或暫停中合約才有值，其餘為 `null`。交付日早於今天時，另回傳 `signableIfDeliveredToday`，讓櫃檯在重新交付前確認新的最早可簽日與起始日是否順延。

**實作要點**
- 交付路由放在 `contracts.ts`，權限與分店範圍和簽名路由相同。日期用 `localToday()`，不接受前端傳入。
- 先以 `loadContractDocument` 確認合約看得到且有範本（沒有回 400，文字同簽名路由），再於交易內用 `lockContract` 鎖定後檢查狀態並寫入。`CONTRACT_LOCK_SELECT` 補上 `startDate`、`originalEndDate`。
- 已有 `contractPdf`，或狀態不是草稿、有效、暫停中：400「此合約已簽名或狀態不允許交付」。
- 寫入 `reviewDeliveredOn`，並把 `templateId` 固定為這次讀到的範本。
- 只有草稿、且 `startDate < signableOn(今天)` 時順延：`startDate`、`endDate`、`originalEndDate` 都加上相差天數。不要重算效期，否則會蓋掉自訂的到期日。
- 簽名路由在檢查完範本後、讀取簽名內容前加兩個檢查：沒有交付日回 400「請先交付合約給會員審閱」；今天早於 `signableOn` 回 400「審閱期未滿，最早 <日期> 可簽名」。
- `ContractData` 加 `reviewDeliveredOn`，`contractSummary` 最後加一列「契約審閱」：有日期時為「本契約於中華民國 116 年 1 月 5 日交由消費者審閱」（西元年減 1911，月日不補零），沒有時為「尚未交付」。摘要已在雜湊值內，所以重新交付後，開著的簽名視窗會收到 409。`previewContract` 用固定的示範日期。
- `generateContractPdf` 產生未簽名草稿時，簽約日印「—」，不可印下載當天。`/terms` 與簽名維持用今天。
- 套用優惠券（`coupons.ts`）與還原優惠券（`revert/contracts.ts` 的 `POST /api/coupons/:id/use`）更新 `totalAmount` 時，同時把 `reviewDeliveredOn` 設為 `null`。兩處都要改。
- 還原表加上 `'POST /api/contracts/:id/review-delivery': { deny: '交付日期是簽約依據，不可還原；需要更正時請重新交付' }`。
- 操作紀錄欄位名稱：`review_delivered_on` 為「交付審閱日」。
- `helpers.ts` 的 `signatureBody` 讀條款前，若合約沒有交付日，直接在資料庫填入今天往前 `REVIEW_DAYS + 1` 天，不改起訖日。現有簽名測試因此不必逐一修改。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| `signableOn('2027-01-05')` | `'2027-01-09'`；跨月與跨年各一例 |
| 沒有交付就簽名 | 400，`files` 沒有新增 |
| 交付日為今天、往前 3 天、往前 4 天 | 前兩個 400 並寫明日期，最後一個 200 |
| 今天起、70 天的草稿 | 交付後起始日為今天加 4 天，仍是 70 天，`originalEndDate` 同步順延 |
| 起始日在 30 天後的草稿 | 三個日期都不變 |
| 同一天重複交付 | 日期不再順延 |
| 隔天重新交付 | 交付日更新，重新計算 |
| 有效但未簽名的合約（轉讓取得） | 可以交付，起訖日不變；未滿審閱期不能簽 |
| 已簽名、已取消、已過期的合約 | 400，資料不變 |
| 他店合約、沒有範本 | 404、400 |
| `template_id` 為空的草稿交付後，再發布新版 | `/terms` 仍是交付時的版本 |
| 交付後套用優惠券，再試一次簽名 | 交付日為 `null`，簽名 400 |
| 套用優惠券後交付，再還原優惠券 | 金額還原，交付日為 `null` |
| 讀取條款後重新交付，再送出舊雜湊值 | 不會簽成 |
| 摘要與 PDF 的 HTML | 含民國日期那一句；未交付時為「尚未交付」；沒有「已閱讀」「已審閱」「同意」 |
| 未簽名草稿的 PDF，條款含 `{{簽約日}}` | 印「—」 |
| 從操作紀錄還原交付 | 400，日期不變 |
| 合約明細的 `review` | 草稿、未簽名的有效合約有值，已取消的為 `null` |

「交付時順延」與「重新交付」會用到不同日期，直接改資料庫的 `review_delivered_on` 與 `start_date`，不要等待或改系統時鐘。

- [x] **步驟 2：確認失敗，再實作**
- [x] **步驟 3：驗證** — `cd backend && bun run lint && bun run typecheck && bun run typecheck:tests && bun run test --run`，並確認 `bun run db:bootstrap-sql` 的輸出與 `init.sql` 相同；前端跑操作紀錄標籤的測試
- [x] **步驟 4：提交** — `feat(contracts): require a review period before signing`
- [x] **步驟 5：推送並交稽核**

---

### 任務 5：交付、簽名視窗與新增合約流程

**先補正後端（獨立一個 commit）**

4A 稽核發現：轉讓後補簽的合約，簽約日仍是轉讓當天，會早於交付日。業主於 2026-12-30 同意簽約日一律為實際簽名當天。

- `backend/src/routes/contracts.ts` 簽名路由：`signDate` 不分狀態都寫入 `today`。
- `backend/src/services/pdf.ts` 的 `loadContractDocument`：只要合約還能簽（草稿，或沒有 `contractPdf` 的有效、暫停中合約），就用 `draftSignDate`；其他狀態才用合約的 `sign_date`。參數名稱改為 `signingDate`。這樣 `/terms` 顯示今天，下載未簽名的 PDF 印「—」。
- PDF 的「契約審閱」與上方合約金額之間加一點間距。
- `backend/tests/contract-signing.test.ts` 有兩處要跟著改：
  - `preserves the original signing date when completing an active contract`：改名，條款與 `signDate` 都改為今天。
  - `refuses stale consent after a %s change` 的 `sign date` 案例：資料庫的 `sign_date` 已不影響雜湊值，改測跨日。以 `loadContractDocument(id, tenantId, [branchId], addDays(today, -1))` 取得昨天的雜湊值，今天送出仍須回 409。`digest` 裡的簽約日不可拿掉。

| 測試 | 斷言 |
|---|---|
| 轉讓後交付滿三日，受讓人簽名 | `signDate` 為今天，不早於 `reviewDeliveredOn`；起訖日不變 |
| 轉讓後尚未簽名，條款含 `{{簽約日}}` | `/terms` 為今天，下載的 PDF 印「—」 |

提交：`fix(contracts): date every signature on the day it is signed`

**範本頁補強**（任務 4 稽核的建議，與本任務一起提交）

- 發布收到 409 時，錯誤訊息旁加「載入最新版本」：只更新目前版本與歷史紀錄，編輯區的名稱與條款不變。之後再發布會以最新版本為基礎。
- 補三個測試：載入最新版本後輸入內容仍在，且 `baseVersion` 為最新版本；範本載入失敗時顯示錯誤，按重試可恢復；PDF 下載失敗時顯示後端原因。

**檔案**
- 新增：`frontend/apps/admin-web/app/components/ContractSignDialog.vue` 與同名 `.test.ts`
- 修改：`backend/src/routes/contracts.ts`、`backend/src/services/pdf.ts`、`backend/tests/contract-signing.test.ts`、`frontend/apps/admin-web/app/pages/admin/contract-templates.vue` 與同名 `.test.ts`、`frontend/apps/admin-web/app/pages/contracts/[contractId].vue`、`frontend/apps/admin-web/app/pages/contracts/new.vue`、`frontend/apps/admin-web/app/composables/useContracts.ts`、`frontend/apps/admin-web/app/constants/index.ts`、`frontend/apps/admin-web/app/components/SignaturePad.vue`
- 測試：以上兩頁現有的 `.test.ts`、`frontend/apps/admin-web/app/composables/useContracts.test.ts`

**產出的介面**

```ts
// ContractSignDialog.vue
props: { contractId: string; memberId: string }
emits: { signed: []; close: [] }

// useContracts.ts
deliverContractForReview(id: string): Promise<Contract | null>
getContractTerms(id): Promise<{ terms: { name; version; summary: { label; value }[]; text; digest } | null; guardianRequired: boolean | null } | null>
signContract(id, body: SignContractBody): Promise<{ ok: true } | { ok: false; status: number; error: string }>
```

**實作要點**
- 由上到下：合約摘要（`terms.summary`）、條款全文、「已閱讀並同意以上條款」、會員簽名、法定代理人（未成年才出現：姓名、電話、簽名）、健身房代表簽名。內容區捲動，標題與按鈕固定。條款不另設內層捲動，避免平板上捲錯區塊。
- 缺任何一項時「儲存簽名」停用，並以文字說明還缺什麼。
- 沒有生日：不顯示簽名板，**在視窗內直接填生日**，以 `useMembers().updateMember` 儲存後重讀條款。編輯頁存檔後會回到會員頁，櫃檯就離開簽約了。沒有範本：提示管理員先設定，管理員另有連結。
- 400 與 409：重新讀取條款。`digest` 或 `guardianRequired` 有變，才清空勾選與所有簽名；沒變就保留。503 與連線失敗一律保留，讓櫃檯直接重試。錯誤原因都要顯示。
- **清空簽名必須重新掛載簽名板**（換 `key` 或用 `v-if`）。`SignaturePad` 不會跟著 `modelValue` 清除，只設成空字串時舊筆跡仍在，下一筆會把新舊一起送出。
- 輕點簽名板沒有筆跡時，不能視為已簽。後端在上傳前拒絕透明或全白的簽名圖。
- **簽名板底色固定為白色。** 筆跡是深色，目前深色模式的底色也是深色，畫了看不見。這是現有錯誤，改 `SignaturePad.vue` 即可。
- 點背景不關閉視窗，避免誤觸後要三個人重簽。送出中「取消」也停用。
- 條款用 `white-space: pre-wrap; overflow-wrap: anywhere`。
- 改寫 `signContract` 時保留現有的 `invalidateCache` 與 `invalidateContractReads`。
- 在元件內不要直接用 `useFetch`，那是 Nuxt 內建的函式，不是專案的 `apiFetch`。單元測試有替身，抓不到這個錯。
- 新增合約頁改為兩步，第二步只有「建立合約」一個按鈕，建立後前往合約明細。審閱期未滿前不能簽名，所以不再有「建立並前往簽約」。
- 明細頁的簽名卡片依 `review` 顯示三種狀態，日期一律用後端的值，前端不自己計算：
  - **尚未交付**：按鈕「交付合約供審閱」，沒有簽名按鈕。
  - **審閱中**（今天早於 `signableOn`）：「已於 ○ 交付，最早 ○ 可簽名」，簽名按鈕停用。
  - **可簽名**：簽名按鈕可用。
- 後兩種狀態都有「下載審閱用合約」與「重新交付」。已簽名的草稿不顯示交付相關按鈕。
- 交付前先確認。草稿的起始日早於 `signableOn` 時，寫明「起始日會改為 ○，到期日順延相同天數」；重新交付時寫明「審閱期會重新計算」。交付成功後重新載入合約，並提示下載合約交給會員。
- 已交付的草稿套用優惠券前，提示「金額改變後須重新交付」。
- 移除 `new.vue` 的簽名板、摘要條款與相關欄位，以及明細頁的 `keepMemberSignature`。`constants` 中不再使用的簽名文字一併刪除。
- 明細頁有代理人時顯示姓名與電話。

- [x] **步驟 1：寫會失敗的測試**

| 測試 | 斷言 |
|---|---|
| 開啟簽名視窗 | 顯示 API 回傳的摘要與條款全文，含換行 |
| 條款含 `<b>` | 顯示原字，沒有產生元素 |
| 未勾選同意 | 「儲存簽名」停用 |
| 成年會員 | 兩個簽名板，沒有代理人欄位，送出內容沒有 `guardian` |
| 未成年會員 | 三個簽名板；缺姓名或電話時不能送出；送出內容有 `guardian` |
| `guardianRequired` 為 `null`，在視窗內填生日 | 儲存前沒有簽名板；儲存後重讀條款並出現簽名板 |
| `terms` 為 `null` | 沒有簽名板，有設定提示 |
| 送出後收到 409，`digest` 改變 | 重新讀取條款，勾選與簽名清空，簽名板已重新掛載 |
| 送出後收到 400，條款沒變 | 顯示原因，簽名仍在 |
| 送出後改為需要代理人 | 清空，並出現代理人欄位與第三個簽名板 |
| 送出後收到 503 | 簽名仍在，可再次送出 |
| 送出中連按兩次 | 只送一次 |
| 新增合約「建立合約」連按兩次 | 只建立一次，導向明細 |
| 金額或備註不合格 | 不建立合約 |
| 尚未交付 | 有交付按鈕，沒有簽名按鈕 |
| 審閱中 | 顯示後端給的日期，簽名按鈕停用 |
| 可簽名 | 簽名按鈕可用，可重新交付 |
| 起始日需要順延 | 確認文字寫出新的起始日；不需順延時不出現 |
| 在確認視窗按取消 | 沒有呼叫交付 API |
| 交付失敗 | 顯示後端原因，狀態不變 |
| 已交付的草稿套用優惠券 | 先提示須重新交付 |
| 已簽名的草稿 | 沒有交付相關按鈕 |

簽名板的替身要模仿真實元件：筆跡留著，直到重新掛載才消失。用 `global.components` 註冊，不要用 `stubs`，否則每次重繪都會重新掛載，測不出筆跡殘留。

- [x] **步驟 2：確認失敗，再實作**
- [x] **步驟 3：驗證** — 同任務 4
- [x] **步驟 4：提交** — `feat(admin): deliver a contract for review before signing`

---

### 任務 6：端對端測試、文件與開 PR

**檔案**
- 新增：`frontend/e2e/26-contract-templates.spec.ts`、`backend/tests/e2e-contract-review-fixture.ts`
- 修改：`frontend/e2e/17-revenue-lifecycle.spec.ts`、`frontend/e2e/18-frontdesk-workflows.spec.ts`、`frontend/e2e/25-contract-sold-counts.spec.ts`、`docs/product-decisions.md`、`docs/launch-checklist.md`、`docs/superpowers/specs/2026-12-30-contracts-packages-design.md`

**實作要點**
- 17、18、25 三支現有測試會因新規則失敗：17、18 建立會員時要填生日；17 直接呼叫簽名 API，須先讀 `/terms`；18 改走新的建立流程；25 的新增合約少一次「下一步」。
- 測試不能真的等三天。`e2e-contract-review-fixture.ts` 匯出 `backdateReview(contractId)`，在資料庫把交付日設為今天往前 `REVIEW_DAYS + 1` 天，不改起訖日。17、18 直接呼叫它而不按交付按鈕，否則起始日會順延，後面的預約與入場會失敗；只有 26 實際走交付流程。
- 18 填完會員資料後，先等「主店」帶入再送出。測試比畫面快時，送出會被擋下。
- 產品決策新增第 125 條：條款由管理員以版本維護，合約固定使用建立時的版本；合約交付會員滿三日後才能簽名，交付日印在合約上，起始日必要時順延；簽名前須閱讀條款；未滿 18 歲須由法定代理人一起簽名。並在決策 3、5、25、122 註記，其中 122 要寫明：剩 0 堂的續約仍要過審閱期，所以不能當天接著排課。
- 上線清單新增三項：正式條款經律師看過後，兩種方案類型都要發布；確認未成年會員都有生日；合約審閱期的五個問題已由律師確認（設計第 11 節）。

- [x] **步驟 1：端對端測試** — 管理員發布範本 → 櫃檯建立 17 歲會員與合約 → 尚未交付時不能簽名 → 按交付，起始日順延並顯示最早可簽日 → `backdateReview` 後重新整理 → 條款顯示會員姓名、金額與交付日期 → 只簽本人時不能送出 → 補上代理人後完成三方簽名 → 下載簽署版 PDF → 管理員再發布新版 → 已簽合約下載的 PDF 位元組不變
- [x] **步驟 2：手機尺寸測試** — 375 × 667 開啟三方簽名視窗，每個簽名板都能捲到並簽名，「儲存簽名」實際按得到
- [x] **步驟 3：重讀與補生日測試** — 會員沒有生日時在視窗內補上；簽完後會員改名再送出，條款換成新姓名，畫布上沒有殘留筆跡
- [x] **步驟 4：完整驗證** — 前後端全套測試、lint、typecheck、三端端對端測試、`init.sql` 與 `schema.ts` 一致
- [x] **步驟 5：看畫面** — 範本頁、簽名視窗（成年、未成年、缺生日、缺範本）、新增合約頁，以及合約明細的三種交付狀態，各看 390、820、1440 寬度與深淺色；另看一份三方簽名 PDF
- [x] **步驟 6：提交、推送、開 PR**，先不要合併，把編號交給 Claude 做最終稽核

PR 說明請列出：實體平板的手寫簽名尚待實機確認。

本批改了資料表。合併後，本機的 `gym_nexus` 要執行 `bun run db:push`，它會一併安裝新表的稽核觸發器；再由管理員發布範本，否則不能簽約。
