# 乙線實作計畫：執課紀錄與收入認列

> **給實作者：** 先讀[總表](2026-12-30-next-batch-overview.md)的共同規則。使用 superpowers:executing-plans 或 superpowers:subagent-driven-development，依序完成並勾選。

**目標：** 教練課能寫執課紀錄；每堂計次課在實際出席時認列收入；點名截止放寬為課後 24 小時。

**做法：** 執課紀錄沿用團課已有的 `class_records`，加上教練課的關聯，不另開新表。認列金額直接存在出席紀錄（`pt_sessions`、`bookings`），由資料庫限制「只有出席才能有金額」，漏改任何一條點名路徑都會直接報錯，而不是默默算錯。

**技術：** Hono、Drizzle、PostgreSQL 17、Zod 4、Nuxt 4、Vitest、Playwright。不加套件。

**依據：** D2、D3 的截止時間（業主 2026-12-30 核定）；決策 14、17、48、49、54、71、91、123、124。

## 本計畫的限制

- 實收、應收、逐堂認列與教練獎金是四件事，互不推算。本批不改獎金與扣堂規則。
- `member_condition`、`coach_notes` 是健康資料，沿用 `encryptField('class_records.<欄位>:<id>')`，不進日誌。
- 鎖定順序維持：課堂 → 合約。新增的查詢不可在鎖住合約後再去鎖課堂。

## 本批不做

**教練課簽名點名（流程待業主核定，不要先做）**、舊執課紀錄匯入、醫師回覆、會員端查看執課紀錄、期間制合約認列、會計結帳與關帳。

## 最容易出錯的情況

| 情況 | 正確行為 | 任務 |
|---|---|---|
| 1,000 元 3 堂 | 333.33、333.33、333.34 | 2 |
| 未到但扣堂 | 扣 1 堂，認列空白 | 2 |
| 更正第一堂為未到後，再上最後一堂 | 尾差只出現一次，合計不超過總價 | 2 |
| 受讓的合約總價是 0 | 沿用原合約的單價，不是認列 0 元 | 2 |
| 期間制會員上團課 | 認列空白，不編造單價 | 2 |
| 小班課兩人出席 | 各依自己的合約認列，獎金仍只算一次 | 2 |
| 還原點名 | 認列跟著還原 | 2 |
| 改執課紀錄 | 不重複扣堂、不重複認列 | 3 |

---

### 任務 1：點名截止改為 24 小時

**檔案**　修改 `backend/src/services/system-settings.ts`（`attendanceCloseHours` 預設 2 → 24）、`frontend/apps/admin-web/app/pages/admin/settings/index.vue` 的預設值，以及寫死「2 小時」的文案與測試。

- 已自行設定的場館維持原值。上限 48 不變。
- 這項同時影響團課、教練課與自動標記未到。

**測試**　沒有設定時，課後 23 小時可點名、25 小時被拒；自動標記未到在 24 小時後才執行；設定為 2 的場館維持 2 小時。團課與教練課各測一次。

Commit：`feat(attendance): keep roll call open for 24 hours after class`

### 任務 2：逐堂認列

**檔案**　修改 `schema.ts`、`init.sql`、`services/personal-training.ts`、`services/booking.ts`、`services/revert/bookings.ts`、`cron/class-attendance.ts`（視需要）、`audit-labels.ts`；新增 `backend/src/services/lesson-value.ts`、`backend/tests/lesson-value.test.ts`。

**產出的介面**

```ts
// pt_sessions、bookings 各加兩欄
recognizedAmount numeric(12,2) 可空
attendanceCorrectionReason varchar(500) 可空
check pt_sessions: recognized_amount IS NULL OR (status = 'COMPLETED' AND recognized_amount >= 0)
check bookings:    recognized_amount IS NULL OR (booking_status = 'ATTENDED' AND recognized_amount >= 0)

/** 呼叫端已鎖住合約並完成扣堂。非計次合約回 null。 */
lessonValue(tx: DbTransaction, contractId: string): Promise<{ unitPrice: string; amount: string } | null>
```

**計算方法**（這段是規則，照做）
1. 沿 `transferred_from_contract_id` 找到最初的合約，取它的 `total_amount` 與 `sold_counts`。`sold_counts` 為空或 0 時回 `null`。
2. `unit = floor(總價的分 ÷ 售出堂數)`；`remainder = 總價的分 − unit × 售出堂數`。無條件捨去，避免尾差變成負數。
3. 扣堂後，**目前這份合約**的剩餘堂數為 0，而且這條轉讓鏈上還沒有任何一堂帶過尾差時，`amount = unit + remainder`；否則 `amount = unit`。
4. 單價以售出時的合約為準，改方案、退款都不回頭改已認列的金額。

**寫入規則**
- 出席且合約為計次制：寫入 `amount`。其餘狀態一律寫 `null`。
- `recordAttendance`、`markBookingAttendance`、取消整堂、還原點名，都要在**同一個 UPDATE** 改狀態與金額，否則會被資料庫限制擋下。
- 更正已點名的結果時，`reason` 必填（1–500 字）。第一次點名不需要。加在教練課點名、團課教練點名、後台團課點名三個 API。
- 會員掃 QR 把未到更正為出席時，理由記為「學員掃描 QR」；從操作紀錄還原時記為「由操作紀錄還原」。
- 教練端與後台的更正操作加上理由欄。教練端團課點名支援離線同步，理由要一起存進佇列。

