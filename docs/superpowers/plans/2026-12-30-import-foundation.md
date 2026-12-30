# 丙線實作計畫：匯入底層、薪資起算與小修

> **給實作者：** 先讀[總表](2026-12-30-next-batch-overview.md)的共同規則。使用 superpowers:executing-plans 或 superpowers:subagent-driven-development，依序完成並勾選。

**目標：** 寫好舊資料匯入程式的底層，以及分店、人員、學員、套票、會籍、歷史合約六類資料；新系統不能產生切換前的薪資單。

**做法：** 一支 `import-legacy.ts` 從另一個唯讀資料庫讀取，在單一交易中完成全部寫入。預設試跑後回滾，並產生核對表。還有來源表沒寫好匯入時，`--commit` 一律拒絕，避免只匯一半。

**技術：** `postgres`（現有驅動）、Drizzle、Zod 4、Vitest。不加套件，CSV 用小型自寫函式並測試。

**依據：**
- [多分店設計](../specs/2026-12-29-multi-branch-staff-design.md)第 3.3、4、8 節
- [合約套票設計](../specs/2026-12-30-contracts-packages-design.md)第 3.3、8 節
- [小班課設計](../specs/2026-12-30-small-group-lessons-design.md)的舊套票段落
- D4、D5、D6、D9；決策 80、83、86、116–119、123、124

## 本計畫的限制

- **測試只用虛構資料。** 來源的欄位結構可看本機 `db/` 內檔名含 `schema` 的 SQL；**不要開啟含資料的備份**。以真實備份試跑由主導 session 在稽核時執行。
- 來源連線用 `LEGACY_DATABASE_URL`，連上後設為唯讀交易。與 `DATABASE_URL` 指向同一資料庫的同一 schema 時拒絕執行。
- 終端機、日誌與錯誤訊息只印筆數、來源表名與來源鍵，不印姓名、電話、證號或合約內容。
- 核對表寫到 `db/import-review/`（已在 `.gitignore`），目錄權限 `0700`、檔案 `0600`。

## 本批不做

收款、流水帳、執課紀錄、團課、預約的匯入（下一輪）；主訴、醫師指派與回覆（等 D7，**不建表、不匯入，也不寫進 `legacy_records`**，只在報告列出筆數）；密碼與 Google 憑證；網頁介面。

## 最容易出錯的情況

| 情況 | 正確行為 | 任務 |
|---|---|---|
| 匯到一半失敗 | 全部回滾，各表筆數不變 | 1 |
| 同一批再跑一次 | 拒絕，新增 0 筆 | 1 |
| 不同來源表有相同 ID | 各自追溯，不互相覆蓋 | 1 |
| 核對表的「建議值」沒人確認 | 不採用，視為未填 | 2 |
| 舊 `ADMIN` 帳號 | 不給建議角色，未指定就不能匯入 | 2 |
| 停用職員 | 不會變成可登入 | 2 |
| 一組共用電話沒指定保留者 | 整組留空 | 3 |
| 會籍日期 `23:59:59.999` | 不會跨到隔天 | 4 |
| 小班類別判斷不出人數 | 列入待核，不預設一對一 | 4 |
| 歷史合約正文含相容字元 | 判讀期限時才正規化，保存原字 | 5 |
| 切換月的前一個月產生薪資單 | 拒絕 | 6 |

---

### 任務 1：匯入框架

**檔案**　修改 `schema.ts`（放在檔尾）、`init.sql`、`audit-tables.ts`（`UNAUDITED_TABLES`）、`tests/helpers.ts`、`backend/package.json`（`import:legacy`）；新增 `backend/src/db/import-legacy.ts`、`backend/src/db/legacy/`（`source.ts`、`review.ts`、`types.ts`）、`backend/tests/legacy-source-fixture.ts`、`backend/tests/import-legacy.test.ts`。

**產出的介面**

```ts
legacyRecords = pgTable('legacy_records', { id, tenantId, sourceSystem varchar(50), sourceTable varchar(50), sourceKey varchar(200),
  targetTable varchar(63) 可空, targetId uuid 可空, disposition varchar(20), data jsonb, batchId uuid, importedAt })
disposition: 'IMPORTED' | 'ARCHIVED' | 'REVIEW' | 'EXCLUDED'
unique (tenant_id, source_system, source_table, source_key)；index (target_table, target_id)

type Importer = { tables: string[]; run(ctx: ImportContext): Promise<void> };
type ImportContext = { tx: DbTransaction; source: LegacySource; tenantId: string; batchId: string; cutover: string; // YYYY-MM-01
  review: ReviewSheets; record(row: LegacyRow): Promise<void>; target(table: string, key: string): string | undefined };
```

