# Gym 效能與相依套件評估

2026-12-14，main 84e2c02。檢查範圍含後端、三個 Nuxt 應用、shared、ui、Drizzle、測試、建置與 CI。採 Git 追蹤檔掃描與關鍵路徑追讀。hr-service 本機僅見 dist 和 node_modules，無可評估的追蹤原始碼。原工作區已刪除 CLAUDE_TW.md。

## 索引與重現

codebase-memory-mcp 0.10.8 的 list_projects 回傳 12 個專案，沒有 Gym。根目錄 full、fast 均報 Pipeline failed，最後 index_status 仍找不到 D-Code-Gym。工作程序紀錄出現快取目錄 DACL 驗證失敗，另開快取則被現有帳號的背景服務拒絕。這是排查線索，尚無法證實唯一根因。未調整 ACL 或中止其他專案服務。

安排所有 CBM 工作階段一起重啟時，統一設定 CBM_CACHE_DIR 到使用者私有目錄，保留原快取。重新 index_repository 後，以 index_status、check_index_coverage 分別核對根目錄、backend/src、frontend/apps、frontend/packages、drizzle，抽查 computeKpis 與 generateCsv 的定義和呼叫者。切換到空快取也會需要重建其他索引。

使用 Bun 1.4.3 分別執行 bun audit --json、bun outdated，前端追加 bun outdated --filter '*'。兩邊 node_modules 仍有 TypeScript 5.9.3，後端 Hono 4.13.21 與鎖定的 5.0.0 不一致。以鎖定檔為準。驗收應在乾淨環境使用 bun install --frozen-lockfile。主 CI 與 Dockerfile 使用 Bun 1.4.3，dependency-audit.yml 使用 1.4.4，建議同步並將 Actions 固定到已審核的 commit。

## 優先處理的安全公告

