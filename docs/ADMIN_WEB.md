# Admin Web Dashboard (apps/admin-web) Documentation

**上次更新時間:** 2026-12-09
**狀態:** 核心營運流程已實作，持續修正與驗收。介面採用 Soft Precision 設計系統。

## 1. 專案概述
`admin-web` 是 Gym Nexus 系統的核心管理後台，專為健身房管理者、教練及櫃檯人員設計。採用 **Nuxt 4** 框架構建，支援多門店 (Multi-Store/Chain) 架構與 SaaS 租戶管理。

### 技術棧
- **Framework:** Nuxt 4.2 (Vue 3.5, Vite)
- **Language:** TypeScript (Strict Mode)
- **State Management:** Composables + `useState`（無 Pinia / stores）
- **Styling:** 純 CSS（Vue SFC `<style scoped>`）+ 設計 token（CSS custom properties，`packages/ui/assets/css/main.css`，admin-web 保留一份相同副本）；未安裝 Tailwind / Shadcn。設計規範見 `docs/UIUX-DESIGN-SYSTEM.md`
- **API Client:** 自有 composables（`core/useApi`、`core/useFetch`、`useAuthV2` 內的 `fetch`）呼叫 Hono.js 後端（`runtimeConfig.public.apiBaseUrl`，預設 `http://localhost:8056`）
- **Validation:** Zod
- **圖表 / QR:** Chart.js、jsQR
- **Workspace 套件:** `@gym-nexus/shared`；共用樣式與元件來自 `packages/ui`
- **Error Monitoring:** Sentry（`@sentry/vue`，client plugin）
- **PWA:** @vite-pwa/nuxt

### 認證流程
- **Staff 認證：** 後端員工 session cookie（`gym_session`），所有請求 `credentials: 'include'`，不使用 JWT。
- `useAuth()` 即 `useAuthV2`：`POST /api/auth/login`、`GET /api/auth/me`、`POST /api/auth/refresh`（`/me` 失敗時嘗試刷新後重試）、`POST /api/auth/logout`、`POST /api/auth/change-password`。
- `middleware/auth.ts`：僅在 client 執行；`/login` 直接放行，其餘路由先用 `utils/session-storage.ts`（localStorage 備份，24 小時 TTL）還原使用者，再背景呼叫 `checkAuth()`，未通過則導向 `/login`。SSR 階段不驗證。
- `usePermissions()` 讀取 `/api/auth/me/permissions` 的有效權限；`useTenant()` 提供租戶資訊。
- CSRF 與 Cookie 機制詳見 `docs/SECURITY.md`。

## 2. 核心功能模組 (Core Modules)

### 2.1 儀表板 (Dashboard)
- **路徑:** `/`
- **功能:** 顯示關鍵營運指標 (KPIs)，如今日入場人數、新簽合約、待處理事項。

### 2.2 CRM 客戶關係管理

#### 會員管理 (`/members`)
- 可以用姓名、會員編號、電話或電子郵件搜尋。切換「缺電話」可找出電話空白或只有符號的會員，搭配分店、狀態與搜尋一起使用。切換時回到第一頁並清空勾選，匯出也套用相同條件。
- 新增會員 (`/members/new`)
- 會員詳細資料 (`/members/[memberId]`)
- 編輯會員資料 (`/members/[memberId]/edit`)
- 身分證號可填英文字母和數字，最多 20 個字元。系統轉為大寫後加密保存，不提供證號搜尋、查重或匯出。
- 管理員與店長在明細與編輯頁可查看全碼。其他可查看明細的角色只見末四碼，四碼以下全部遮罩。清單不顯示全碼。
- 編輯時若看見遮罩提示，留空會保留原證號，填入新號碼才會取代。可讀全碼的使用者清空原值並儲存後，證號會被移除。
- 地址最多 200 字，內部備註最多 2000 字並保留換行。教練端保留緊急聯絡人，不提供會員地址或內部備註。
- 會員標籤與基本資料

#### 合約管理 (`/contracts`)
- 合約列表與搜尋
- 建立新合約 (`/contracts/new`)
- 合約詳情與電子簽署 (`/contracts/[contractId]`)
- 合約狀態追蹤 (DRAFT, ACTIVE, PAUSED, EXPIRED, TERMINATED)
- 暫停與請假管理（自動延長結束日期）

