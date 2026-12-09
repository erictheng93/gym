# Gym Nexus — Development Progress Assessment (static, read-only)

Date: 2026-12-09 · Repo HEAD `ba7f70b` (main, clean) · Yardstick: `PRD.md` §3 FR-* (44 functional requirements) + §7 AC-001..007, with `docs/product-decisions.md` overriding where it says so.

## 0. Method and confidence

- **Backend inventory**: parsed every `app.route()` mount in `backend/src/app.ts:180-266` and every `.get/.post/.put/.patch/.delete` on the mounted router (multi-line aware; dynamic loop in `hr-requests.ts:161-226` added by hand; `${ID_PARAM}` expanded). Result: **330 endpoints**. Scratch: `progress/be2.txt`.
- **Frontend → backend**: extracted every `/api/...` literal, every `apiFetch('/x')` (shared `useFetch` prefixes `/api`, `packages/shared/composables/useFetch.ts:46`), and every `readItems/readItem/createItem/updateItem` collection call in each app, with HTTP method, and matched them against the backend list. Scratch: `progress/fe_*.txt`.
  - admin-web 251 call sites, member-app 75, coach-app 37 resolve to an existing route with the right method. **Every remaining "no match" was a code comment or a `nuxt.config` string** except one deliberate non-call (`/api/ip`, a comment in `hr/attendance.vue:110`). **No BROKEN-BY-INSPECTION endpoint (wrong path/method) was found in any app.** Request-body field names were spot-checked (payments create `usePayments.ts:197-206` ↔ `payments.ts:137-147`, member gender mapping `schemas/member.schema.ts:130-137`) but not exhaustively.
- **Reverse map** (backend endpoints referenced by no frontend): `progress/rev.txt`, hand-cleaned for dynamic templates.
- **Pages**: 76 admin + 28 member + 14 coach. Per-page metrics (composables, loading/error/empty markers, TODO/placeholder strings, dead links) in `progress/pages_*.json`. Pages I opened and judged are marked DONE / PARTIAL / STUB with a cite. **"DONE (inferred)" means: every API call it makes resolves to a real route and it has loading/empty handling, but I did not read the page line-by-line** — treat it as "probably works, verify in QA".
- **VERIFIED** = I opened both caller and route (or the absence of any writer). **INFERRED** = pattern/metric based.

## 1. Headline findings (cross-app)

| # | Finding | Evidence | Kind |
|---|---|---|---|
| A1 | **Class sessions can never be created in production.** Bookings (admin counter, member app, coach app) all run on `class_sessions`; the only `insert(classSessions)` in the codebase is the demo seed. `POST /api/classes/schedules` stores a weekly pattern but nothing expands it (no cron, no route). The admin class page admits it: "依排程自動產生場次…尚未提供". | `backend/src/db/seed-demo.ts:238` (sole insert); `grep` of `routes/ services/ cron/` finds only updates (`services/booking.ts:240,332`, `routes/coach-classes.ts:500`); cron list `backend/src/cron/index.ts:45-49`; `frontend/apps/admin-web/app/pages/classes/[classId]/index.vue:220-221` | VERIFIED |
| A2 | **Coach↔member assignments (primary/secondary coach) can never be created.** Coach app "學員" reads only `coach_member_assignments`; no route inserts/updates it. | `backend/src/routes/coach-students.ts:186-224`; sole writer `backend/src/db/seed-demo.ts:491`; table `db/schema.ts:1315-1329` | VERIFIED |
| A3 | **Branch-level data isolation (FR-ORG-003 / AC-001) is absent.** Lists are scoped to the tenant only; branch comes from a client-chosen header/query. | `routes/members.ts:142-160` (tenant branch IDs only); `middleware/tenant-context.ts:17` (`X-Branch-Id` from client) | VERIFIED (members); INFERRED for other lists |
| A4 | **Configurable permissions are cosmetic.** `job_titles.permissions_config` / `employees.custom_permissions` are editable in admin and returned by `/api/auth/me/permissions`, but no backend middleware reads them (only fixed `requireRole(...)` on the enum `super_admin/admin/manager/coach/staff`), and `usePermissions()` has zero callers in admin-web. | `routes/auth.ts:296-299` (only reader); `db/schema.ts:47`; grep `usePermissions()` → no `.vue` consumer | VERIFIED |
| A5 | **Marketing never sends anything.** Campaigns are records; no dispatch code; `targetAudience` is free text; segment values in the UI (`CHAMPIONS`) don't match RFM cron tags (`CHAMPION`). Booking reminders 24h/2h have LINE/SMS templates but no caller. | `routes/campaigns.ts:23,55` (only uses); `admin-web/app/pages/marketing/campaigns/new.vue:13` vs `backend/src/cron/rfm.ts:206`; `services/line.ts:56-57,328`, `services/sms.ts:62-63` with no caller outside services | VERIFIED |
| A6 | **Online payment is not wired.** `services/payment.ts:199 createPayment` (Stripe/ECPay/LINE Pay) has no route caller; only webhooks exist. PRD Phase 6 "第三方服務整合 ✅" is backend-library only. | grep `createPayment(` → none outside `services/payment.ts`; webhooks `routes/payment-webhooks.ts:37,127,252` | VERIFIED |
| A7 | Docs over-claim. `docs/ADMIN_WEB.md:4` and `docs/MEMBER_APP.md:4` say "Production Ready"; `ADMIN_WEB.md` lists a member "時間軸 (Timeline)" that does not exist on the member page; PRD §6 ticks Phases 1-5 all ✅ (e.g. "主副教練機制", "推播/EDM 整合") which A2/A5 contradict. | see A2, A5; `admin-web/app/pages/members/[memberId]/index.vue:202-260` | VERIFIED |

Code quality signals: `mockApi` lives in `admin-web/app/composables/test-utils.ts:11` (imports `vitest`), which Nuxt auto-scans as a composables dir, but **no production file references it** (only `*.test.ts`) — not reachable in production; hygiene issue only. No TODO/FIXME/HACK markers in any app. Simplified-Chinese characters appear only in comments (UI strings are Traditional Chinese throughout). `alert()` used for validation/errors in `hr/makeup.vue:199-213`, `hr/leaves.vue:215`, `hr/attendance.vue:199,225`. `console.log` 3 (admin), 1 each (member/coach, in doc comments). `as any` 12/5/1.

---

## 2. admin-web (staff back office) — 76 pages

**Requirement completion (36 PRD FRs assigned): 5 Done, 26 Partial, 5 Missing.** Page status: 6 DONE (read), 48 DONE (inferred), 20 PARTIAL, 2 STUB, 0 BROKEN.

