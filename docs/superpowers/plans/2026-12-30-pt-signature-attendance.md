# 戊線實作計畫：教練課簽名點名

> **給實作者：** 先讀[總表](2026-12-30-next-batch-overview.md)的共同規則。使用 superpowers:executing-plans 或 superpowers:subagent-driven-development，依序完成並勾選。

**目標：** 授課教練開啟當堂簽名，學員在教練的裝置上簽名後完成點名並扣堂。QR 與手動點名保留。

**做法：** 簽名以加密筆跡存進資料庫，和點名在同一個交易完成。不走檔案服務，所以不會留下「有簽名沒點名」或孤兒檔案。筆跡格式與歷史合約相同（`[[{x, y}]]`），之後匯入舊簽名可直接沿用。

**依據：** D3（業主 2026-12-30 核定流程與 24 小時截止）；驗收 S01–S03；決策 14–17、54、91、120、124、126。

**分支：** `feat/pt-signature`，從 `feat/lesson-records` 開（需要它的認列與更正理由）。PR 目標 `main`，等執課紀錄的 PR 合併後才合併。

## 本批不做

匯入舊簽名（S05）、會員端查看簽名、團課簽名、離線簽名、把簽名印成 PDF。教練端簽完後不能再打開簽名。

## 最容易出錯的情況

| 情況 | 正確行為 | 任務 |
|---|---|---|
| 簽名與 QR 同時送出 | 只有一次出席、一次扣堂、一次認列；先完成的方式留下 | 1 |
| 簽完後斷線重送 | 回成功，不再扣堂、不覆蓋筆跡 | 1 |
| 已用 QR 簽到才送出簽名 | 回「已簽到」，不存筆跡，畫面說明簽名未保存 | 1、2 |
| 小班課由甲在乙的名額簽名 | 每次只開一位，畫面大字顯示姓名，送出只影響那一位 | 2 |
| 簽名後更正為未到 | 需要理由；筆跡保留作為紀錄 | 1 |
| 錯誤日誌 | 不含筆跡 | 1 |

---

### 任務 1：資料表與 API

**檔案**　修改 `schema.ts`、`init.sql`、`audit-tables.ts`、`audit-labels.ts`、`services/personal-training.ts`、`services/personal-data.ts`、`services/revert/bookings.ts`、`routes/coach-pt.ts`、`routes/pt-sessions.ts`；新增 `backend/tests/pt-signature.test.ts`。

**產出的介面**

```ts
// 與 pt_sessions 共用主鍵：一堂一位學員最多一份簽名
ptSessionSignatures = pgTable('pt_session_signatures', {
  id: uuid primary key references pt_sessions(id) on delete cascade,
  tenantId: uuid not null references tenants(id) on delete cascade,
  signature: text not null,          // encryptField('pt_session_signatures.signature:' + id)
  signedAt: timestamptz not null,
  createdAt: timestamptz not null default now(),
}) check signature LIKE 'v1.%'

// attendance_method 的型別加上 'SIGNATURE'（只用於 pt_sessions）
signPtAttendance(tx, sessionId, { coachId, strokes, now? })
  → { ok: true, session, alreadyAttended: boolean } | Failure
```

- 稽核：`{ ...standard, scope: [['id', 'pt_sessions']], redact: ['signature'] }`。
- `assertPersonalDataKey()` 加入這個欄位。

| API | 行為 |
|---|---|
| `POST /api/coach/pt/sessions/:id/signature` `{ strokes }` | 完成點名。回傳該堂資料與 `alreadyAttended` |
| `GET /api/pt-sessions/:id/signature` | 店長以上，限自己的分店。回 `{ strokes, signedAt }`，`Cache-Control: private, no-store`，並寫一筆 `read` 稽核（決策 126 的做法） |
| `GET /api/pt-sessions` | 每列加 `hasSignature` |

**筆跡檢查**　1–200 筆畫，總點數 2–5,000，座標為 0–4,096 的有限數字，只收 `x`、`y`。所有點都在同一位置視為空白，回 400。錯誤訊息與日誌不含筆跡。

**點名規則**
1. 用現有的 `lockedSession` 鎖住這堂，非授課教練回 404。
2. 已取消回 400。已出席回成功且 `alreadyAttended: true`，**不寫筆跡**。
3. 不在點名時窗內回 400 `ATTENDANCE_CLOSED`。
4. 呼叫現有 `recordAttendance(..., 'SIGNATURE')`，成功後才寫入筆跡，兩者同一交易。
5. 未到改為簽名出席時，理由記為「學員簽名」，和 QR 的處理一致。已更正過的不可再簽。
6. 手動或還原更正為未到時，筆跡保留。
7. 還原流程表加入 `POST /api/coach/pt/sessions/:id/signature: undoPtAttendance`。

