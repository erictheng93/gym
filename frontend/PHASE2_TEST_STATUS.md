# 前端 Phase 2 測試狀態

Vitest 涵蓋後台、會員端、教練端及共用套件。測試檔案數、通過數與覆蓋率以當次命令輸出為準。

```bash
cd frontend
bun run test --run             # 單元與元件測試
bun run test:coverage --run    # 產生本次覆蓋率
bun run typecheck              # 三個應用的型別檢查
bun run test:e2e --list        # 列出瀏覽器測試
```

瀏覽器測試需要啟動後端並準備種子資料。設定與執行方式見 [E2E 測試指南](e2e/README.md)。
