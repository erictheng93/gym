# E2E 測試啟動指南

完整說明見 [`frontend/e2e/README.md`](../../frontend/e2e/README.md)。以下為最短啟動流程。

## 1. 啟動後端（PostgreSQL + Hono API，port 8056）

先啟動 Docker Desktop，然後：

```bash
cd backend
docker compose up database -d
bun install
bun run db:push
bun run db:seed
bun run dev
```

測試斷言依賴 seed 資料（會員、方案、合約），請使用剛 seed 過的資料庫。

## 2. 安裝前端依賴與瀏覽器

```bash
cd frontend
bun install
bunx playwright install chromium
```

三個前端 dev server（admin-web :3001、member-app :3002、coach-app :3003）由 `playwright.config.ts` 自動啟動；已在執行則直接沿用。
只啟動部分應用：`E2E_APPS=admin-web bun run test:e2e`。

## 3. 執行測試

```bash
cd frontend
bun run test:e2e                            # 全部
bunx playwright test --project=admin-web    # admin-web / member-app / coach-app
bunx playwright test e2e/01-auth-flow.spec.ts
bun run test:e2e:ui                         # UI 模式
bun run test:e2e:headed                     # 顯示瀏覽器
bun run test:e2e:debug                      # 除錯
bunx playwright show-report                 # 開啟報告
```

## 測試帳號

來自 `backend/src/db/seed.ts`，預設值定義於 `frontend/e2e/config/test-env.ts`，可用環境變數或 `frontend/.env.test` 覆寫。

| 角色 | 帳號 | 密碼 |
|------|------|------|
| 管理員 | admin@gym.com | admin |
| 店長 | manager.taipei@gym.com | manager123 |
| 教練 | coach.chen@gym.com | coach123 |
| 櫃檯 | frontdesk@gym.com | staff123 |
| 會員 | member1@example.com | member123 |

## 常見問題

- **登入被鎖（rate limit）：** 整套測試約登入 50 次，後端請以 `RELAX_RATE_LIMITS=true bun run dev` 啟動（`NODE_ENV=production` 時無效）。
- **API 連不上：** 確認後端在 `http://localhost:8056`，且 `docker compose ps` 顯示 database 為 running。
- **測試資料被改亂：** 重新執行 `cd backend && bun run db:push && bun run db:seed`。
- **Port 被占用：** 先關閉舊的 dev server，或改用 `ADMIN_BASE_URL` / `MEMBER_BASE_URL` / `COACH_BASE_URL` 指向現有服務。
