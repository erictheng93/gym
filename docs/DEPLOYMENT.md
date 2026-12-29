# Gym Nexus 部署指南

## 架構概覽

```
┌─────────────────────────────────────────────────────────────────┐
│                         Internet                                 │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                    Cloudflare Edge                               │
├──────────────────────────────┬──────────────────────────────────┤
│      Cloudflare Pages        │       Cloudflare Tunnel          │
│   (Frontend - 全球 CDN)       │      (API Only)                  │
│                              │                                   │
│  admin.example.com                │                              │
│  app.example.com                  │  api.example.com             │
│  coach.example.com                │         │                    │
└──────────────────────────────┴─────────┼────────────────────────┘
                                         │
                                         ▼
┌─────────────────────────────────────────────────────────────────┐
│                        VPS (Docker)                              │
├─────────────────────────────────────────────────────────────────┤
│   ┌─────────────┐      ┌─────────────┐      ┌─────────────┐     │
│   │   Tunnel    │ ──── │  API :8056  │ ──── │ PostgreSQL  │     │
│   │ cloudflared │      │  (Hono.js)  │      │   :5432     │     │
│   └─────────────┘      └─────────────┘      └─────────────┘     │
│                              │                    │              │
│                              └────────────────────┘              │
│                           (Internal Docker Network)              │
└─────────────────────────────────────────────────────────────────┘
```

## 域名配置

| 子網域 | 用途 | 部署方式 |
|--------|------|----------|
| `api.example.com` | Backend API | Cloudflare Tunnel |
| `admin.example.com` | Admin Dashboard | Cloudflare Pages |
| `app.example.com` | Member PWA | Cloudflare Pages |
| `coach.example.com` | Coach App | Cloudflare Pages |

---

## Part 1: Backend 部署 (VPS + Cloudflare Tunnel)

### Step 1: 準備 VPS

```bash
# 安裝 Docker
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER

# 安裝 Docker Compose
sudo curl -L "https://github.com/docker/compose/releases/latest/download/docker-compose-$(uname -s)-$(uname -m)" -o /usr/local/bin/docker-compose
sudo chmod +x /usr/local/bin/docker-compose
```

### Step 2: 建立 Cloudflare Tunnel