**測試**

| 測試 | 斷言 |
|---|---|
| S01 | 餘 3 堂先入場仍為 3；簽名後為 2、已完成、方式 `SIGNATURE`、一筆扣堂紀錄、認列一次 |
| S02 時窗 | 課後 23 小時可簽，25 小時被拒 |
| S02 拒絕 | 空陣列、單點、超量、非數字、已取消、另一教練、會員 token、後台 token：狀態、堂數、認列、筆跡都不變 |
| 寫入筆跡失敗 | 整筆回復，仍為已預約；重送成功且只扣一堂 |
| S03 並行 | 簽名＋QR、簽名＋手動、兩次簽名，各跑 5 次：扣堂 1 次、認列 1 次、最多一份筆跡，沒有死鎖 |
| 簽名後重送手動「已到」 | 方式仍為 `SIGNATURE` |
| 堂數不足 | 回 `CHARGE_UNAVAILABLE`，沒有筆跡 |
| 小班課 | 甲簽名後，乙仍為已預約、堂數不變 |
| 更正與還原 | 堂數退回、認列清空、筆跡仍在 |
| 讀取 | 店長可讀且留一筆稽核；櫃檯、教練、他店店長、他租戶都被拒 |
| 外洩 | 資料庫與稽核紀錄找不到明碼座標；日誌找不到筆跡 |

Commit：`feat(pt): complete a lesson with the member's signature`

**推送後傳訊給主導 session 作期中稽核，不用等，繼續任務 2。**

### 任務 2：教練端簽名畫面

**檔案**　新增 `frontend/apps/coach-app/app/components/PtSignature.vue` 與測試；修改 `pages/schedule/index.vue`、`composables/useCoachPt.ts`。

- 每位已預約學員加「學員簽名」按鈕，與「已到」「未到」並列。離線時停用，與 QR 相同。
- 視窗顯示：學員姓名（最大）、日期時間、教練、分店、「簽名即確認出席本堂課，並扣 1 堂」。
- 用 SVG 與 pointer events 畫筆跡，支援手指、觸控筆與滑鼠，不加套件。簽名區一律白底，`touch-action: none`。筆跡座標依顯示尺寸換算，轉向後不變形。
- 視窗沒有右上角的叉，按 Esc 或點視窗外也不會關閉，只能按「返回」（鍵盤可操作）：筆畫常在視窗外才放開，瀏覽器會當成點了背景，筆跡就會遺失。
- 按鈕：清除、返回、確認簽到。沒有筆跡時不能確認；送出中不能關閉或重送。
- 失敗時保留筆跡可重送。`alreadyAttended` 且方式不是簽名時，提示「學員已用其他方式簽到，這次簽名未保存」。
- 換人或關閉視窗時清空筆跡，不寫入本機儲存。
- 列表標示「簽名」，與現有「手動」一致。
- 鍵盤使用者可用原有的「已到」。視窗焦點沿用 `AppModal`。

**測試**　空白不能確認；送出內容只有座標；失敗後筆跡仍在；換另一位學員時是空白；連按只送一次；離線停用。

Commit：`feat(coach): let members sign for a personal lesson`

### 任務 3：後台檢視、端對端與 PR

- 把 `LegacyContracts.vue` 畫筆跡的程式抽成 `SignatureInk.vue`，兩處共用，外觀不變。這個檔由丙線修改中，**等丙線的 PR 合併後再抽**；若丙線尚未合併，先問主導 session。
- 後台教練課列表的方式顯示「簽名」。現有判斷把 `QR` 以外都顯示為「手動」，必須一起改。有簽名且為店長以上時，提供「查看簽名」。
- 新增 `frontend/e2e/coach-app/pt-signature.spec.ts`：教練開啟 → 實際畫一筆 → 確認 → 重新載入仍為已完成、方式為簽名 → 店長在後台看得到筆跡。另測 375 × 667 時確認按鈕可點。
- 檢查 390、820、1440 寬與深淺色。
- `docs/product-decisions.md` 新增 **134**（簽名點名：誰開啟、誰簽、與 QR 及手動的關係、保存與查看權限）。
- 跑全部測試、lint、型別檢查、`db:bootstrap-sql` 比對，再開 PR。把本計畫放進任務 1 的 commit。

Commit：`feat(admin): show lesson signatures to managers`

## 上線前仍需

實體平板與手機的手寫測試（iOS、Android 各一）。
