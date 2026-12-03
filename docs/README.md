# Gym Nexus Documentation

## ⚠️ 注意 (Notice)

> 本專案已從 Directus 遷移至 Hono.js + Drizzle ORM。下方標為「歷史參考」的文件可能仍描述舊架構，請以「最新技術文件」為準。

### 最新技術文件 (Up-to-date Documentation)

| 文件 | 說明 |
|------|------|
| **[/CLAUDE.md](../CLAUDE.md)** | 專案架構與開發指令總覽 |
| **[/README.md](../README.md)** | 專案介紹與快速開始 |
| **[/backend/README.md](../backend/README.md)** | 後端 API 文件 |
| **[/backend/.env.example](../backend/.env.example)** | 環境變數參考 |
| **[UIUX-DESIGN-SYSTEM.md](./UIUX-DESIGN-SYSTEM.md)** | Soft Precision 設計系統（前端 UI 必讀） |
| **[design-preview/](./design-preview/index.html)** | 改版前後對照稿（各頁面 HTML 預覽） |
| **[product-decisions.md](./product-decisions.md)** | 產品決策紀錄（業務規則以此為準） |

### 文件分類

#### 部署與運維 (Deployment & Operations)
- **[DEPLOYMENT.md](./DEPLOYMENT.md)** - 完整部署指南 (Cloudflare Pages + Tunnel)
- **[deployment/setup-cloudflare-tunnel.md](./deployment/setup-cloudflare-tunnel.md)** - Cloudflare Tunnel 設定
- **[deployment-runbook.md](./deployment-runbook.md)** - 部署操作手冊
- **[disaster-recovery.md](./disaster-recovery.md)** - 災難復原
- `monitoring-setup.md` - 監控設定

#### 功能文件 (Feature Documentation)
- **[ADMIN_WEB.md](./ADMIN_WEB.md)** - Admin Web 功能說明
- **[MEMBER_APP.md](./MEMBER_APP.md)** - Member App 功能說明
- **[SECURITY.md](./SECURITY.md)** - 安全性設計
- **[SECURITY_AUDIT_REPORT.md](./SECURITY_AUDIT_REPORT.md)** - 安全稽核報告

#### 測試 (Testing)
- **[testing/E2E-TEST-SETUP.md](./testing/E2E-TEST-SETUP.md)** - E2E 測試設定
- **[/frontend/e2e/README.md](../frontend/e2e/README.md)** - E2E 測試結構與執行
- **[/scripts/README.md](../scripts/README.md)** - `check.sh` 自動檢查腳本

#### 整合 (Integrations)
- `LOOKER_STUDIO_SETUP.md` - Looker Studio 設定
- `GOOGLE_WORKSPACE_INTEGRATION_QUICKSTART.md` - Google Workspace 整合

#### 商業策略 (Business Strategy)
- `BUSINESS_STRATEGY.md` - 商業策略
- `BUSINESS_STRATEGY_V2.md` - 商業策略 V2

#### 環境設定 (Environment)
- **[environment-variables.md](./environment-variables.md)** - 環境變數說明

#### 其他 (Other)
- `RUST_PORT_FUNCTIONAL_SPEC.md` - Rust (Axum) 後端移植規格（見 `/rust-backend/`）

#### 歷史參考 (Historical Reference，可能過時)
- `健身房系統架構設計.md`、`ARCHITECTURE_IMPROVEMENTS.md` - 早期架構設計
- `GEMINI.md` / `GEMINI_TW.md` - 舊版 AI 助理指引（已由 `/CLAUDE.md` 取代）
- `api/PHASE_4_API_GUIDE.md`、`testing/TENANT_MANAGEMENT_TEST_REPORT.md` - 階段性紀錄
- `archive/` - 已歸檔的舊版實作紀錄

---

## 新架構概覽 (New Architecture Overview)

```
┌─────────────────────────────────────────────────────────────┐
│                      Frontend (Nuxt 4)                       │
├─────────────────┬─────────────────┬─────────────────────────┤
│   Admin Web     │   Member App    │       Coach App         │
│   Port 3001     │   Port 3002     │       Port 3003         │
└────────┬────────┴────────┬────────┴────────────┬────────────┘
         │                 │                      │
         │    Session      │      JWT             │    JWT
         │    Cookie       │  X-Member-Token      │ X-Coach-Token
         │                 │                      │
         ▼                 ▼                      ▼
┌─────────────────────────────────────────────────────────────┐
│                  Backend API (Hono.js)                       │
│                     Port 8056                                │
├─────────────────────────────────────────────────────────────┤
│    Routes    │    Services    │   Middleware   │    Cron    │
└────────────────────────────┬────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────┐
│              PostgreSQL 17 + PostGIS 3.4                     │
│                     Port 15432                               │
└─────────────────────────────────────────────────────────────┘
```

## 技術堆疊 (Tech Stack)

| Layer | Technology | Version |
|-------|------------|---------|
| Backend | Hono.js + Drizzle ORM + Lucia Auth | 4.x / 0.45.x / 3.x |
| Database | PostgreSQL + PostGIS | 17 / 3.4 |
| Frontend | Nuxt + Vue + 原生 CSS 設計 Token | 4 / 3.5 / - |
| Auth (Staff) | Lucia (Session-based) | 3.x |
| Auth (Member/Coach) | JWT (X-Member-Token / X-Coach-Token) | - |
| File Storage | Cloudflare R2 / S3 | - |
| Deployment | VPS (Docker) + Cloudflare Pages + Tunnel | - |
| Runtime | Node.js（正式環境）/ Bun（開發、測試） | 22 / 1.4 |
| Package Manager | bun | 1.4 |

## 專案統計 (Project Statistics)

| Component | Count |
|-----------|-------|
| Backend Route Files | 57 |
| Backend Services | 21 |
| Backend Middleware | 8 |
| Cron Jobs | 4 |
| Database Tables | 65 |
| Frontend Apps | 3 |
| Frontend Packages | 4 |