1. 前往 [Cloudflare Zero Trust Dashboard](https://one.dash.cloudflare.com/)
2. **Networks** → **Tunnels** → **Create a tunnel**
3. 選擇 **Cloudflared**
4. 命名為 `gym-nexus`
5. 複製 **TUNNEL_TOKEN**

### Step 3: 設定 Public Hostname

在 Tunnel 設定頁面，加入：

| Public Hostname | Service | URL |
|-----------------|---------|-----|
| `api.example.com` | HTTP | `http://api:8056` |

### Step 4: 部署到 VPS

```bash
# Clone 專案
git clone <your-repo> gym-nexus
cd gym-nexus/backend

# 建立環境變數檔
cp .env.production.example .env

# 編輯 .env，填入：
# - TUNNEL_TOKEN=<your-token>
# - DB_PASSWORD=<strong-password>
# - APP_DB_PASSWORD=<another-strong-password>（API 使用的受限帳號）
# - MEMBER_APP_URL=<會員 App 網址>（未設定時 API 拒絕啟動）
# - JWT_SECRET, SESSION_SECRET 等
# - MITAKE_*、SMTP_*、R2_*、VAPID_*、BACKUP_*（缺少時的影響見 deployment-runbook.md）
nano .env

# 啟動服務（db-setup 會先安裝稽核觸發器與受限帳號，完成後 API 才啟動）
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d

# 首次部署：建立第一組帳號（平臺管理員、場館、場館管理員）。密碼只顯示一次
docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm --no-deps \
  -e TENANT_NAME='<場館名稱>' -e TENANT_SLUG=<gym-slug> \
  -e ADMIN_EMAIL=<場館管理員信箱> -e PLATFORM_EMAIL=<平臺管理員信箱> \
  api node dist/db/create-first-admin.js

# 檢查狀態
docker compose ps
docker compose logs -f api
```

輸入真實資料之前，先完成[異地備份設定](disaster-recovery.md#setup)，並確認備份日誌出現「stored off-site」與「restores」。沒有設定時，備份只留在這台主機上。

### Step 5: 驗證 API

```bash
# 本地測試
curl http://localhost:8056/health

# 透過 Tunnel 測試
curl https://api.example.com/health
```

---

## Part 2: Frontend 部署 (Cloudflare Pages)

### 方法 A: 透過 Cloudflare Dashboard (推薦)

#### Admin Web

1. 前往 [Cloudflare Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages)
2. **Create application** → **Pages** → **Connect to Git**
3. 選擇你的 repository
4. 設定：
   - **Project name:** `gym-admin`
   - **Production branch:** `main`
   - **Build command:** `cd frontend && bun install --frozen-lockfile && bun run build:admin`
   - **Build output directory:** `frontend/apps/admin-web/dist`
5. **Environment variables:**
   ```
   API_BASE_URL = https://api.example.com
   TENANT_SLUG = <場館的 tenants.slug>
   NODE_ENV = production
   ```
6. **Custom domain:** `admin.example.com`

#### Member App

重複上述步驟，但設定：
- **Project name:** `gym-member`
- **Build command:** `cd frontend && bun install --frozen-lockfile && bun run build:member`
- **Build output directory:** `frontend/apps/member-app/dist`
- **Custom domain:** `app.example.com`

#### Coach App

重複上述步驟，但設定：
- **Project name:** `gym-coach`
- **Build command:** `cd frontend && bun install --frozen-lockfile && bun run build:coach`
- **Build output directory:** `frontend/apps/coach-app/dist`
- **Custom domain:** `coach.example.com`

### 方法 B: 透過 CLI

```bash
# 安裝 Wrangler
bun add -g wrangler

# 登入
wrangler login

# 建構時讀入；未設定 API_BASE_URL 時，App 會連到 http://localhost:8056
export API_BASE_URL=https://api.example.com TENANT_SLUG=<gym-slug>

# 建構並部署 Admin Web
cd frontend
bun install --frozen-lockfile
bun run build:admin
cd apps/admin-web
bunx wrangler pages deploy dist --project-name=gym-admin

# 建構並部署 Member App
cd ../..
bun run build:member
cd apps/member-app
bunx wrangler pages deploy dist --project-name=gym-member

# 建構並部署 Coach App
cd ../..
bun run build:coach
cd apps/coach-app
bunx wrangler pages deploy dist --project-name=gym-coach
```

---

## Part 3: DNS 設定

在 Cloudflare DNS 確認以下記錄（Tunnel 和 Pages 會自動建立）：

| Type | Name | Content | Proxy |
|------|------|---------|-------|
| CNAME | api | `<tunnel-id>.cfargotunnel.com` | ✅ |
| CNAME | admin | `gym-admin.pages.dev` | ✅ |
| CNAME | app | `gym-member.pages.dev` | ✅ |
| CNAME | coach | `gym-coach.pages.dev` | ✅ |

---

## Part 4: 環境變數清單

### Backend (.env)

```bash
# Cloudflare Tunnel
TUNNEL_TOKEN=eyJhIjoixxxxxx...

# Database
DB_USER=gym_nexus
# 密碼請加單引號，Compose 才會保留 $ 與 # 字元
DB_PASSWORD='<STRONG_PASSWORD>'
DB_DATABASE=gym_nexus
# API 使用的受限帳號（由 db-setup 建立）；DB_USER 只給 db-setup 與手動遷移使用
APP_DB_USER=gym_app
APP_DB_PASSWORD='<ANOTHER_STRONG_PASSWORD>'

# API
NODE_ENV=production
CORS_ORIGIN=https://admin.example.com,https://app.example.com,https://coach.example.com

# Auth (generate with: openssl rand -base64 32)
JWT_SECRET=<SECRET>
SESSION_SECRET=<SECRET>
MEMBER_JWT_SECRET=<SECRET>
COACH_JWT_SECRET=<SECRET>
CHECKIN_QR_SECRET=<SECRET>

# 會員證號加密，首次以 openssl rand -hex 32 產生。先存入密碼管理器，與資料庫備份分開保管。
# 所有 API 主機與備份還原都要用同一把金鑰。遺失後無法復原證號。
PERSONAL_DATA_KEY=<64_HEX_CHARACTERS>

# 會員 App 的公開網址（必填，未設定時 API 拒絕啟動）
MEMBER_APP_URL=https://app.example.com
```

### Frontend (Cloudflare Pages)

| Variable | Value |
|----------|-------|
| `API_BASE_URL` | `https://api.example.com` |
| `TENANT_SLUG` | 場館的 `tenants.slug`（三個 App 都要設定） |
| `NODE_ENV` | `production` |

`TENANT_SLUG` 在建構時讀入（用 CLI 部署時，建構前先 `export`，見方法 B）。未設定時：

- 三個 App 的品牌設定（名稱、配色）都改抓 slug 為 `gym-nexus` 的場館。
- Coach App 以 `gym-nexus` 作為登入場館，其他場館的教練無法登入。
- Admin Web 與 Member App 登入不限定場館：同一 Email／手機存在多個場館時，登入可能被要求指定場館或遭拒絕。
- Member App 的社群登入（Google、LINE、Apple）不會帶場館代號。

---

## 維護指令

### Backend

```bash
# 查看日誌
docker compose logs -f api

# 重啟服務
docker compose restart api

# 更新部署與回滾：依 deployment-runbook.md 的「Later releases」與「Rollback Procedures」
# （順序是 git pull → 列出新的 migration → 備份 → 套用 → 保留舊映像 → 重建）

# 立即備份（平時每小時自動執行；首次設定見 docs/disaster-recovery.md 的 Setup）
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec backup backup.sh run
```

### Frontend

```bash
# 手動重新部署 (Cloudflare Dashboard)
# 或觸發 Git push 自動部署

# CLI 部署（在 frontend/ 執行，先 export API_BASE_URL 與 TENANT_SLUG，見 Part 2 方法 B）
bun run build:admin && cd apps/admin-web && bunx wrangler pages deploy dist --project-name=gym-admin
```

---

## 故障排除

### Tunnel 無法連線

```bash
# 檢查 Tunnel 狀態
docker compose logs tunnel

# 確認 Token 正確
echo $TUNNEL_TOKEN
```

### API CORS 錯誤

確認 `CORS_ORIGIN` 環境變數包含所有 frontend 域名（含 https://）

### Pages 建構失敗

1. 確認 `frontend/bun.lock` 已 commit（建構指令使用 `--frozen-lockfile`，lockfile 與 package.json 不一致會失敗）
2. 確認 Bun 版本相容（Pages 建構環境需支援 bun）
3. 檢查建構日誌中的錯誤訊息