**測試**

| 測試 | 斷言 |
|---|---|
| L03：1,000 元 3 堂，中途方案改價 | 333.33、333.33、333.34 |
| 三堂上完，第一堂更正為未到（不扣堂），再上一堂 | 出席三堂合計 1,000.00，只有一堂帶尾差 |
| L04：認列 300 後更正為未到，扣堂開／關 | 兩者認列皆為空；剩餘堂數分別不變／加 1；理由已保存；獎金維持既有規則 |
| 同一更正重送 | 不再變動堂數或金額 |
| L05：團課兩人單價 300、500，第三人只預約，第四人期間制 | 300、500、空、空；合計 800 |
| 小班課兩人各用不同合約 | 各自單價；獎金 1 次 |
| 總價 3,000、10 堂，上 4 堂後轉讓，受讓人上 1 堂 | 300 |
| 0 元合約 | `0.00`，不是空值 |
| 合約剩最後兩堂，同時在兩個課堂點名 | 合計等於總價，沒有死鎖 |
| 還原出席、還原未到、取消整堂 | 金額與狀態一致 |
| 更正沒有理由 | 400，不變動 |

**完成任務 2 後推送，傳訊給主導 session 作期中稽核，不用等，繼續任務 3。**

Commit：`feat(lessons): recognise revenue when a member attends`

### 任務 3：教練課執課紀錄

**檔案**　修改 `schema.ts`、`init.sql`、`audit-tables.ts`、`routes/coach-pt.ts`、`routes/coach-classes.ts`、`routes/coach-students.ts`；測試 `backend/tests/pt-lesson-record.test.ts`、`audit-triggers.test.ts`。

- `class_records.booking_id` 改為可空，新增 `pt_session_id`（唯一，`ON DELETE CASCADE`）。`check num_nonnulls(booking_id, pt_session_id) = 1`。
- 稽核範圍加上 `['pt_session_id', 'pt_sessions']`，否則店長看不到教練課紀錄的異動。
- 把團課寫入健康文字的加密邏輯抽成共用函式，兩邊都用，行為不變。

| API | 行為 |
|---|---|
| `GET /api/coach/pt/sessions/:id/record` | 本堂紀錄，沒有時 `data: null` |
| `PUT /api/coach/pt/sessions/:id/record` | 欄位沿用團課的 `class_record`：`warmup, main, cooldown, member_condition, coach_notes, next_plan`。新增或更新 |

- 只有該堂的授課教練能讀寫，其他人回 404。課程開始後才能寫；已取消、未到不能寫。
- 寫入先鎖該堂課，再 upsert。不改點名、堂數與認列。
- 學員明細的歷史加入教練課與其紀錄。

**測試**　新增、修改、清空欄位；兩個請求同時新增只留一筆；另一教練 404；未開始、已取消、未到回 400；存檔前後堂數、認列、點名時間不變；資料庫是密文；操作紀錄看得到「誰改了」但看不到健康文字；團課原有行為不變。

Commit：`feat(coach): record what was done in a personal lesson`

### 任務 4：認列報表

**檔案**　修改 `backend/src/routes/reports.ts`、`services/export.ts`；新增 `backend/tests/lesson-revenue-report.test.ts`、`frontend/apps/admin-web/app/pages/reports/lesson-revenue.vue` 與測試；修改報表頁入口。

- `GET /api/reports/lesson-revenue` 與 `/export`：`branchId, startDate, endDate, coachId`。沿用報表既有的分店範圍與權限。
- 回傳合計、依教練、依分店與逐堂明細：日期、會員、教練、分店、課別、合約編號、單價、認列金額。
- 日期用**上課日**。教練課取 `pt_sessions`，團課取場次日期與授課教練。
- 頁面註明「依實際出席認列，與收款金額不同」。不和收款數字相加。

**測試**　L05 的合計為 800；更正後從報表消失；他店看不到；跨店授課記在上課分店；匯出與畫面一致。

Commit：`feat(reports): show recognised lesson revenue`

### 任務 5：教練端畫面、端對端與 PR

- 課表的教練課加「執課紀錄」。小班課每位學員各一份。更正點名時要求理由。
- 未儲存就關閉要先提醒；儲存失敗保留輸入內容。
- 新增 `frontend/e2e/coach-app/lesson-record.spec.ts`（點名 → 寫紀錄 → 重新登入仍在）與 `frontend/e2e/29-lesson-revenue.spec.ts`。
- 檢查 390、820、1440 寬與深淺色。
- `docs/product-decisions.md` 新增 **129**（逐堂認列、尾差、轉讓、更正理由）與 **130**（點名截止 24 小時，修訂決策 49 的預設）。
- 跑全部測試、lint、型別檢查、`db:bootstrap-sql` 比對，再開 PR。把本計畫放進任務 1 的 commit。

Commit：`feat(coach): add lesson records to the schedule`