### Cross-cutting
- **Auth guard**: all 76 pages declare `middleware: 'auth'` (74 as `'auth'`, 1 as `['auth']`, login also; `/login` short-circuited at `middleware/auth.ts:5`). Guard is client-only and trusts a localStorage session snapshot first, validating in the background (`middleware/auth.ts:10-30`) — a stale snapshot renders protected pages briefly before redirect. Backend enforces auth independently.
- **Role gating in UI**: only the 租戶管理 nav item is role-filtered (`layouts/default.vue:208-210`, super_admin). Every other nav entry (薪資, 系統管理, 角色權限…) is visible to every staff role; HR pages self-gate via `useHrAccess` and a few pages check role, the rest rely on backend 403s. `usePermissions()` is never called (A4).
- **Branch switching**: no global branch switcher; per-page branch filters only (`checkin`, `classes`, `contracts`, `war-room`, `hr/*`).
- **Dead navigation**: on viewports ≤1024 px the parent items "行銷管理" and "系統管理" navigate to `/marketing` and `/admin` (`layouts/default.vue:102,127` + `onParentClick` `:238-241`) — **neither page exists → 404**. VERIFIED. Also `href="/docs/LOOKER_STUDIO_SETUP.md"` (`pages/settings/google-integration/index.vue:154`) is not served by the app.
- **Orphan pages** (no nav entry; reachable only via in-page links or URL): `/dashboard/war-room`, `/admin/member-analytics`, `/leads/analytics`, `/marketing/reports/roi`, `/reports/branch-performance`, `/reports/coach-performance`, `/classes/bookings`, `/settings/google-integration`. INFERRED from `layouts/default.vue:20-140`; QA should confirm discoverability.
- **Tailwind (not installed)**: `app/error.vue:74-146` is written entirely in Tailwind utilities (`min-h-screen flex items-center … dark:bg-gray-900 …`) with **no `<style>` block** and uses `<Icon>` although no icon module is installed (`nuxt.config.ts:51` modules = `@vite-pwa/nuxt`, `@nuxt/eslint`) → **the 404/500 error page renders unstyled with missing icons**. VERIFIED by inspection. Minor: `pages/plans/index.vue:186` `text-center`.
- **Camera blocked**: `nuxt.config.ts:122` sends `Permissions-Policy: camera=()` for `/**`, while `/checkin` calls `getUserMedia` (`pages/checkin/index.vue:375`) and `components/QrScanner.vue:65` — camera QR scanning should fail with NotAllowedError. Needs live confirmation.
- **PWA**: `@vite-pwa/nuxt` configured (`nuxt.config.ts:182`); not an offline-first app.

### Gaps (by module)
- **CRM** — members list only filters search/branch/status (`backend/src/routes/members.ts:122-130`); no coach/month/contract-state/date filters, no prepaid/used financial columns; no UI to set or transfer the responsible coach/sales person (member form has no such field; detail shows "已指派" only, `members/[memberId]/index.vue:221`); no health fields in schema (`db/schema.ts:200-226`); member detail has no timeline/payments/class history.
- **Contracts** — lifecycle fully wired (VERIFIED `composables/useContracts.ts:327-382` ↔ `routes/contracts.ts:442-1339`, logs shown `contracts/[contractId].vue:608`). Missing: PDF download (`/api/pdf/contracts/:id/pdf`, `routes/pdf.ts:20`, never linked; `contracts.contract_pdf` never written — only selected at `contracts.ts:37`). Expiry reminders at 7/3/1 days, not PRD 30/14/7 (`cron/contract-expiry.ts:57`).
- **Classes** — see A1; classes and weekly schedules can be created, schedules cannot be edited/deleted, sessions never generated. No admin UI for lesson plans/teaching materials (PRD lets managers view them).
- **Finance** — payments list/create/refund + summary + CSV wired. No AR report (no `PARTIAL` filter anywhere; `PAYMENT_STATUS` exists `db/schema.ts:34`), no execution(認列)/refund/profit reports; "熱門方案" card 尚未開放 (`reports/index.vue:350-358`).
- **HR** — employees, job titles, attendance, leaves (+balances, approval logs), makeup punches, shifts, payroll (generate/approve/pay/export), performance reviews/templates, promotions all wired. Missing: IP/GPS anti-fraud (backend `attendances.ts:234-283` accepts neither; client may also supply arbitrary `check_in`), overtime requests, Google Calendar sync, labour contracts/training/certificates; payroll generation = base salary only (`routes/hr-payroll.ts:378-392`).
- **Marketing** — leads CRUD/activities/convert/stats, coupons CRUD/validate/use, campaigns CRUD + ROI wired. Missing: auto-assignment, UTM/web-form intake, dispatch of push/SMS/EDM (A5), check-in rewards, asset library (`/api/files*` unused).
- **Admin/system** — `/admin/settings` save is simulated (`pages/admin/settings/index.vue:83`); `/admin/roles` is a hardcoded matrix with fake user counts (`pages/admin/roles/index.vue:57`); member issue reports have **no staff UI at all** and the backend has no staff list endpoint (only `PATCH /api/issue-reports/:id`, `routes/issue-reports.ts:22`, uncalled); staff notification center absent (`/api/notifications*` unused).


### Page inventory (76 pages)