#### 方案管理 (`/plans`)
- 會籍方案列表
- 新增方案 (`/plans/new`)
- 編輯方案 (`/plans/[planId]/edit`)
- 支援 TIME_BASED（期限制）與 COUNT_BASED（堂數制）

### 2.3 營運與課務 (Operations)

#### 入場簽到 (`/checkin`)
- 會員掃碼/輸入 ID 入場（整合 QR Code 掃描器）
- 顯示入場資格，並區分會員狀態、合約有效性、剩餘堂數與當日入場紀錄
- 身份驗證方式選擇

#### 課程管理 (`/classes`)
- 團課與私教課設定 (`/classes`, `/classes/new`)
- 課程詳情與編輯 (`/classes/[classId]`, `/classes/[classId]/edit`)
- 預約管理 (`/classes/bookings`)
- 課程和場次依上課分店列出在職教練。會員指派教練依會員所屬分店查詢，使用會員檢視權限。
- 管理員和店長可在課程列表查看待處理課程，包含今天起教練已無該店授課資格、尚未點名的團課與教練課。團課可進入課程明細更換教練，教練課可進入教練課管理處理。

### 2.4 人力資源 (HRM)
- **路徑:** `/hr`

#### 員工管理 (`/hr/employees`)
- 員工列表、新增、編輯、詳情頁 (`/hr/employees`, `/hr/employees/new`, `/hr/employees/[employeeId]`, `/hr/employees/[employeeId]/edit`)
- 員工檔案與職位資訊
- 管理員可設定其他分店與可授課資格，在教練明細查看待處理課程。店長可在明細查看其他分店。資料存取範圍仍依主店決定。

#### 職位管理 (`/hr/job-titles`)
- 職位列表、新增、編輯 (`/hr/job-titles`, `/hr/job-titles/new`, `/hr/job-titles/[id]/edit`)
- 權限設定 (`permissions_config`)

#### 出勤管理
- 打卡記錄 (`/hr/attendance`)
- 請假審批 (`/hr/leaves`)
- 補休/調休管理 (`/hr/makeup`)
- HR 排班管理 (`/hr/schedules`)
- HR 報表統計 (`/hr/reports`)

#### 薪資、績效與晉升
- 薪資 (`/hr/payroll`, `/hr/payroll/generate`, `/hr/payroll/export`, `/hr/payroll/[recordId]`)
- 績效考核 (`/hr/performance`, `/hr/performance/new`, `/hr/performance/dashboard`, `/hr/performance/templates`, `/hr/performance/[reviewId]`)
- 晉升 (`/hr/promotions`, `/hr/promotions/new`)

### 2.5 財務與報表 (Finance & BI)

#### 支付管理 (`/payments`)
- 交易記錄查詢
- 新增付款記錄 (`/payments/new`)
- 退款處理

#### BI 報表中心 (`/reports`)
- 報表總覽 (`/reports`)
- 分店績效 (`/reports/branch-performance`)
- 教練績效 (`/reports/coach-performance`)

#### 行銷與名單 (CRM)
- 名單 (Leads)：`/leads`, `/leads/new`, `/leads/[leadId]`, `/leads/analytics`
- 行銷活動：`/marketing/campaigns`（含 `/new`、`/[campaignId]`）
- 優惠券：`/marketing/coupons`（含 `/new`、`/[couponId]`）
- 行銷 ROI 報表：`/marketing/reports/roi`

### 2.6 門店管理 (`/branches`)
- 分店列表與管理
- 新增分店 (`/branches/new`)
- 分店詳情與編輯 (`/branches/[branchId]`, `/branches/[branchId]/edit`)
- 支援 HEADQUARTER / BRANCH 層級

### 2.7 系統設定 (`/settings`)

#### Google 整合 (`/settings/google-integration`)
- Google Sheets 匯出功能
- OAuth 授權回調 (`/settings/google-integration/callback`)

## 3. 進階管理功能 (`/admin`)

主要由 HQ 或系統管理員使用。

