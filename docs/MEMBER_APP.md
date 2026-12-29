# Member App (apps/member-app) Documentation

**上次更新時間:** 2026-12-09
**狀態:** 核心會員流程已實作並支援 PWA，持續修正與驗收。

## 1. 專案概述
`member-app` 是 Gym Nexus 的會員端應用程式，採用 **Mobile-First** 設計，支援 PWA (Progressive Web App) 安裝。會員可透過此 App 進行課程預約、查看合約、QR Code 入場及管理個人資料。

### 技術棧
- **Framework:** Nuxt 4.2 (Vue 3.5, Vite)
- **Language:** TypeScript (Strict Mode)
- **Styling:** 純 CSS（`<style scoped>`）+ 設計 token（CSS custom properties，與 `packages/ui/assets/css/main.css` 同名，member-app 以自己的 token 別名定義）；未安裝 Tailwind。設計規範見 `docs/UIUX-DESIGN-SYSTEM.md`
- **State Management:** Composables + `useState`
- **API:** 自有 composables（`useSessionFetch` 包裝 `@gym-nexus/shared` 的 `createSessionFetch`）呼叫 Hono.js 後端 `/api/member/*`
- **Validation:** Zod（`app/schemas/`）
- **QR Code:** qrcode
- **Error Monitoring:** Sentry
- **PWA:** @vite-pwa/nuxt (Workbox)

### PWA 功能
- 可安裝至手機主畫面（App Icons 192x192、512x512、maskable）
- 離線佇列（IndexedDB `gym-nexus-member`，`useOfflineSync`）：離線時的取消預約等寫入請求排入佇列，網路恢復後自動重送（附 `Idempotency-Key`）；登出時清除佇列與快取
- Service Worker：靜態資源預快取；`/api/*` 一律 `NetworkOnly`（不快取 API 回應）；圖片、字型 CacheFirst；每 3600 秒檢查更新
- 推播通知（`push-events.js`）
- 入場 QR 無法離線產生，離線時顯示提示

### 認證機制（會員 JWT）
- 以 `X-Member-Token` 標頭帶 JWT access token；token 存於 cookie（`member_access_token` 24 小時、`member_refresh_token` 7 天，`SameSite=Lax`，正式環境 `Secure`）。
- 401 時 `useSessionFetch` 透過 refresh token 自動刷新（同一 refresh token 的併發刷新合併為一次，裝置 session 採 refresh rotation，詳見 `docs/SECURITY.md`）；刷新失敗則清除狀態並導向 `/login`。
- `middleware/auth.ts`：僅 client 端執行，`/login` 公開；`/auth/forgot-password`、`/auth/reset-password`、`/auth/complete-profile` 以 `middleware: []` 略過守衛。
- 登入方式：Email/密碼、手機 OTP；社群登入（Google、LINE、Apple）**僅綁定既有會員，不開放自助註冊**（`docs/product-decisions.md` #8）。

## 2. 核心功能模組 (Functional Modules)

### 2.1 首頁 (Home)
- **路徑:** `/`
- **功能:**
  - **QR Code 入場碼**（30 秒自動刷新，含倒數計時）
  - 會員問候語與分店資訊
  - 合約狀態摘要（TIME_BASED / COUNT_BASED）
  - 快速入口連結（預約、合約）

### 2.2 課程預約 (Bookings)
- **路徑:** `/bookings`
- **功能:**
  - 週課表瀏覽（WeeklySchedule 元件）
  - 預約課程 / 取消預約
  - 預約教練課時可查看所屬各分店的可約時段，時段旁標示上課分店。確認前若上課分店改變，系統會要求重新選擇時段。
  - 我的預約（即將到來 / 歷史記錄）顯示教練課的上課分店。
  - 等候名單 (Waitlist) 狀態
  - **課程評價系統**（評分與文字評論）

