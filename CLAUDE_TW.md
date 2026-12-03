# CLAUDE.md（繁體中文版）

此文件為 [CLAUDE.md](./CLAUDE.md) 的中文對照，內容以英文版為準。

## 專案概覽 (Project Overview)

Gym Nexus — 多分店健身房管理系統 (CRM/ERP)。

- **後端：** Hono.js + Drizzle ORM + PostgreSQL 17 + PostGIS
- **前端：** Nuxt 4 monorepo（admin-web、member-app、coach-app）
- **基礎設施：** Cloudflare（Pages、Workers、R2）+ VPS（Dokploy）
- **套件管理器：** bun（必須使用 bun，不要使用 npm、yarn 或 pnpm）

## 開發指令 (Commands)

```bash
# 後端 (port 8056)
cd backend && bun install
bun run dev / build / start
bun run db:generate / db:push / db:studio / db:seed
bun run test / test:coverage / lint / typecheck

# 前端 (admin :3001, member :3002, coach :3003)
cd frontend && bun install
bun run dev / dev:admin / dev:member / dev:coach
bun run build / lint / typecheck / test / test:e2e

# Docker
cd backend && docker compose up -d
```

### 連接埠 (Ports)
| 服務 | 開發環境 |
|------|---------|
| API (Hono.js) | localhost:8056 |
| PostgreSQL | localhost:15432 |
| Admin Web | localhost:3001 |
| Member App | localhost:3002 |
| Coach App | localhost:3003 |

## 架構 (Architecture)

```
backend/src/  → routes/, services/, middleware/, db/, cron/, auth/, types/, utils/
frontend/apps/  → admin-web/, member-app/, coach-app/
frontend/packages/  → ui/, shared/, hr-core/, hr-composables/
frontend/tests/  → integration/    frontend/e2e/  → Playwright
```

### 認證（3 種）
- **員工：** Lucia Auth Session → `backend/src/auth/`、`middleware/auth.ts`
- **會員：** JWT，透過 `X-Member-Token` → `middleware/member-auth.ts`
- **教練：** JWT，透過 `X-Coach-Token` → `middleware/coach-auth.ts`

### 業務邏輯

**合約類型：** `TIME_BASED`（月費/年費）| `COUNT_BASED`（課程包）
**狀態流程：** `DRAFT → ACTIVE → PAUSED → ACTIVE → EXPIRED/CANCELLED/TRANSFERRED`
**暫停：** `end_date` 自動順延暫停天數

**入場簽到：** QR/條碼 → 驗證合約 →（COUNT_BASED：扣點）→ 寫入紀錄

產品規則（轉讓、續約、簽名、社群登入等）以 [`docs/product-decisions.md`](./docs/product-decisions.md) 為準。

### 排程任務 (`backend/src/cron/`)
billing、analytics、rfm 分群、contract-expiry 到期通知

## 自動修正政策 (Auto-Fix Policy)

PostToolUse hook 會在每次 Edit/Write 程式碼檔（.ts、.tsx、.js、.jsx、.vue）後執行 `scripts/check.sh`，檢查 ESLint、TypeScript 與相關測試。回報錯誤時直接修正，不必詢問使用者，直到全部通過。

## UI/UX 設計系統

**所有前端 UI/UX 工作都必須遵循 [`docs/UIUX-DESIGN-SYSTEM.md`](docs/UIUX-DESIGN-SYSTEM.md)**（Apple-Native Soft Minimalism / Soft Precision）。重點：

- **佈局：** Bento Grid 卡片，頁面內距 20px，卡片間距 16px
- **形狀：** 卡片 `rounded-2xl`~`3xl`，按鈕/標籤 `rounded-full`，不用硬邊框
- **陰影：** 只用柔和擴散陰影，不透明度 ≤ 8%
- **顏色：** 頁面底色 `#F2F2F7`、卡片 `#FFFFFF`、文字 `#1C1C1E`（不用純黑）
- **強調色：** `#007AFF`（主色）、`#34C759`（成功）、`#FF9500`（警告）、`#FF3B30`（錯誤）
- **粉彩：** 低飽和、高明度漸層，用於分類標籤與課表區塊
- **材質：** 導覽列毛玻璃 `bg-white/80 backdrop-blur-xl`（局部使用）
- **圖示：** SF Symbols 風格（Web 用 Lucide Icons），outline/filled 切換
- **動態：** 200–350ms、ease-out
- **字體：** SF Pro / Inter + Noto Sans TC，標題與內文對比明顯
- **產出：** Vue SFC 以原生 CSS 撰寫：`<style scoped>` 搭配 `packages/ui/assets/css/main.css` 的設計 Token（CSS 自訂屬性）。admin-web 保有相同副本，coach-app 匯入後加上自有 Token，member-app 以同名變數對應自有 Token。未安裝 Tailwind，設計文件中的 Tailwind class 只代表數值。輸出前對照設計檢查清單。改版前後對照稿見 `docs/design-preview/`（開啟 `index.html`）

## 語言 (Language)

專案文件與使用者介面使用 **繁體中文**。程式碼與技術實作使用英文識別字。