- **操作紀錄** (`/admin/audit-logs`)：管理員與店長可查詢授權範圍內的操作。預設最近 30 天，最長 92 天。清單顯示操作對象，可依員工、身分、資料類型、動作與分店篩選；點操作人可篩選其紀錄，開啟明細後可查看該筆資料的所有紀錄。開啟明細時會顯示這次操作能否還原：可以還原時，確認視窗列出送出後會執行的事（例如合約恢復的狀態、需要重新預約的時段）；不能還原時說明原因。送出時須填寫原因。還原會新增紀錄，原紀錄永久保留；兩筆紀錄可互相開啟，並顯示還原原因。
- **使用者管理** (`/admin/users`, `/admin/users/new`, `/admin/users/[userId]`)
- **角色權限** (`/admin/roles`)
- **品牌設定** (`/admin/branding`)
- **系統設定** (`/admin/settings`)
- **API 使用統計** (`/admin/analytics`)：方案狀態；API 請求量與錯誤率尚未開放
- **會員分析** (`/admin/member-analytics`)：成長趨勢、狀態/年齡/合約類型分佈、流失率
- **租戶管理** (`/admin/tenants`, `/admin/tenants/new`, `/admin/tenants/[tenantId]`)：租戶列表與使用情況
- **戰情室** (`/dashboard/war-room`)：即時營運總覽

> SaaS 訂閱與帳單目前沒有前端頁面（`/admin/subscriptions`、`/admin/invoices` 不存在）。

## 4. 共用元件 (Components)

| 元件 | 說明 |
|------|------|
| `ConfirmDialog.vue` | 通用確認對話框 |
| `ToastContainer.vue` | Toast 通知容器 |
| `QrScanner.vue` | QR Code 掃描器（jsQR） |
| `SignaturePad.vue` | 電子簽名元件 |
| `VerificationMethodSelector.vue` | 身份驗證方式選擇器 |
| `NoEmployeeWarning.vue` | 員工資料缺失警告 |
| `PlanForm.vue` | 方案表單 |
| `LaunchScreenPreview.vue` | 啟動畫面預覽 |
| `classes/*` | `ClassForm`、`BookSessionPanel` 等課程元件 |
| `dashboard/*` | `KpiCard`/`KpiGrid`、`RevenueChart`、`CheckinHeatmap`、`ContractAlerts`、`BranchComparison`、`LiveFeed` |

> **注意：** 大部分 UI 元件來自共用套件 `packages/ui` 和 `@gym-nexus/shared`。

## 5. Composables (狀態管理)

使用 Composables 與 `useState` 管理狀態（`app/composables/`）。

### 核心 Composables
| Composable | 說明 |
|------------|------|
| `useAuth()` | 認證與使用者資料（= `useAuthV2`，員工 session cookie） |
| `usePermissions()` | 權限檢查 |
| `useTenant()` | 租戶資訊 |
| `useToast()` / `useConfirm()` / `useTheme()` | Toast、確認對話框、主題 |
| `useFormSubmit()` / `useMemberPicker()` | 表單送出、會員選擇器 |
| `core/useApi()` / `core/useFetch()` | API 請求封裝（去重、重試、快取） |
| `core/useErrorHandler()` | 全域錯誤處理 |
| `core/useFormValidation()` / `core/useZodFormValidation()` | 表單 / Zod 驗證 |

### 業務 Composables
`useMembers`、`useContracts`、`usePlans`、`usePayments`、`useBranches`、`useUsers`、`useEmployees`、`useJobTitles`、`useClasses`、`useClassBookings`、`useCheckin`、`useLeads`、`useCampaigns`、`useCoupons`、`useReports`、`useDashboard`、`useHomeDashboard`、`useCharts`

### HR 專用 Composables (`composables/hr/`)
`useAttendance`、`useLeaveRequests`、`useMakeupRequests`、`useShiftSchedules`、`usePayroll`、`usePerformance`、`useHrAccess`

## 6. 目錄結構
```
apps/admin-web/app/
├── components/         # 元件 (含 admin/、classes/、dashboard/)
├── composables/        # 邏輯複用
│   ├── core/           # useApi、useFetch、錯誤處理、表單驗證
│   └── hr/             # HR 專用 composables
├── constants/          # 常數與權限定義
├── layouts/default.vue # 主佈局（含側邊導航）
├── middleware/auth.ts  # 認證守衛
├── pages/              # 路由頁面（約 76 個）
├── plugins/            # sentry.client.ts、session-rehydration.client.ts
├── types/              # TypeScript 定義
└── utils/              # session-storage、日期、驗證、匯出等工具
```