### 2.3 合約與會籍 (Contracts)
- **路徑:** `/contracts`
- **功能:**
  - 查看所有合約（含方案詳情）
  - 合約狀態顯示（DRAFT, ACTIVE, PAUSED, EXPIRED, CANCELLED, TRANSFERRED）
  - 剩餘點數/堂數顯示（COUNT_BASED）
  - 唯讀：會員無法自行暫停或恢復合約，頁面提示「如需暫停或恢復合約，請洽櫃檯協助」，由櫃台/店長操作（`docs/product-decisions.md` #1）
  - 繳費狀態追蹤

### 2.4 個人中心 (Profile)
- **路徑:** `/profile`
- **功能:**
  - 個人資料顯示與頭像
  - 會員狀態徽章
  - 會員統計（會籍時長、合約狀態）
  - **即時編輯**個人資料（姓名、電話、Email、緊急聯絡人）
  - 子功能導航選單
  - 登出功能
  - App 版本資訊

#### 2.4.1 入場記錄 (`/profile/checkins`)
- 進場記錄列表（依日期分組）
- 顯示：時間、驗證方式、分店、跨店狀態
- 記錄詳情頁 (`/profile/checkins/[id]`)
- 分頁載入

#### 2.4.2 通知中心 (`/profile/notifications`)
- **推播訂閱管理**（啟用/停用）
- **多渠道偏好設定**：
  - Push 推播
  - Email 電子郵件
  - SMS 簡訊
- **通知類型開關**：
  - 預約提醒
  - 課程提醒
  - 合約到期
  - 繳費通知
  - 促銷活動
- 通知歷史記錄（含分頁）。教練取消課程時，已預約與候補會員會收到站內通知。
- 測試通知功能

#### 2.4.3 支付管理 (`/profile/payments`)
- 繳費記錄列表（收入/退款）
- 支付方式篩選（現金、信用卡、LINE Pay、轉帳）
- 金額格式化顯示
- 關聯合約資訊
- 分頁載入

#### 2.4.4 帳號安全 (`/profile/security`)
- 綁定 / 解除綁定社群帳號（Google、LINE、Apple），以 OTP 登入後於此綁定
- 變更手機 / Email（OTP 驗證，`PhoneChangeCard`、`EmailChangeCard`）
- 修改密碼功能
- **密碼強度指示器**
- 密碼規則驗證（8+ 字元、含數字）
- 當前/新/確認密碼欄位（含顯示切換）

#### 2.4.5 客戶支援 (`/profile/support`)
- 聯絡方式（電話、LINE、Email）與營業時間：由場館在行政端設定（決策 114），留空不顯示
- **FAQ 常見問題**：由場館在行政端編輯（決策 115），無預設內容
- **問題回報表單**
- 問題類別：預約、合約、付款、App、設施、服務、其他
- 問題回報列表與詳情 (`/profile/issues`, `/profile/issues/new`, `/profile/issues/[id]`)

### 2.4a 健身紀錄 (`/fitness`)
- 目標 (`/fitness/goals`, `/new`, `/[id]`)
- 身體數據 (`/fitness/measurements`, `/new`)
- 訓練紀錄 (`/fitness/workouts`, `/new`, `/[id]`)

### 2.5 認證與授權 (Auth)

#### 登入頁面 (`/login`)
- Email / 密碼登入
- **手機 OTP 驗證碼登入**（`/api/member/otp/send`、`/otp/verify`，含倒數計時）
- **社交登入**（Google、LINE、Apple）：僅限已綁定的既有會員。流程 `/api/member/oauth/:provider/init` → 供應商授權 → `/auth/callback/[provider]` → `/api/member/oauth/:provider/callback`。未綁定的社群帳號會看到「此帳號尚未綁定會員」，導引以 OTP 登入後至 `/profile/security` 綁定（`link-init` → `/api/member/oauth/link`）；不會建立新會員
- 表單驗證與錯誤訊息

#### 認證流程頁面 (`/auth/*`)
| 路徑 | 說明 |
|------|------|
| `/auth/callback/[provider]` | OAuth 社交登入回調 |
| `/auth/complete-profile` | 補填資料（驗證手機 OTP 後送出，需會員登入） |
| `/auth/forgot-password` | 忘記密碼 |
| `/auth/reset-password` | 重設密碼 |

## 3. 共用元件 (Components)

