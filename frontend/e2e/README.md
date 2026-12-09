# E2E 測試（Playwright）

端到端測試，涵蓋三個前端應用。CI 的 `e2e` job（僅 pull request）會在剛 seed 過的資料庫上啟動後端並執行，見下方「CI」。

## 結構

| 路徑 | Playwright project | baseURL |
|------|-------------------|---------|
| `e2e/*.spec.ts` | `admin-web` | http://localhost:3001 |
| `e2e/member-app/` | `member-app` | http://localhost:3002 |
| `e2e/coach-app/` | `coach-app` | http://localhost:3003 |

- `config/test-env.ts`：URL、測試帳號、逾時設定（可用環境變數或 `frontend/.env.test` 覆寫）
- `fixtures/auth.ts`：`login`（admin-web）、`loginAsMember`、`loginAsCoach`

測試中一律使用相對路徑（`page.goto('/members')`），由各 project 的 baseURL 決定應用。

## 前置條件

1. 後端執行中（port 8056），且資料庫已執行 seed：

   ```bash
   cd backend
   docker compose up -d
   bun run db:push && bun run db:seed
   bun run dev
   ```

   許多斷言依賴 seed 資料（例如會員 `趙小明` / `MEM001`、方案、合約）。請使用剛 seed 過的資料庫。

2. 營收流程需要可寫入的 S3 相容 bucket。CI 會啟動 MinIO 並建立 `gym-nexus-files`。本機可沿用 CI 的容器指令，並在啟動後端時設定 `S3_COMPATIBLE_ENDPOINT=http://127.0.0.1:29000`、`R2_ACCESS_KEY_ID=gym-e2e` 和 `R2_SECRET_ACCESS_KEY=gym-e2e-password`。
3. 教練點名會建立並清除自己的場次資料。請讓 Playwright 的 `DATABASE_URL` 指向後端使用的同一個測試資料庫。營收流程會建立會員、合約和付款，請使用可丟棄的測試資料庫。
4. 安裝瀏覽器：`cd frontend && bunx playwright install chromium`

三個前端 dev server 由 `playwright.config.ts` 的 `webServer` 自動啟動；若已在執行則直接沿用。

## 預設測試帳號（來自 `backend/src/db/seed.ts`）

| 角色 | 帳號 | 密碼 | 環境變數 |
|------|------|------|---------|
| 管理員 | admin@gym.com | admin | `TEST_ADMIN_EMAIL` / `TEST_ADMIN_PASSWORD` |
| 店長 | manager.taipei@gym.com | manager123 | `TEST_MANAGER_*` |
| 教練 | coach.chen@gym.com | coach123 | `TEST_COACH_*` |
| 會員 | member1@example.com | member123 | `TEST_MEMBER_*` |

## 執行

```bash
cd frontend
bun run test:e2e                          # 全部
bunx playwright test --project=admin-web  # 單一應用
bunx playwright test e2e/01-auth-flow.spec.ts
bun run test:e2e:ui                       # UI 模式除錯
bunx playwright test --list               # 列出目前測試數與檔案數
bunx playwright show-report
```

## CI

`.github/workflows/ci.yml` 的 `e2e` job（matrix：`admin-web`、`coach-app`、`member-app`）：PostGIS service →
`drizzle-kit push` → `db:seed` → 以 `ENABLE_CRON=false RELAX_RATE_LIMITS=true` 啟動後端 →
`E2E_APPS=<app> bunx playwright test --project=<app>`。失敗時上傳 `playwright-report/`、
`test-results/`（含 trace 與 `backend.log`）為 artifact：`gh run download <run-id>`。

- `E2E_APPS`（逗號分隔）決定 `webServer` 啟動哪些 dev server，未設定時三個都啟動。
- `RELAX_RATE_LIMITS=true`：同一輪測試會重複登入，請在測試環境放寬正式環境的登入頻率限制；
  `NODE_ENV=production` 時此變數無效。

### member-app 使用的會員 API

`member-app` 已在 matrix 中。先前在 CI 上試跑時的失敗都是前後端 API 不一致，已修正（前端 composable 負責把後端 camelCase 回應轉成頁面使用的格式）：

| 頁面 | 後端端點 |
|------|---------|
| 首頁（入場 QR）、個人資料 | `GET /api/member/me`、`PUT /api/member/me`（沒有 `/api/member/profile`） |
| 通知設定 | `GET/PUT /api/member/notifications/preferences`（巢狀 `channels`／`types`／`quietHours`）、`/channels`、`/history?page=` |
| 運動紀錄 | `GET /api/member/workouts`、`GET /api/member/workouts/stats?period=week\|month\|year` |
| 體態記錄 | `GET /api/member/measurements`、`GET /api/member/measurements/stats?period=<天數>` |
| 課程預約 | `GET /api/member/classes/sessions`、`GET/POST /api/member/bookings`、`DELETE /api/member/bookings/:id` |
| 我的合約 | `GET /api/member/contracts`（唯讀；暫停／恢復請洽櫃檯，#121） |

約課案例使用種子資料或測試自行建立的場次。容量、候補、合約資格與點名扣堂也有後端整合測試。

使用 `bunx playwright test --list` 查詢目前的案例與檔案數，可加上 `--project=<app>` 篩選。執行結果與瀏覽器錄製資料以 Playwright 報告為準。

## 撰寫原則

- 進入頁面後要互動（填表、點擊）時用 `fixtures/auth.ts` 的 `goto(page, path)`：它會等 Nuxt hydration 完成。hydration 前輸入的文字會被 Vue 重設，點擊也沒有作用。
- 斷言使用 web-first（`await expect(locator).toBeVisible()`），不要用 `waitForTimeout`。
- 不要寫 `if (await x.isVisible()) { ... }` 的條件分支，這種測試永遠不會失敗。
- 選擇器以實際畫面文字（繁體中文）與 role 為主；應用程式碼目前沒有 `data-testid`。
- 不要用 `test.skip` 讓測試通過：測試錯就修測試，應用程式錯就修應用程式；修不了的 production bug 用 `test.fail()` 並加上 `// BUG:` 說明。

### 實際 Web Push 送達

使用有桌面環境的 Google Chrome 與已執行 seed 的測試 API。於 frontend 執行 `bun e2e/live-push.mjs`，設定 `API_BASE_URL`、測試資料庫的 `DATABASE_URL` 及與測試 API 相同的 `VAPID_PUBLIC_KEY`、`VAPID_PRIVATE_KEY`。腳本用獨立瀏覽器設定檔登入會員與教練、向各自的 API 訂閱，只向該次訂閱送出一則通知，並確認各自的 service worker 已顯示通知後解除訂閱。