指令：`bun run import:legacy -- --tenant <uuid> --source-system <名稱> --cutover <YYYY-MM-01> [--commit]`

**實作要點**
- 流程：檢查參數 → 讀核對表 → 開交易並取得租戶的 advisory lock → 依序執行各 importer → 對帳 → 試跑則回滾、正式則提交。試跑與正式走同一段程式。
- 每個來源列剛好產生一筆 `legacy_records`；兩張關聯表用 `A|B` 當來源鍵。每張來源表的四種處置合計必須等於來源筆數。
- `data` 只放白名單欄位。**禁止**：密碼雜湊、Google 憑證、身分證號、主訴、醫師回覆、合約正文與筆跡。寫一項測試把這些欄位塞入標記字串，確認整張表找不到。
- 稽核：依決策 86 不寫逐筆紀錄。在同一交易內停用目標表的稽核觸發器，結束前重新啟用，另寫一筆批次事件（批次、筆數、來源）。只停用稽核觸發器，其他觸發器照常。回滾後觸發器必須仍啟用。
- 拒絕 `--commit`：同來源已匯入；核對表未填；對帳不符；**來源還有資料的表沒有 importer**；切換日不是 1 日。拒絕時列出全部原因，不只第一個。
- 不建立通知、不寄信、不發簡訊。
- 來源時間以 UTC 讀取（D6）；生日、會籍起訖取日期部分。

**測試**　試跑不留任何列但產生報告；中途丟錯後筆數與觸發器不變；重跑被拒；不同表相同 ID；兩個程序同時正式匯入只有一個成功；未支援的來源表擋下正式匯入；敏感標記不在 `legacy_records`、輸出與錯誤訊息；其他租戶不變。

Commit：`feat(import): add the legacy import framework`

### 任務 2：分店與人員

**檔案**　新增 `backend/src/db/legacy/people.ts`；測試 `backend/tests/import-legacy-people.test.ts`。

- 依多分店設計 8.2、8.3 的 `branches.csv`、`staff.csv`、`existing.csv` 與對照表。
- 核對表每個待決欄位分成 `suggested_*` 與 `confirmed_*`，程式**只讀** `confirmed_*`。重新試跑時保留已填內容。
- 建議主店、可授課分店、到職與離職日需要讀取舊預約與執課紀錄，唯讀，不匯入。
- 帳號密碼設為無法登入的隨機雜湊。停用者維持停用；醫師帳號一律停用。
- 指定為現有人員時，只補分店歸屬與來源紀錄，不覆寫。

**測試**　B05、B06：管理員未指定角色被拒；舊密碼不能登入；停用者與醫師不能登入；多店、無店；重複 Email；重跑試跑不覆蓋已填的核對表。

Commit：`feat(import): bring over branches and staff`

### 任務 3：學員

**檔案**　新增 `backend/src/db/legacy/members.ts`；測試 `backend/tests/import-legacy-members.test.ts`。

- 依多分店設計 8.2、8.3 的 `member-branches.csv`、`phones.csv` 與對照表。會員編號用 `nextMemberCode` 的規則一次配完，不逐筆掃描。
- 證號用 `encryptField` 加密；格式不符者列待核，不匯入也不印出。
- 電話沿用 `normalizeMemberPhone`。共用、格式不符、疑似佔位者留空；原號碼只在 `legacy_records` 與核對表。
- 教練關係全部保留；教練已停用者同時填解除日期。
- 生日晚於 2021-01-01 者列入 `birthdays.csv` 提醒，不阻擋。

**測試**　B03、B06：共用電話只留一人；同店與跨店；地址、緊急聯絡讀回；證號為密文且可解開；停用教練的關係不擋新指派；無店學員未填主店時拒絕。

**完成任務 3 後推送，傳訊給主導 session 作期中稽核，不用等，繼續任務 4。**

Commit：`feat(import): bring over members`

### 任務 4：套票與會籍

**檔案**　新增 `backend/src/db/legacy/packages.ts`；測試 `backend/tests/import-legacy-packages.test.ts`。