| 元件 | 說明 |
|------|------|
| `AccessibleModal.vue` | 無障礙 Modal 容器 |
| `PhoneChangeCard.vue` / `EmailChangeCard.vue` | 變更手機 / Email（OTP） |
| `GoalCard`、`GoalProgressBar`、`MeasurementChart`、`WorkoutCard`、`ExerciseForm` | 健身紀錄元件 |
| `IssueCard.vue` / `IssueStatusBadge.vue` | 問題回報 |
| `SkeletonLoader.vue` | 載入骨架 |
| `BookingCard.vue` | 預約卡片 |
| `ClassSessionCard.vue` | 課程時段卡片 |
| `ErrorBoundary.vue` | 錯誤邊界處理 |
| `OfflineSyncIndicator.vue` | 離線同步狀態指示器 |
| `PushPermissionBanner.vue` | 推播權限請求橫幅 |
| `ReviewFormModal.vue` | 課程評價表單（Lazy Load） |
| `ReviewList.vue` | 評價列表 |
| `SocialLoginButtons.vue` | 社交登入按鈕組 |
| `ToastContainer.vue` | Toast 通知容器 |
| `WeeklySchedule.vue` | 週課表元件 |

## 4. Composables (狀態管理)

### 認證相關
| Composable | 說明 |
|------------|------|
| `useMemberAuth()` | 會員認證（對外入口） |
| `useAuthSession()` | Session / `GET /api/member/me` |
| `useAuthTokens()` | Token cookie 存取與刷新 |
| `useAuthMethods()` | 密碼、OTP、變更手機/Email |
| `useSocialAuth()` | 社群登入與綁定 |
| `useSessionFetch()` | 帶 `X-Member-Token` 並自動刷新的 fetch |

### 業務功能
`useBookings`、`useClasses`、`useReviews`、`useMemberContracts`（唯讀）、`useMemberProfile`、`usePayments`、`useCheckIns`、`useCheckInQr`、`useWorkouts`、`useGoals`、`useMeasurements`、`useIssues`、`useNotificationPreferences`、`usePushNotifications`

### 工具類
`useApiError`、`useFormValidation`、`useFocusTrap`（無障礙）、`useOfflineSync`、`useToast`、`useTheme`、`useSentry`

## 5. 特色功能

### 5.1 QR Code 入場

會員在櫃台出示個人入場碼，由櫃台人員掃描登記。入場只建立紀錄，需扣堂的課程於點名出席時扣一堂。

- 整合於首頁；QR 內容為後端簽發的 **HMAC 簽章 token**（`GET /api/member/check-in/qr-token`，效期 30 秒、綁定會員與租戶），櫃台掃描時由後端驗證
- 每 25 秒自動刷新（頁面可見時），含倒數；token 過期即清除；離線顯示提示（不快取）
- 手動刷新、剩餘時間警告、無障礙標籤

### 5.2 離線同步
- **IndexedDB** 寫入請求佇列（見 PWA 功能）
- Service Worker 預快取與更新檢查
- 離線狀態指示器
- 網路恢復自動同步

### 5.3 課程評價系統
- 課後評價資格檢查
- 星級評分
- 文字評論
- 評價列表顯示

### 5.4 無障礙支援
- ARIA 標籤
- 焦點陷阱（Modal）
- 螢幕閱讀器支援
- 鍵盤導航

## 6. 目錄結構
```
apps/member-app/app/
├── assets/             # CSS 與靜態資源
├── components/         # Mobile UI 元件
├── composables/        # 邏輯複用
├── layouts/default.vue # Mobile 佈局（含底部導航欄）
├── middleware/auth.ts  # 認證守衛
├── pages/              # index、login、bookings、contracts、auth/、fitness/、profile/
├── plugins/            # offline-sync.client.ts、sentry.client.ts、theme.client.ts
├── schemas/            # Zod 驗證 Schema
├── types/
└── utils/
```

## 7. 安全性設定

`nuxt.config.ts` 的 `routeRules` 設定安全標頭：Content-Security-Policy (CSP)、X-Frame-Options (DENY)、X-Content-Type-Options (nosniff)、Referrer-Policy (strict-origin-when-cross-origin)。