| Route | File lines | Main composables | L/E/Empty | Status | Evidence / gap |
|---|---|---|---|---|---|
| `/admin/analytics` | 410 | useAuth, useTenant | LE0 | **PARTIAL** | Quota cards real (`useTenant` → `/api/tenant`, `/api/tenant/quota`); "API 使用統計" shows 尚未開放 (`:193-206`); "升級方案" button has no handler (`:182`). |
| `/admin/branding` | 350 |  | LE- | **DONE** | GET `/api/tenant/settings/branding` (`branding.vue:54` → `tenant.ts:300`), PATCH `/api/tenant/settings` (`:99` → `tenant.ts:222`). VERIFIED. |
| `/admin/member-analytics` | 914 | useCharts | LE0 | **DONE** | `/api/admin/analytics/*` (war-room.ts:811-895). 8× `as any`. |
| `/admin/roles` | 315 |  | --0 | **STUB** | Roles/permission matrix + `userCount` hardcoded (`pages/admin/roles/index.vue:57`), no API calls, read-only; does not reflect `job_titles.permissions_config`. |
| `/admin/settings` | 271 |  | -E- | **STUB** | Save is a 1 s `setTimeout` then success toast; no API (`pages/admin/settings/index.vue:83`). All values hardcoded refs. |
| `/admin/tenants/[tenantId]` | 545 |  | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/admin/tenants` | 378 |  | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/admin/tenants/new` | 361 | useAuth | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/admin/users/[userId]` | 384 | useUsers | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/admin/users` | 421 | useUsers | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/admin/users/new` | 209 | useUsers | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/branches/[branchId]/edit` | 268 | useBranches | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/branches/[branchId]` | 339 | useBranches | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/branches` | 174 | useBranches | L-0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/branches/new` | 220 | useBranches, useFormSubmit | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/checkin` | 1655 | useAttendance, useAuth, useBranches, useCheckin | LE0 | **PARTIAL** | Manual/ID check-in wired to `/api/check-ins`; camera QR uses `getUserMedia` (`checkin/index.vue:375`) but app sends `Permissions-Policy: camera=()` (`admin-web/nuxt.config.ts:122`) → camera scanning very likely blocked. Face/fingerprint "即將推出" (`components/VerificationMethodSelector.vue:50-56,96`). |
| `/classes/[classId]/edit` | 73 | useClasses | LE0 | **PARTIAL** | Edits class (PATCH `/api/classes/:id`); schedules cannot be edited/deleted (no route). |
| `/classes/[classId]` | 362 | useClasses | LE0 | **PARTIAL** | Shows schedules; page itself states session auto-generation and schedule edit/delete 尚未開放 (`pages/classes/[classId]/index.vue:220-221`). No backend code creates `class_sessions` (only `db/seed-demo.ts:238`). |
| `/classes/bookings` | 357 | useClassBookings | LE0 | **PARTIAL** | UI + `/api/bookings*` wired (VERIFIED), but only works on seeded sessions (see blocker A1). |
| `/classes` | 262 | useBranches, useClasses | L-0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/classes/new` | 38 | useClasses | -E- | **PARTIAL** | Creates class + weekly schedule (POST `/api/classes`, `/api/classes/schedules`) but no sessions are ever generated → nothing bookable on a fresh tenant. |
| `/contracts/[contractId]` | 1738 | useAuth, useContracts, useMembers, usePayments | LE0 | **PARTIAL** | Activate/sign/pause/resume/extend/cancel+refund/transfer/renew all wired (VERIFIED `useContracts.ts:327-382` ↔ `contracts.ts:442-1339`); logs shown; no PDF download although `/api/pdf/contracts/:id/pdf` exists (`pdf.ts:20`). |
| `/contracts` | 431 | useBranches, useContracts | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/contracts/new` | 838 | useBranches, useContracts, useMemberPicker, usePlans | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/dashboard/war-room` | 386 | useAuth, useBranches, useDashboard | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/attendance` | 860 | useAttendance, useAuth, useBranches | LE0 | **PARTIAL** | Clock in/out works (`/api/attendances`); IP capture skipped by design comment (`hr/attendance.vue:108-111`); backend POST ignores IP/GPS (`attendances.ts:234-283`). Errors via `alert()` (`:199,:225`). |
| `/hr/employees/[employeeId]/edit` | 527 | useAuth, useBranches, useEmployees, useJobTitles | LE0 | **PARTIAL** | Edits employee incl. `customPermissions` checkboxes, which nothing enforces (backend uses fixed `requireRole`; `usePermissions()` has zero callers). |
| `/hr/employees/[employeeId]` | 252 | useEmployees | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/employees` | 286 | useBranches, useEmployees, useJobTitles | L-0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/employees/new` | 223 | useBranches, useEmployees, useJobTitles | -E- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr` | 514 | useAttendance, useAuth, useBranches, useLeaveRequests | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/job-titles/[id]/edit` | 513 | useAuth, useJobTitles | LE0 | **PARTIAL** | Same as above. |
| `/hr/job-titles` | 380 | useJobTitles | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/job-titles/new` | 471 | useAuth, useJobTitles | LE0 | **PARTIAL** | Permission checkboxes saved to `permissions_config` but never enforced (see ORG-002). |
| `/hr/leaves` | 1680 | useAuth, useLeaveRequests | LE0 | **DONE** | `leave_requests` / `leave_balances` / approval logs wired (hr-requests.ts:88-228). Validation via `alert()` (`:215`). No overtime request. |
| `/hr/makeup` | 1440 | useAuth, useMakeupRequests | LE0 | **DONE** | `makeup_requests` CRUD/approve wired (hr-requests.ts:122-218). Validation via `alert()` (`:199-213`). |
| `/hr/payroll/[recordId]` | 361 | useHrAccess, usePayroll | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/payroll/export` | 240 | useBranches, useHrAccess, usePayroll | -E0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/payroll/generate` | 389 | useBranches, useEmployees, useFormSubmit, useHrAccess | -E0 | **PARTIAL** | POST `/api/payroll/generate` only copies base salary (`hr-payroll.ts:378-392`); commission/class bonus/leave deductions are manual edits. |
| `/hr/payroll` | 373 | useBranches, useFetch, useHrAccess, usePayroll | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/performance/[reviewId]` | 443 | useHrAccess, usePerformance | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/performance/dashboard` | 190 | useHrAccess, usePerformance | L-0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/performance` | 260 | useAuth, useHrAccess, usePerformance | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/performance/new` | 308 | useEmployees, useHrAccess, usePerformance | -E0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/performance/templates` | 315 | useHrAccess, usePerformance | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/promotions` | 224 | useBranches, useHrAccess, useJobTitles, usePayroll | L-0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/promotions/new` | 340 | useBranches, useEmployees, useHrAccess, useJobTitles | -E0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/reports` | 768 | useAttendance, useBranches | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/hr/schedules` | 1453 | useBranches, useShiftSchedules | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/` | 260 | useAuth, useHomeDashboard, useTenant | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/leads/[leadId]` | 867 | useEmployees, useLeads | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/leads/analytics` | 161 | useBranches, useLeads | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/leads` | 488 | useBranches, useEmployees, useLeads | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/leads/new` | 233 | useBranches, useEmployees, useFormSubmit, useLeads | -E0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/login` | 239 | useAuth | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/marketing/campaigns/[campaignId]` | 541 | useCampaigns | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/marketing/campaigns` | 282 | useCampaigns | L-0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/marketing/campaigns/new` | 353 | useBranches, useCampaigns | -E- | **PARTIAL** | Saves a campaign record only; segment values `CHAMPIONS` (`campaigns/new.vue:13`) ≠ RFM cron `CHAMPION` (`cron/rfm.ts:206`); `targetAudience` is free text never used to send anything. |
| `/marketing/coupons/[couponId]` | 308 | useCoupons, usePlans | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/marketing/coupons` | 218 | useCoupons | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/marketing/coupons/new` | 352 | useCoupons, useFormSubmit, usePlans | -E- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/marketing/reports/roi` | 225 | useBranches, useFetch | LE0 | **DONE** | `/api/campaigns/roi-report` (campaigns.ts:149). "尚未開放" only rendered on fetch failure (`roi.vue:137`). |
| `/members/[memberId]/edit` | 276 | useBranches, useFormSubmit, useMembers | LE- | **PARTIAL** | Same as new; cannot reassign coach (FR-MEM-001 transfer). |
| `/members/[memberId]` | 847 | useBranches, useContracts, useMembers | LE0 | **PARTIAL** | Contact/personal info + contract history only; no timeline, payments, class or check-in history; sales person shown as "已指派" only (`members/[memberId]/index.vue:221`). |
| `/members` | 849 | useBranches, useMembers | LE0 | **PARTIAL** | Search/branch/status filters only (backend `members.ts:122-130`); no coach/month/contract-status/date filters, no prepaid/used financial columns (FR-MEM-001); CSV export wired. |
| `/members/new` | 276 | useBranches, useFormSubmit, useMembers, useTenant | LE0 | **PARTIAL** | No sales person/coach field, no health fields (schema has none: `db/schema.ts:200-226`). |
| `/payments` | 405 | useBranches, usePayments | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/payments/new` | 357 | useBranches, useMemberPicker, usePayments | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/plans/[planId]/edit` | 149 | usePlans | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/plans` | 240 | usePlans | LE0 | **DONE** | CRUD wired; one stray Tailwind `text-center` (`plans/index.vue:186`). |
| `/plans/new` | 101 | useFormSubmit, usePlans | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/reports/branch-performance` | 286 | useBranches, useReports | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/reports/coach-performance` | 595 | useBranches, useReports | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/reports` | 399 | useBranches, useReports | L-0 | **PARTIAL** | Revenue/growth/expiry/activity + CSV/XLSX export wired; "熱門方案" card is 尚未開放 (`pages/reports/index.vue:350-358`). No execution/refund/AR/profit reports. |
| `/settings/google-integration/callback` | 164 |  | LE- | **PARTIAL** | OAuth callback for the above; not verifiable statically. |
| `/settings/google-integration` | 327 | useGoogleSheets | LE- | **PARTIAL** | Client-side Google OAuth + Sheets export (`utils/googleSheets.ts`); disabled unless `NUXT_PUBLIC_GOOGLE_CLIENT_ID` set (`index.vue:184`); dead link `/docs/LOOKER_STUDIO_SETUP.md` (`:154`). |