- 依合約設計 8.1、8.2、8.4。每種舊類別建一個停用的「舊制」方案；人數由類別名稱判斷，判斷不出者列 `package-types.csv`。
- 到期日：`max(原期限, 切換日加 3 個月)`，只用於有效套票。會籍沿用原到期日。
- 剩餘大於售出、已結束卻有剩餘、學員彙總不一致者列入報告；已結束仍有剩餘者**不匯成有效**，剩餘堂數保存在 `legacy_records`。
- 金額照原值。本批不建收款，`paid_amount` 為 0；零元合約為已付清。實收由下一輪匯入後重算。
- 沒有對應會員且在切換日仍有效的會籍列入 `memberships.csv`；已到期者只歸檔。
- 會員狀態最後一次算完：有有效合約 → 有效；買過 → 已過期；從未購買 → 未啟用。
- 產出 `expiring-together.csv`：因寬限期在同一天到期的名單。

**測試**　C03–C07：售出 10、剩 3，改方案堂數後不變；原期限早於、等於、晚於寬限日；四種狀態；會籍 1、3、12 個月；月底切換加 3 個月；各類小班人數；堂數合計與來源相同。

Commit：`feat(import): bring over packages and memberships`

### 任務 5：歷史合約

**檔案**　新增 `backend/src/db/legacy/contracts.ts`；測試 `backend/tests/import-legacy-contracts.test.ts`。

- 寫入 `legacy_contract_documents`，正文、筆跡沿用 PR #303 的加密欄位名稱與格式。原建立、更新、簽署時間照存。
- 期限判讀：正規化副本後解析，保存原文。判讀不出者列入 `contract-terms.csv`。結果供任務 4 的原期限使用，所以判讀先於套票寫入。
- 候選連結：同會員、同堂數、簽約與購買相差 2 天內，**兩邊都只有一個候選**才算。寫入 `contract-links.csv`，店長確認後才連結。未連結不阻擋匯入。
- 匯入後逐份解密並比對來源的雜湊，不符就回滾。

**測試**　C01、C02：原文逐字相同，含相容字元與負座標；兩個候選時不建議；未確認不連結；跨會員連結被拒；加密金鑰錯誤時回滾。

Commit：`feat(import): bring over signed legacy contracts`

### 任務 6：薪資起算月與小修

**檔案**　修改 `services/system-settings.ts`、`routes/hr-payroll.ts`、`pages/admin/settings/index.vue`、`routes/leads.ts`、`pages/members/index.test.ts`、`components/LegacyContracts.vue` 與其測試。分三個 commit。

1. **薪資起算月（T01）**：`payrollSettings.payrollStartPeriod`，`YYYY-MM` 或 `null`，預設 `null`，最晚為下個月。`POST /api/payroll/generate` 遇到更早的月份回 400「薪資自 YYYY-MM 起由本系統計算」。已存在的薪資單不受影響。測試：切換月可產生；前一個月被拒；切換月不含切換日前的課時獎金與佣金；舊收款日後退款不扣回佣金。
   Commit：`feat(payroll): refuse months before the system took over`
2. **潛在客戶活動**：`leads.ts` 新增活動時，在同一交易先以 `FOR KEY SHARE` 鎖住名單；名單剛被刪除時回 404，不是 500。以真實資料庫重現競態。
   Commit：`fix(leads): return 404 when a lead is deleted while adding an activity`
3. **補測與對比**：`LegacyContracts.vue` 的錯誤文字改用 `--color-error-ink`，並補測「甲文件的錯誤晚到時，不顯示在乙文件」；會員頁補測「在第 1 頁切換缺電話會清空勾選」。
   Commit：`test(admin): cover late errors and selection reset`

### 任務 7：文件與 PR

- 新增 `docs/legacy-import-runbook.md`：還原備份、試跑、填核對表、正式匯入、失敗處理、完成後刪除核對表與來源資料庫。不寫真實筆數或場館名稱。
- `docs/product-decisions.md` 新增 **131**（匯入規則：一次交易、只採確認值、四種處置）與 **132**（薪資起算月）。
- `docs/launch-checklist.md` 加入薪資起算月與佣金起算日。
- 跑全部測試、lint、型別檢查、`db:bootstrap-sql` 比對，再開 PR。把本計畫與總表放進任務 1 的 commit。
