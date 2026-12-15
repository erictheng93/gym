# E2E 測試啟動指南

## 1. 啟動測試服務並安裝依賴

依 [Playwright 前置條件](../../frontend/e2e/README.md#前置條件) 建立獨立資料庫、開啟測試租戶團課、啟動 MinIO 和 API，並在前端終端機設定相同的 `DATABASE_URL`。

三個前端 dev server（admin-web :3001、member-app :3002、coach-app :3003）由 `playwright.config.ts` 自動啟動；已在執行則直接沿用。
只啟動部分應用：`E2E_APPS=admin-web bun run test:e2e`。

## 2. 執行測試

```bash
# 在上述 frontend 終端機執行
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
- **測試資料被改亂：** 改用新的空白測試資料庫，重新執行前置步驟。
- **Port 被占用：** 先關閉舊的 dev server，或改用 `ADMIN_BASE_URL` / `MEMBER_BASE_URL` / `COACH_BASE_URL` 指向現有服務。