L/E/0 = page source contains loading / error / empty-state markers (heuristic). "DONE (inferred)" defined in §0.

### Top blockers to production-ready (admin-web)
1. A1 — no session generation → counter booking, attendance, coach/member booking flows cannot run on a real tenant.
2. A3/A4 — no branch-level isolation and the permission matrix UI has no effect; PRD AC-001 fails.
3. No way to assign a member's coach/sales person or primary/secondary coach (A2) → coach app empty; FR-MEM-001 transfer missing.
4. Member issue reports have no staff inbox/workflow (FR-APP-006 dead-ends).
5. Stub/simulated admin screens (`/admin/settings`, `/admin/roles`) and broken narrow-viewport nav (`/marketing`, `/admin` 404) plus unstyled Tailwind error page — visible to every operator.
(Next: AR/execution reports, contract PDF, payroll commission, attendance IP/GPS, camera Permissions-Policy.)

---

## 3. member-app (member PWA) — 28 pages

**Requirement completion (8 PRD FRs assigned): 2 Done, 6 Partial, 0 Missing** (pause/resume self-service is intentionally excluded by `docs/product-decisions.md` #1 and not counted against it). Page status: 20 DONE (inferred), 7 PARTIAL, 1 STUB, 0 BROKEN.

### Cross-cutting
- **Auth guard**: 22 pages `middleware: 'auth'`; 5 auth pages opt out with `middleware: []` (forgot/reset password, complete-profile, OAuth callbacks); `login.vue` has none (public). Consistent with `docs/MEMBER_APP.md`.
- **PWA/offline**: `@vite-pwa/nuxt` (`member-app/nuxt.config.ts:40,136-205`), `/api/*` NetworkOnly, `importScripts: ['/push-events.js']` (`public/push-events.js` exists), `navigateFallback: '/'`. IndexedDB queue via shared `useOfflineSyncCore`; member uses it for booking cancel (`composables/useBookings.ts:140` `queueCancelBooking`) and read caches (`useClasses.ts:155`, `useIssues.ts:116`, `useAuthSession.ts:104`); cleared on logout (`useSessionFetch.ts:7`). Only cancellation is queued; booking creation is online-only.
- **Tailwind**: none found. **i18n**: Traditional Chinese throughout (simplified chars only in comments).
- **Permissions-Policy** `camera=(), geolocation=()` (`nuxt.config.ts:230,259`) — fine, the member app only *displays* a QR.

### Gaps
- Bookings/schedule/history UI is complete and correctly wired (`/api/member/classes/sessions`, `/api/member/bookings`, reviews) **but has no data source on a real tenant (A1)**.
- No plan catalog / purchase (FR-APP-002 "可購買的方案"); no `/api/member/plans` route and online payment not wired (A6).
- Contracts page: no PDF (FR-APP-002 電子合約), no coach info (FR-APP-003 主/副教練).
- No private-coach booking by coach availability (FR-APP-003) — only group sessions; no availability endpoint exists.
- Issue reports: create/list/detail/update work member-side, but staff can never progress the status (no staff list endpoint; `PATCH /api/issue-reports/:id` uncalled) → "處理中/已解決" never appears.
- Notification prefs include booking reminders that nothing sends (A5). Notification history is fetched but mark-read/unread-count endpoints are unused (`member-notifications.ts:413-473`).
- OTP-only members cannot create a first password in-app (`/api/member/auth/has-password`, `/set-password` unused, `member-auth.ts:393,419`); security page only offers change-password.
- `/profile/support` hardcodes placeholder contact details (`pages/profile/support.vue:14-32`: 02-1234-5678, `@gymnexus`, support@gymnexus.com) — not tenant data.
- Renewal reminders: 7/3/1 days only (`backend/src/cron/contract-expiry.ts:57`).


### Page inventory (28 pages)

| Route | File lines | Main composables | L/E/Empty | Status | Evidence / gap |
|---|---|---|---|---|---|
| `/auth/callback/[provider]` | 259 | useMemberAuth, useSocialAuth | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/auth/callback` | 138 | useMemberAuth | -E- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/auth/complete-profile` | 414 | useMemberAuth | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/auth/forgot-password` | 156 | useMemberAuth | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/auth/reset-password` | 239 | useMemberAuth | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/bookings` | 460 | useBookings, useClasses, useMemberAuth, useReviews | LE0 | **PARTIAL** | Schedule/book/cancel/waitlist/reviews wired (`/api/member/classes/sessions`, `/api/member/bookings`) but sessions only exist in demo seed (blocker A1). Offline cancel queue present. |
| `/contracts` | 169 | useApiError, useMemberContracts | LE0 | **PARTIAL** | Lists contracts with dates/counts (`member-contracts.ts:29`); no plan catalog, no PDF, no coach info; pause/resume intentionally "請洽櫃檯" (decision #1, `contracts.vue:95,119`). |
| `/fitness/goals/[id]` | 533 | useGoals | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/fitness/goals` | 184 | useGoals | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/fitness/goals/new` | 309 | useGoals | -E0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/fitness` | 468 | useGoals, useMeasurements, useMemberAuth, useSessionFetch | L-0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/fitness/measurements` | 183 | useMeasurements | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/fitness/measurements/new` | 141 | useMeasurements | -E- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/fitness/workouts/[id]` | 225 | useWorkouts | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/fitness/workouts` | 143 | useWorkouts | L-0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/fitness/workouts/new` | 207 | useWorkouts | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/` | 480 | useCheckInQr, useMemberAuth, useMemberContracts, useSessionFetch | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/login` | 526 | useMemberAuth, useSocialAuth | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/profile/checkins/[id]` | 258 | useCheckIns, useMemberAuth | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/profile/checkins` | 192 | useApiError, useCheckIns | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/profile` | 720 | useApiError, useMemberAuth, useMemberProfile, useOfflineSync | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/profile/issues/[id]` | 249 | useIssues | LE- | **PARTIAL** | As above. |
| `/profile/issues` | 85 | useIssues | L-0 | **PARTIAL** | Member can list/create; staff side has no list endpoint and PATCH `/api/issue-reports/:id` (issue-reports.ts:22) is never called → status never advances. |
| `/profile/issues/new` | 163 | useIssues | -E- | **PARTIAL** | As above. |
| `/profile/notifications` | 607 | useNotificationPreferences, usePushNotifications | LE0 | **PARTIAL** | Prefs + web-push subscribe wired; "booking reminder" toggle has no sender (no caller of `booking_reminder_24h/2h`, only templates in `services/line.ts:56`, `services/sms.ts:62`). |
| `/profile/payments` | 191 | useApiError, usePayments | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/profile/security` | 578 | useMemberAuth, useSessionFetch, useSocialAuth | LE0 | **PARTIAL** | Change password + social unlink wired; OTP-only members cannot set a first password (`/api/member/auth/has-password`, `/set-password` unused). |
| `/profile/support` | 411 | useIssues, useMemberAuth | -E- | **STUB** | Contact phone/LINE/email are hardcoded placeholders (`profile/support.vue:14-32`: 02-1234-5678, @gymnexus); report form itself posts to `/api/member/issues`. |


L/E/0 = page source contains loading / error / empty-state markers (heuristic). "DONE (inferred)" defined in §0.

### Top blockers (member-app)
1. A1 — nothing bookable in production; the app's core loop (book → attend → review) cannot start.
2. No plan catalog / online purchase / contract PDF (FR-APP-002) despite decision #5a assuming online purchase exists.
3. Issue-report status is a dead end (no staff side).
4. Booking reminders (FR-CLASS-001, toggle shown in app) never sent; renewal reminder cadence differs from PRD.
5. Placeholder support contacts; first-password gap for OTP members.

---

## 4. coach-app (coach mobile app) — 14 pages

**Requirement completion (7 PRD FRs assigned): 1 Done, 4 Partial, 2 Missing.** Page status: 9 DONE (inferred), 5 PARTIAL, 0 STUB, 0 BROKEN.

### Cross-cutting
- **Auth guard**: 13/13 protected pages `middleware: 'auth'`; `login.vue` public. JWT via `X-Coach-Token` (`composables/useCoachTokens.ts`).
- **Offline**: attendance queue (`composables/useOfflineSync.ts:16-29`, used by `pages/classes/[id].vue:177,232`); PWA configured (`coach-app/nuxt.config.ts:125-192`).
- **Tailwind**: root wrapper `app/app.vue:47` uses `min-h-screen bg-gray-50 dark:bg-gray-900 transition-colors duration-300` with no matching CSS (only an empty global `<style>` at `:58`) — cosmetic (no page background / dark-mode switch from that element). VERIFIED.
- **Unsurfaced**: change-password exists in `composables/useCoachAuth.ts:126-177` but no page uses it; `/api/coach/schedule/today`, `/api/coach/auth/me` unused.

### Gaps
- **Students list is empty in production (A2)** — assignments only come from the seed. No health/injury data exists to show (FR-CLASS-004).
- **Classes/schedule depend on sessions (A1).**
- **Execution records (FR-CLASS-003)**: page sends only `{attended, notes}` (`pages/classes/[id].vue:225-226`); the structured `class_record` (warm-up/main/cool-down/condition/next plan) that the backend persists (`backend/src/routes/coach-classes.ts:418-436`) and the composable types (`composables/useCoachClasses.ts:236`) is never filled → **no `class_records` rows are created from the UI**, and the student "history" view (`coach-students.ts:409`) stays empty. No member feedback/satisfaction, no delete-with-manager-approval.
- **Coach-initiated booking/scheduling (FR-CLASS-001 "教練端排課")**: no endpoint or UI (coach routes: list/detail/attendance/cancel only).
- **Clock-in (FR-HR-002 for COACH)**: not in coach app.
- Library + lesson plans (FR-CLASS-005) are the most complete area: CRUD, categories, muscle groups, equipment, search, templates, copy all wired.


### Page inventory (14 pages)

| Route | File lines | Main composables | L/E/Empty | Status | Evidence / gap |
|---|---|---|---|---|---|
| `/classes/[id]` | 310 | useCoachClasses, useOfflineSync | LE0 | **PARTIAL** | Attendance + cancel wired with offline queue; sends only `{attended, notes}` (`classes/[id].vue:225-226`) — structured `class_record` supported by backend (`coach-classes.ts:418-436`) and composable (`useCoachClasses.ts:236`) is never filled → no execution record rows created from UI. |
| `/classes` | 267 | useCoachClasses | LE0 | **PARTIAL** | Wired to `/api/coach/classes`; empty on any tenant without seeded sessions (A1). |
| `/` | 279 | useCoachAuth, useSessionFetch | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/lessons/[id]` | 328 | useLessonPlans | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/lessons` | 226 | useLessonPlans | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/lessons/new` | 181 | useLessonPlans | -E- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/library/[id]/edit` | 248 | useTeachingMaterials | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/library/[id]` | 208 | useTeachingMaterials | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/library` | 242 | useTeachingMaterials | LE0 | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/library/new` | 216 | useTeachingMaterials | -E- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/login` | 246 | useCoachAuth | LE- | **DONE (inferred)** | Composable calls resolve to existing routes (extractor); not individually read. |
| `/schedule` | 313 | useCoachClasses | LE0 | **PARTIAL** | `/api/coach/schedule`; same session dependency. |
| `/students/[id]` | 448 | useStudents | LE0 | **PARTIAL** | Detail + notes CRUD wired; no health/injury data (not in schema); depends on assignments. |
| `/students` | 213 | useStudents | L-0 | **PARTIAL** | `/api/coach/students` reads `coach_member_assignments` (`coach-students.ts:186-224`), which no API writes (only `seed-demo.ts:491`) → empty in production. |

L/E/0 = page source contains loading / error / empty-state markers (heuristic). "DONE (inferred)" defined in §0.

### Top blockers (coach-app)
1. A2 — no assignments → "我的學員" empty for every real coach.
2. A1 — no sessions → classes/schedule/attendance empty.
3. Execution record form missing (only a notes textarea) → FR-CLASS-003/004 history never populated.
4. No coach-side booking and no clock-in.
5. No change-password / profile screen despite backend + composable support.

---

## 5. Requirement traceability matrix

Status: Done / Partial / Missing / NV (not verifiable statically). V = VERIFIED (caller+route opened), I = INFERRED.

| Req | App | Status | Evidence (file:line) | Note |
|---|---|---|---|---|
| FR-ORG-001 多分店 | admin | Partial | `routes/branches.ts:17-23,160`; pages `/branches*` | CRUD + type/taxId/settings wired (V). "HQ only one" not enforced in create schema or DB (`db/schema.ts` branches has no unique index) (I). |
| FR-ORG-002 職位權限 | admin | Partial | `routes/job-titles.ts:21,88,108`; `routes/auth.ts:296-299` | Checkbox UI saves `permissions_config`/`custom_permissions`; nothing enforces them (A4) (V). |
| FR-ORG-003 資料隔離 | admin | Missing | `routes/members.ts:142-160`; `middleware/tenant-context.ts:17` | Tenant isolation only; no branch/coach scoping (A3) (V for members). |
| FR-MEM-001 客戶名單 | admin | Partial | `routes/members.ts:122-130`; `pages/members/index.vue:279-280` | Keyword/branch/status only; 5 columns; no coach transfer (V). |
| FR-MEM-002 會員檔案 | admin | Partial | `db/schema.ts:200-226`; `routes/members.ts:103-118` | Tags, auto code, emergency contact OK; birthday/gender optional; no health/injury fields; weight via measurements only (V). |
| FR-MEM-003 個人檔案 | admin | Partial | `pages/members/[memberId]/index.vue:202-260` | No timeline/consumption/class history; e-sign lives on contract page (V). |
| FR-MEM-004 狀態自動化 | admin(backend) | Done | `cron/contract-expiry.ts:37,50` | Contracts→EXPIRED and members→EXPIRED daily (V); ACTIVE/SUSPENDED transitions (I). |
| FR-MEM-005 RFM | admin | Partial | `cron/rfm.ts:10,123-133`; `cron/index.ts:47` | Weekly tag write (V); no UI to view/filter segments; campaign segment codes mismatch (`campaigns/new.vue:13`) (V). |
| FR-MEM-006 再啟動名單 | admin | Partial | `/api/reports/contract-expiry` (`reports.ts:361`), `/api/admin/dashboard/contract-alerts` (`war-room.ts:412`) | Expiring list exists; "未出席 N 天" list and auto marketing trigger missing (I). |
| FR-CON-001 方案定義 | admin | Done | `db/schema.ts:32,186-188`; `/plans*` ↔ `membership-plans.ts:74-222` | (V) |
| FR-CON-002 生命週期 | admin | Done | `contracts.ts:442,531,580,665,813`; `cron/contract-expiry.ts:37` | Signature required for counter activation (decision #5/5a) (I). |
| FR-CON-003 異動 | admin | Done | `useContracts.ts:337-361` ↔ `contracts.ts:580,665,912,1016` | Pause/resume/extend/transfer/renew wired (V); arithmetic not run (see QA). |
| FR-CON-004 簽名與PDF | admin | Partial | `contracts.ts:1339` (signature); `pdf.ts:20` | Signature saved; PDF generated on demand but never linked in any app; `contract_pdf` never written; no auto-PDF to R2 (V). |
| FR-CON-005 續約提醒 | admin+member | Partial | `cron/contract-expiry.ts:57` | 7/3/1 days vs PRD 30/14/7; channel coverage (push/SMS/email) NV. |
| FR-CLASS-001 約課 | admin, member, coach | Partial (admin, member) / Missing (coach) | A1: `seed-demo.ts:238`; `classes/[classId]/index.vue:220`; reminders A5 | Booking APIs exist & are wired; no sessions; no reminders; no coach-side booking (V). |
| FR-CLASS-002 課堂管理 | admin, coach | Partial | `services/booking.ts:15,240,332`; `coach-classes.ts:405-451` | Statuses, deduction, cancel rules exist (I); blocked by A1. |
| FR-CLASS-003 執課紀錄 | coach (+admin delete approval) | Partial (coach) / Missing (admin) | `coach-app/pages/classes/[id].vue:225-226` vs `coach-classes.ts:418-436` | UI never sends `class_record`; no delete/approval endpoint anywhere (V). |
| FR-CLASS-004 學員總覽 | coach | Partial | `coach-students.ts:177-224,312,409` | List/detail/notes wired; data source A2 never populated; no health fields (V). |
| FR-CLASS-005 資源庫 | coach | Done | `coach-teaching-materials.ts:153-660`, `coach-lesson-plans.ts:133-526` | All endpoints referenced by coach app (V by extractor); UI completeness (I). |
| FR-CLASS-006 主副教練 | admin, coach | Missing (admin) / Partial (coach) | `db/schema.ts:1315-1329`; `seed-demo.ts:491` | Role filter displayed in coach app; nobody can assign (V). |
| FR-APP-001 會員資料 | member | Done | `/api/member/me` GET/PUT (`member-profile.ts:179,285`), email/phone OTP change (`:408-806`) | (V) |
| FR-APP-002 方案與合約 | member | Partial | `member-contracts.ts:29`; `pages/contracts.vue` | Contracts/dates/counts OK; no plan catalog, no PDF (V). |
| FR-APP-003 教練課 | member | Partial | `member-bookings.ts:75-141` | Group booking + cancel (2 h rule `services/booking.ts:15`); no coach availability/private booking, no coach info; leave request excluded by decision #1 (V). |
| FR-APP-004 課表與預約 | member | Partial | `pages/bookings.vue`; A1 | UI complete; no production data (V). |
| FR-APP-005 目標進度 | member | Done | `member-goals.ts:98-296`, `member-measurements.ts:109-373`; `components/MeasurementChart.vue` | (V by extractor) |
| FR-APP-006 問題回報 | member (+admin) | Partial | `member-issues.ts:115-316`; `issue-reports.ts:22` | Member side done; no staff side (V). |
| FR-HR-001 員工檔案 | admin | Partial | `/hr/employees*` ↔ `employees.ts:113-318` | CRUD done; RBAC matrix not enforced (A4) (V). |
| FR-HR-002 打卡 | admin, coach | Partial (admin) / Missing (coach) | `attendances.ts:234-283`; `hr/attendance.vue:108-111`; `hr-requests.ts:237` | Clock in/out + hours + late summary; no IP/GPS; client-supplied `check_in` accepted (V). |
| FR-HR-003 排班 | admin | Partial | `shift-schedules.ts:146-532`; `/hr/schedules` | Shift templates + assignments (V); no Google Calendar, no task assignment (I). |
| FR-HR-004 休假 | admin | Partial | `hr-requests.ts:88-228` | Types/approval/balances done (V); overtime→comp-leave application missing (I). |
| FR-HR-005 出勤異常 | admin | Partial | `hr-requests.ts:237`; `/hr/makeup`, `/hr/reports` | Late/missing computed, punch-correction flow; no explain→approve→deduct workflow (I). |
| FR-HR-006 績效 | admin | Partial | `hr-performance.ts:172-628` | Reviews/templates/approval/team dashboard (V); auto KPI from sales/classes NV. |
| FR-HR-007 薪資 | admin | Partial | `hr-payroll.ts:331-412,598` | Base-salary generation + manual fields + Excel export; no commission/class-bonus linkage (V). PRD allows this as phase 1. |
| FR-HR-008 員工資料 | admin | Partial | `hr-payroll.ts:665-726` (promotions) | Transfers/promotions only; labour contracts/training/certs missing (V: no tables). |
| FR-MKT-001 Leads | admin | Partial | `leads.ts:251-512`; `/leads*` | CRUD/status/activities/convert/stats (V); no auto-assignment, no public form/ad intake (V). |
| FR-MKT-002 廣告分析 | admin | Partial | `campaigns.ts:149`; `/marketing/reports/roi` | Campaign budget ROI (V); no UTM (V: no column). |
| FR-MKT-003 會員經營 | admin | Partial | `cron/rfm.ts`; A5 | Auto tags yes; triggered messaging no. |
| FR-MKT-004 活動管理 | admin | Partial | `coupons.ts:146-504` | Coupons done (V); check-in rewards, push/SMS/EDM dispatch, open/click tracking missing (A5). |
| FR-MKT-005 素材庫 | admin | Missing | `/api/files*` (`files.ts:53-328`) unused | No UI. |
| FR-FIN-001 報表維度 | admin | Partial | `reports.ts:809-1271` (`period` month/quarter/year, branch, coach) | No daily/weekly granularity on core reports (I). |
| FR-FIN-002 五大報表 | admin | Partial | `reports.ts:227-1553` | Sales≈revenue report; execution, profit, refund, AR missing (V by route list). |
| FR-FIN-003 收付款 | admin | Done | `payments.ts:137-147,436`; `db/schema.ts:35` | Methods incl. LINE Pay/transfer, INCOME/REFUND, multiple payments per contract (V). |
| FR-FIN-004 應收帳款 | admin | Missing | no PARTIAL filter/report anywhere | (V) |
| FR-FIN-005 多維報表 | admin | Partial | `war-room.ts:374-926`, `dashboard.ts:91-326`, `/leads/analytics`, `/hr/reports` | Most views exist; personal commission calc missing (I). |
| AC-001 權限隔離 | admin/coach | Missing | A3, A4 | Branch/coach scoping absent; role checks are enum-based only. |
| AC-002 請假順延 | admin | Done (logic NV) | `contracts.ts:580-760`; decision #4 | Needs live arithmetic check. |
| AC-003 HR 打卡 | admin | Partial | `attendances.ts:234-300`; `hr-requests.ts:237` | Hours computed; "未打卡→異常" only in daily summary (I). |
| AC-004 約課 | all | Partial | A1; `services/booking.ts:15` | Cancel <2 h is refused, PRD wants "charge or deduct" prompt. |
| AC-005 執課紀錄 | coach | Partial | coach UI sends no record; no delete endpoint | |
| AC-006 Lead 轉換 | admin | Partial | `leads.ts:396,512` | Source is manual; conversion stats exist. |
| AC-007 會員 App | member | Partial | A1 | Contracts + goals OK; booking blocked by A1. |

### Completion counts

| App | FRs assigned | Done | Partial | Missing |
|---|---|---|---|---|
| admin-web | 36 (ORG×3, MEM×6, CON×5, CLASS-001/002/003/006, HR×8, MKT×5, FIN×5) | **5** | **26** | **5** |
| member-app | 8 (APP×6, CLASS-001, CON-005) | **2** | **6** | **0** |
| coach-app | 7 (CLASS×6, HR-002) | **1** | **4** | **2** |

ACs (shared): 1 Done (AC-002, arithmetic unverified), 5 Partial, 1 Missing (AC-001).

---

## 6. Implemented-but-unsurfaced backend (no frontend caller)

Method: reverse map of all 330 endpoints against literals/`apiFetch`/collection calls in all three apps + `packages/` (`progress/rev.txt`), then hand-removed false negatives (dynamic templates: `/api/member/reviews/my`, `/api/member/oauth/:provider/(link-)init`, `exportList('members'|'contracts'|'leads')`, `downloadReport(type)`), the external webhooks and `/health*`, and the duplicate `/api/member/*` mount of member-profile (`app.ts:242` and `:257` mount the same router at `/api/member/me` and `/api/member`). Remaining 43 (VERIFIED absent by grep; usage could still exist via a fully computed string):

**Features with no UI at all (most significant):**
- Member issue handling (staff): `PATCH /api/issue-reports/:id` — `issue-reports.ts:22` (and no staff GET exists).
- Staff notification center: `/api/notifications*` ×7 — `notifications.ts:61-334`.
- File/asset library (R2): `/api/files*` ×7 — `files.ts:53-328`.
- Contract & invoice PDF: `GET /api/pdf/contracts/:id/pdf`, `GET /api/pdf/invoices/:id/pdf` — `pdf.ts:20,46`.
- Online payment initiation: `services/payment.ts:199 createPayment` has no route at all (A6).

**Full list:**
- `GET /api/contract-logs` — backend/src/routes/contract-logs.ts:87
- `GET /api/contract-logs/contract/:contractId` — backend/src/routes/contract-logs.ts:165
- `POST /api/contract-logs` — backend/src/routes/contract-logs.ts:199
- `GET /api/contract-logs/:id` — backend/src/routes/contract-logs.ts:241
- `GET /api/bookings/:id` — backend/src/routes/bookings.ts:192
- `GET /api/check-ins/:id` — backend/src/routes/check-ins.ts:427
- `GET /api/check-ins/stats/today` — backend/src/routes/check-ins.ts:456
- `GET /api/campaigns/active/list` — backend/src/routes/campaigns.ts:289
- `PATCH /api/issue-reports/:id` — backend/src/routes/issue-reports.ts:22
- `GET /api/notifications` — backend/src/routes/notifications.ts:61
- `GET /api/notifications/:id` — backend/src/routes/notifications.ts:154
- `POST /api/notifications` — backend/src/routes/notifications.ts:209
- `POST /api/notifications/:id/read` — backend/src/routes/notifications.ts:231
- `POST /api/notifications/read-all` — backend/src/routes/notifications.ts:258
- `DELETE /api/notifications/:id` — backend/src/routes/notifications.ts:311
- `GET /api/notifications/count/unread` — backend/src/routes/notifications.ts:334
- `GET /api/dashboard/todays-classes` — backend/src/routes/dashboard.ts:285
- `GET /api/dashboard/lead-funnel` — backend/src/routes/dashboard.ts:320
- `GET /api/dashboard/recent-activities` — backend/src/routes/dashboard.ts:326
- `GET /api/files` — backend/src/routes/files.ts:53
- `GET /api/files/stats` — backend/src/routes/files.ts:95
- `GET /api/files/:id` — backend/src/routes/files.ts:136
- `GET /api/files/:id/download` — backend/src/routes/files.ts:168
- `POST /api/files` — backend/src/routes/files.ts:207
- `PATCH /api/files/:id` — backend/src/routes/files.ts:285
- `DELETE /api/files/:id` — backend/src/routes/files.ts:328
- `GET /api/pdf/contracts/:id/pdf` — backend/src/routes/pdf.ts:20
- `GET /api/pdf/invoices/:id/pdf` — backend/src/routes/pdf.ts:46
- `GET /api/tenant/quota/check/:resource` — backend/src/routes/tenant.ts:161
- `GET /api/member/auth/has-password` — backend/src/routes/member-auth.ts:393
- `POST /api/member/auth/set-password` — backend/src/routes/member-auth.ts:419
- `GET /api/member/push/subscriptions` — backend/src/routes/member-push.ts:175
- `GET /api/member/notifications/unread-count` — backend/src/routes/member-notifications.ts:413
- `POST /api/member/notifications/:id/read` — backend/src/routes/member-notifications.ts:436
- `POST /api/member/notifications/read-all` — backend/src/routes/member-notifications.ts:473
- `POST /api/member/check-in/qr` — backend/src/routes/member-check-in.ts:119
- `GET /api/member/check-in/today` — backend/src/routes/member-check-in.ts:406
- `GET /api/member/check-in/stats` — backend/src/routes/member-check-in.ts:449
- `GET /api/member/workouts/stats/summary` — backend/src/routes/member-workouts.ts:409
- `GET /api/member/measurements/progress` — backend/src/routes/member-measurements.ts:231
- `GET /api/member/issues/types/list` — backend/src/routes/member-issues.ts:383
- `GET /api/coach/auth/me` — backend/src/routes/coach-auth.ts:437
- `GET /api/coach/schedule/today` — backend/src/routes/coach-schedule.ts:219

---

## 7. Needs live QA (could not be determined statically)

Admin (default http://localhost:3001):
1. `/checkin` — start camera scan. Expect failure if `Permissions-Policy: camera=()` (`nuxt.config.ts:122`) is served; check DevTools response headers and console `NotAllowedError`. Then try manual member lookup + check-in.
2. Resize to ≤1024 px, click sidebar "行銷管理" and "系統管理" → expect 404 at `/marketing`, `/admin`.
3. Visit a nonexistent URL (e.g. `/does-not-exist`) → confirm `error.vue` renders unstyled / icon missing.
4. `/classes/new` → create class + weekly schedule → open `/classes/[id]` → are any "未來 14 天場次" listed? Then `/classes/bookings` → can a session be booked? (Expect nothing on a fresh tenant; on demo seed it works.)
5. `/contracts/new` → create → sign → activate → pause 30 days → resume early → extend → transfer → renew; check `end_date` math against AC-002 and decision #4.
6. `/admin/settings` → change a value, save, reload → expect value reverts (simulated save).
7. `/admin/roles` → confirm static matrix/user counts don't match `/admin/users`.
8. Log in as `manager` of branch A → `/members`, `/contracts`, `/payments`: can branch B records be seen? (AC-001.) Log in as `staff`/`coach` role → does nav show 薪資/系統管理 and what happens on click?
9. `/hr/job-titles/[id]/edit` → untick a permission for a test employee's title → is any page/action actually blocked?
10. `/hr/attendance` → clock in/out; check whether GPS prompt appears and whether IP/GPS are stored (`/api/attendances` response `location_ip/location_gps`).
11. `/hr/payroll/generate` → generate a period → do commission/class bonus fill automatically?
12. `/settings/google-integration` → is the connect button disabled without `NUXT_PUBLIC_GOOGLE_CLIENT_ID`; click "Looker Studio 設定指南" (expect 404).
13. `/marketing/campaigns/new` with segment "冠軍會員" → verify nothing is sent and audience doesn't map to RFM tags.
14. Pages flagged with no error-state marker (`/branches`, `/classes`, `/hr/employees`, `/marketing/campaigns`, `/hr/promotions`, `/hr/performance/dashboard`) — stop the API and load them: blank vs toast vs error panel.
15. `/admin/analytics` → click "升級方案" (no handler expected).

Member (http://localhost:3002):
16. `/bookings` on a fresh (non-demo) tenant → expect empty schedule; on demo data: book, cancel >2 h and <2 h before start, waitlist promotion, review after attendance.
17. Go offline (DevTools) → cancel a booking → back online → verify the queued cancel replays once (Idempotency-Key) and the queue clears on logout.
18. `/profile/issues/new` → submit → is there any way for status to change? (No staff UI expected.)
19. `/profile/notifications` → enable push → "測試推播" (`/api/member/push/test`) → does a notification arrive? Toggle booking reminder and confirm nothing is ever sent before a class.
20. Login via OTP as a counter-created member → `/profile/security` → can they set a first password? (Expect only change-password requiring a current one.)
21. `/` home QR → refreshes every 30 s; scan it in admin `/checkin` (ties to item 1).
22. Social login buttons (Google/LINE/Apple) on `/login` — with unbound account expect redirect to OTP-binding guidance (decision #8); provider config NV.
23. `/profile/support` — confirm placeholder phone/LINE/email are shown.
24. Install PWA, check service-worker registration, `push-events.js` import, offline page fallback.

Coach (http://localhost:3003):
25. Log in as a coach on a fresh tenant → `/students` and `/classes` empty? On demo data: open a class → mark attended → confirm only notes are sent and `/students/[id]` history doesn't gain a structured record.
26. Offline attendance: go offline, mark attendance, reconnect → replay once.
27. Look for change-password / clock-in UI (expect none).
28. Dark mode / background on root (`app.vue:47` Tailwind wrapper) — any visual difference.

## 8. Could not determine statically
- Whether body/response field names match for every call (only spot-checked); whether permission-denied responses are surfaced as friendly messages.
- Business arithmetic (pause/extension, COUNT_BASED deduction/refund on cancel, payroll hours) and cron behaviour/timezones.
- Push/SMS/LINE/email delivery, payment gateway behaviour, Google OAuth, Sentry, R2.
- Visual conformance to the design system beyond the Tailwind check (shadows, radii, spacing).
- Real UX of the 77 "DONE (inferred)" pages (48 admin, 20 member, 9 coach) (I did not read them line-by-line).
- Whether any migration/trigger outside `backend/src` and `drizzle/` creates `class_sessions` (none found in `drizzle/`).
