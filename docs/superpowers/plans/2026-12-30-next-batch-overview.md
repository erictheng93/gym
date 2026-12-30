# 待辦總表與平行分工（2026-12-30）

> 三條線同時進行，各用自己的 worktree、分支、資料庫與埠號。主導 session（`舊系統資料庫欄位涵蓋範圍`）負責協調與最後稽核，不直接改三條線的程式。

## 一、現在做的三條線

| 線 | 計畫 | 分支 | 驗收 |
|---|---|---|---|
| 甲 財務 | [收支流水帳與分期應收](2026-12-30-ledger-receivables.md) | `feat/ledger-receivables` | F01、F02、F03、F06，F05 的應收部分 |
| 乙 執課 | [執課紀錄與收入認列](2026-12-30-lesson-records-revenue.md) | `feat/lesson-records` | L01、L03、L04、L05，S02 的 24 小時截止 |
| 丙 匯入 | [匯入底層、薪資起算與小修](2026-12-30-import-foundation.md) | `feat/import-foundation` | B03 匯入部分、B05、B06、C01–C07，T01 |

## 二、共同規則

1. 從 `origin/feat/legacy-contracts`（PR #303，`511f212c`）開分支。它併入 main 後，再合併 `origin/main`。PR 目標一律是 `main`，**開 PR 但不合併**。
2. 每條線在自己的 worktree 工作，**不可**在 `/Users/eric/Documents/Code/gym` 切換分支或改檔。

| 線 | worktree（在 `.claude/worktrees/` 下） | 測試資料庫 | E2E 資料庫 | API／後台／會員／教練埠號 |
|---|---|---|---|---|
| 甲 | `ledger` | `gym_ledger_test` | `gym_ledger_e2e` | 8156／3101／3102／3103 |
| 乙 | `lessons` | `gym_lessons_test` | `gym_lessons_e2e` | 8256／3201／3202／3203 |
| 丙 | `import` | `gym_import_test` | `gym_import_e2e` | 8356／3301／3302／3303 |

3. 一律用 bun。`DATABASE_URL` 只能指向自己的資料庫，不碰 `gym_nexus`、`gym_nexus_test`。
4. 上線前不寫遷移檔：改 `schema.ts` 後執行 `bun run db:bootstrap-sql`，重新產生 `drizzle/schema/init.sql`。合併衝突時**重新產生**，不手動合併這個檔。
5. 先寫會失敗的測試，再寫程式。並行與限制條件用真實資料庫測。
6. UI 依 `docs/UIUX-DESIGN-SYSTEM.md`，沿用現有元件，不改既有畫面風格。檢查 390、820、1440 寬與深淺色。
7. 提交時逐一指定檔案，不用 `git add .`。commit 與 PR **不加任何 Claude 署名**。
8. 儲存庫是公開的。不可提交：真實營收、場館代號、舊合約條款、任何個資、`db/` 內容、`docs/testing/2026-12-29-db-gap-acceptance.md`、`docs/qa-reports/2026-12-29-db-field-coverage.md`。
9. 沒寫進計畫的行為，或計畫與程式不符時，先問主導 session，不自行決定商業規則。

**避免互相衝突**

| 共用檔案 | 規則 |
|---|---|
| `schema.ts`、`audit-tables.ts`、`audit-labels.ts`、`tests/helpers.ts` | 只加自己的表和欄位，不重排、不格式化別人的段落 |
| `docs/product-decisions.md` | 甲用 127、128；乙用 129、130；丙用 131、132 |
| `frontend/e2e/` 編號 | 甲 `28-`；乙 `29-` 與 `coach-app/lesson-record.spec.ts`；丙 `30-` |
| `services/contract-payment.ts`、`routes/payments.ts`、`payment-webhooks.ts` | 只有甲可改 |
| `services/personal-training.ts`、`services/booking.ts`、`services/revert/bookings.ts` | 只有乙可改 |
| `routes/hr-payroll.ts`、`routes/leads.ts`、`LegacyContracts.vue` | 只有丙可改 |
| `services/system-settings.ts`、`pages/admin/settings/index.vue` | 乙只改點名截止預設，丙只加薪資起算欄 |
| 合約明細頁 `contracts/[contractId].vue` | 只有甲可改 |

**合併順序**：#303 → 先完成且通過稽核者先合。後面的線合併最新 main、重新產生 `init.sql`、重跑完整測試後再合。

## 三、下一輪（這三條線合併後）

| 項目 | 為什麼要等 |
|---|---|
| 匯入收支、應收、執課紀錄、舊預約與未來預約（F04、F05、F07、L02、L06、S04–S06、X03） | 需要甲、乙的資料表 |
| 完整試匯與切換演練（T02、T03、X01、X02） | 需要全部匯入程式 |

## 四、等業主或律師

| 項目 | 擋住什麼 |
|---|---|
| 教練課簽名點名的流程（D3）：由授課教練開啟，學員在教練的裝置上簽名 | S01–S03 的開發 |
| 醫師功能範圍（D7），以及同意書是否涵蓋 122 筆主訴 | 健康資料表與匯入（B04） |
| 律師：正式條款、應記載事項、審閱期五問 | 正式簽約 |
| 每堂有效天數 | 建立正式販售方案 |
| 一般套票能否長期上小班課 | 不擋；目前可以 |
| 5 位學員、6 位職員的主店；6 張使用中小班套票的夥伴；36 筆可疑生日 | 正式匯入 |
| 切換日期 | 正式切換 |
| 撤銷舊 Google 權杖；兩把加密金鑰存進密碼管理器 | 上線 |
| 實機測試：LINE 連結、推播、平板簽名；`docs/launch-checklist.md` 其餘項目 | 上線 |

## 五、已知但這輪不做

- 續約後，舊合約到期前仍會收到到期提醒。
- 教練介紹、課程預設拆帳、行事曆同步（D8）：業主決定上線後再做。
- 線上付款的發起（決策 28）。甲只修正付款完成後略過簽名的漏洞。