1. 後端 1 則 high。exceljs 4.4.0 引入 unzipper，backend/package.json 強制 0.12.4。將 override 改為 0.12.5，重鎖並驗證會員、合約、付款的 XLSX 可開啟且欄位一致。[GitHub 公告](https://github.com/advisories/GHSA-2756-j7rr-9464)涉及解壓至磁碟。backend/src/services/export.ts 第 41、84 行只見動態載入與 writeBuffer，未發現對外提供解壓功能。現有 override 已跨 ExcelJS 宣告的 ^0.10.11。
2. 前端 27 則均列在 .github/bun-audit-known.txt，tar 23、glob 2、minimatch 2。先清查建置與開發工具，不宜推定瀏覽器有 27 個可利用問題。tar 7.5.23 由 @mapbox/node-pre-gyp 帶入，js-beautify 帶入 glob 13.0.7，rimraf 帶入 glob 7.2.3，editorconfig、glob、readdir-glob 使用 minimatch 10.2.6。優先升級上游以維持 API 相容。例外應記載負責人、原因和到期日，修復即移除。
3. 隔離實驗使用兩份鎖檔與各 workspace manifest，執行 bun install --lockfile-only --ignore-scripts，再執行無忽略清單的 bun audit --json。後端上述修補與前端強制 tar 8.0.2、glob 14.0.6、minimatch 11.0.10 均得到空結果。前端跨主版覆寫僅供診斷，舊版 rimraf 等可能依賴不同匯出格式。正式採用前須驗 lint、型別、Vitest、三端建置、PWA 離線與 E2E。公告數歸零無法排除惡意發版。

## 可更新的直接依賴

|範圍|鎖定 → 候選|驗收|
|---|---|---|
|後端|hono 5.0.0 → 5.0.2、nodemailer 10.6.5 → 10.6.7|權限、中介層、錯誤格式、測試信件|
|後端|@aws-sdk/client-s3、@aws-sdk/s3-request-presigner 3.1187.0 → 3.1189.0|同步更新，驗預簽 URL 和上傳|
|後端開發|tsx 4.23.15 → 4.23.16、@types/node 22.20.7 → 22.20.8|保留 Node 22 型別線，驗資料庫腳本|
|兩端開發|eslint 10.16.0 → 10.17.0|兩端 lint|
|三個應用|@sentry/vue 11.25.0 → 11.27.0、vue-router 5.6.1 → 5.7.1|登入跳轉、權限、錯誤回報及個資遮罩|
|前端開發|playwright、@playwright/test 1.65.2 → 1.66.0|同步更新瀏覽器快取，重跑 Chromium、WebKit|
|前端開發|wrangler 4.172.1 → 4.173.1、@types/node 26.6.11 → 26.6.12|驗部署預演，先核對 Node 22 執行環境與型別落差|
|前端開發|@nuxt/test-utils 4.4.0 → 4.5.0、@lhci/cli 0.16.1 → 0.17.0|前者先評估移除，後者超出原範圍，單獨驗 Lighthouse|

## 減少供應鏈暴露

掃描讀入 1,012 份 Git 追蹤的非二進位文字檔，其中 882 份程式、SQL、樣式及腳本約 20.7 萬行。這是檔案掃描範圍，人工追讀集中在下列路徑。

另外從原鎖檔獨立做移除實驗。刪除 supertest 與 @types/supertest 後，後端 bun.lock 的 packages 鍵數由 529 降至 483。移除 @nuxt/test-utils 與 @vite-pwa/assets-generator 後，前端由 1,512 降至 1,485。數字包含重解依賴造成的變化，不等於唯一套件數、正式環境縮減量或已通過測試。

- 優先刪除未見引用的 supertest、@types/supertest。backend/tests/admin-tenants.test.ts 第 14 行已用 app.request。前端 vitest.config.ts 使用 happy-dom，可試移除 @nuxt/test-utils。@vite-pwa/assets-generator 須先確認三端 manifest、圖示與離線啟動。每項獨立重鎖、核對間接依賴與安裝腳本。
- 後端 dotenv 可改為共用 Node process.loadEnvFile() 啟動模組，早於讀取環境變數的模組載入。覆蓋 app.ts、三支 DB 腳本及 tests/setup.ts，測既有環境優先、多行、缺檔和 Bun／Node 差異。避免自行解析 .env。前端移除直接宣告仍可能由其他工具帶入。
- @hono/zod-validator 可用 hono/validator 搭配 Zod safeParseAsync 寫薄轉接層，但 backend/src/utils/member-validator.ts 影響大量路由，只少一包。保留較省維護成本，若改寫須測中文 400、型別推導與轉換後資料。
- jsqr 由 ui 的 QrScanner.vue 使用，可清 admin、member 重複宣告。shared/utils/password.ts 使用 zod，先補 shared 的宣告再清 coach。確認 coach 是否需要 Sentry。這些調整主要釐清依賴歸屬。playwright、dotenv 等仍可能間接安裝。
- 保留 Argon2、JOSE、S3 簽章、Web Push、郵件協定、QR 編解碼和排程。若產品接受只匯出 CSV，現有 generateCsv 可以取代 ExcelJS 的產品用途，代價是失去 XLSX 格式。保留 XLSX 時不建議自寫 ZIP 或試算表格式。

## 效能改善與驗收順序

|優先|證據與建議|驗收|
|---|---|---|
|1|frontend/apps/admin-web/app/composables/hr/useAttendance.ts 440–496 以一萬筆明細做月報，有截斷風險。backend/src/routes/attendances.ts 193–218 改按員工與月份彙總，點選再查明細。|以 10,001 筆、跨月、不同分店權限比對完整結果|
|1|admin-web/app/pages/classes/bookings.vue 45–65 和 useClassBookings.ts 94–103 每次翻頁重取五個狀態。backend/src/routes/bookings.ts 154–169 每次 count 和明細各一次。統計依授權分店與日期 GROUP BY status，切頁只取清單，合併 watcher。|一般翻頁 6 → 1 次 HTTP，主要 SQL 12 → 2 為目標。測快速篩選、取消過期請求。合約頁 useContracts.ts 390–404 可沿用|
|1|backend/src/routes/members.ts 237–273、contracts.ts 311–350、payments.ts 349–385 全量匯出。先參照 war-room.ts 的上限檢查，再用穩定鍵分頁與串流，保留稽核、租戶隔離、公式轉義及背壓。|比較 RSS、首位元組時間、輸出雜湊。XLSX 另測串流寫入或背景工作|
|2|backend/src/routes/war-room.ts 178–280 的 computeKpis 平行執行 15 查詢，預設池 20。合併簽到與分店統計、會員分組，付款可評估 GROUPING SETS。|目標 12 查詢，核對無分店與去重語意，在 1、5、20 並行下量連線等待和 P95|
|2|backend/src/cron/class-attendance.ts 9–20、pt-attendance.ts 8–16 每輪按租戶查詢。按結算時差分組或批次 JOIN，保留交易鎖與狀態再檢查。|比較空跑 SQL 數，先用 EXPLAIN ANALYZE 確認再增索引|
|2|frontend/packages/ui/components/QrScanner.vue 70–105 重複建立 canvas 和讀取整幀。重用畫布、縮圖、限制每秒 8–12 次。coach-app/app/pages/schedule/index.vue 366–385 顯示 QR 時每五秒讀整週，改查單筆並在背景暫停。|低階手機掃描成功率、解碼延遲、傳輸量|

本機合成測試使用 Node 22.23.2、十萬筆八欄會員資料、現有 generateCsv 和 membersColumns。整批與每千筆分批各跑三個新程序，分批去除重複表頭與 BOM，增量計算 SHA-256。程序尖峰 RSS 中位數 184 → 84 MiB，含造資料和雜湊的時間中位數 159 → 129 ms。輸出均為 8,683,411 bytes，雜湊相同。未包含 DB、HTTP 或 XLSX。其他數字為程式路徑推估或驗收目標。
