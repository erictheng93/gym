# Backend contract for the redesign

Change log: v1 (initial). Names below are stable; changes get noted here.
- v1.1: all items implemented and verified against a seeded local DB. Corrections vs v1: none to field names. `PATCH /api/issue-reports/:id` is the only staff write path for issue status (members cannot change status).

Conventions: all responses `{ success: true, data: ... }`. Staff routes use the session cookie, member routes `X-Member-Token`, coach routes `X-Coach-Token`. Money fields are numbers (TWD). Dates are `YYYY-MM-DD`, timestamps ISO strings. "existing" = no backend change.

## 1. Marketing ROI report  [admin /marketing/reports/roi]

`GET /api/campaigns/roi-report?from=YYYY-MM-DD&to=YYYY-MM-DD&branchId=<uuid>` (all optional; from/to filter campaigns overlapping that range)

```ts
interface CampaignRoi {
  campaignId: string
  name: string
  campaignType: 'PROMOTION'|'REFERRAL'|'SEASONAL'|'MEMBERSHIP'|'EVENT'|'OTHER'|null
  startDate: string; endDate: string; isActive: boolean
  budget: number | null          // planned
  actualCost: number | null      // new column campaigns.actual_cost
  cost: number                   // actualCost ?? budget ?? 0
  leads: number                  // leads with leads.campaign_id = campaign
  conversions: number            // distinct members: converted campaign leads + coupon redeemers
  couponRedemptions: number      // coupon_usages of coupons with coupons.campaign_id
  revenue: number                // net (INCOME - REFUND, COMPLETED) payments on attributed contracts
  roi: number | null             // (revenue - cost) / cost, ratio (1.5 = 150%); null if cost = 0
  costPerLead: number | null
  costPerConversion: number | null
  conversionRate: number | null  // conversions / leads (0..1), null if leads = 0
}
interface RoiReport {
  summary: { totalCost: number; totalRevenue: number; totalLeads: number; totalConversions: number; roi: number | null }
  campaigns: CampaignRoi[]       // sorted by revenue desc
}
```
Attribution rules: contract is attributed if (a) a coupon of the campaign was redeemed on it, or (b) it belongs to a member converted from a lead with that campaign_id and was created at/after the conversion. Each contract counts once per campaign.

## 2. Campaign detail results  [admin /marketing/campaigns/:id]

`GET /api/campaigns/:id/results` -> `data: CampaignRoi` (same shape, same logic). 404 if not in tenant.
`GET /api/campaigns/:id` now also returns `actualCost: string | null` (decimal string, like `budget`). `POST/PATCH /api/campaigns` accept `actualCost?: string|number`.
`POST/PATCH /api/leads` accept `campaignId?: string (uuid)`; lead rows return `campaignId`.

## 3. Lead activity timeline  [admin /leads/:id]

`GET /api/leads/:id` now returns `data.activities: LeadActivityItem[]` (newest first, max 100):
```ts
interface LeadActivityItem {
  id: string
  type: 'STATUS_CHANGE'|'ASSIGNMENT'|'NOTE'|'CALL'|'EMAIL'|'VISIT'|'TRIAL'|'FOLLOW_UP'|'OTHER'
  content: string | null          // note text / free text
  oldValue: string | null         // STATUS_CHANGE: old status code (e.g. 'NEW'); ASSIGNMENT: old employee full name or null
  newValue: string | null         // STATUS_CHANGE: new status code; ASSIGNMENT: new employee full name or null
  createdAt: string
  actor: { id: string; fullName: string } | null   // employee who did it (null = system/unknown)
}
```
Written automatically by `PATCH /api/leads/:id` (status change, assignedToId change, notes change -> NOTE) and `POST /api/leads/:id/convert` (STATUS_CHANGE -> CONVERTED). New: `POST /api/leads/:id/activities` body `{ type: 'NOTE'|'CALL'|'EMAIL'|'VISIT'|'TRIAL'|'FOLLOW_UP'|'OTHER', content: string(1..2000) }` -> `data: LeadActivityItem` (201). Table: existing `lead_activities` + new columns `old_value`, `new_value`.

## 4. Member issue status history  [member /profile/issues/:id]

`GET /api/member/issues/:id` -> `data.issue.statusHistory`:
```ts
{ id: string; fromStatus: 'SUBMITTED'|'IN_PROGRESS'|'RESOLVED'|'CLOSED' | null; toStatus: same-enum;
  note: string | null; handler: { id: string; name: string } | null; createdAt: string }[]   // oldest first
```
Written on issue creation (null -> SUBMITTED) and by the new staff route `PATCH /api/issue-reports/:id` body `{ status?, assignedTo?: uuid|null, resolution?: string }` (manager+; a status change appends a log row with the acting employee as handler). Table: new `issue_status_logs`.

## 5. Performance review per-KPI scores  [admin /hr/performance/:reviewId]

existing: `GET /api/performance/reviews/:id` -> `data.kpi_data: { id: string; name: string; weight: number; target: number; actual: number; achievement: number; unit?: string }[]`, plus `data.score` (overall, 0-100 string decimal). Frontend derives per-KPI score = `achievement` (percent; may exceed 100, clamp for display). No backend change; seed fills `kpi_data` with real values.

## 6. Payslip vs previous month  [admin /hr/payroll/:recordId]

`GET /api/payroll/salary-records/:id` adds (snake_case like the rest of that payload):
`previous_period: string | null` (YYYY-MM), `previous_net_salary: number | null`, `net_salary_diff: number | null` (net_salary - previous_net_salary; null if no previous record).

## 7. Member home next booking  [member /]

existing: `GET /api/member/bookings?upcoming=true&status=CONFIRMED&order=asc&limit=1` -> `data.bookings[0]` = `{ id, sessionId, bookingStatus, class: { id, name, category }, session: { sessionDate, startTime, endTime, room }, instructor: { id, fullName } | null }`. Only change: new optional query `order=asc|desc` (default desc, unchanged) so the soonest comes first.

## 8. COUNT_BASED contract totals  [member /contracts, home ring]

`GET /api/member/contracts` each contract adds `totalCounts: number | null` (plan.class_counts; null for TIME_BASED) and `usedCounts: number | null` (totalCounts - remainingCounts, min 0). `remainingCounts` already existed.

## 9. Weekly fitness targets  [member /fitness]

`GET /api/member/fitness/weekly-target` -> 
```ts
{ targetDays: number; targetMinutes: number; isDefault: boolean;     // defaults 3 / 150
  week: { start: string; end: string; actualDays: number; actualMinutes: number } }  // Mon..Sun, Asia/Taipei, from workout_logs (distinct dates, sum duration)
```
`PUT /api/member/fitness/weekly-target` body `{ targetDays: int 1..7, targetMinutes: int 10..3000 }` -> same payload. Table: new `member_weekly_targets` (unique member_id).

## 10. Booking waitlist position  [member /bookings]

existing field `waitlistPosition` on `GET /api/member/bookings` items, now computed live as the 1-based rank among current WAITLIST bookings of that session (null when not WAITLIST). New sibling `waitlistTotal: number | null`.

## 11. Social login binding  [member /profile/security]

existing: `GET /api/member/me` -> `data.member.socialAccounts: { provider: 'google'|'line'|'apple'; email; displayName; linkedAt }[]`. Bound = provider present in the array. `GET /api/member/oauth/providers` lists providers the server supports; `DELETE /api/member/oauth/...` unbinds (existing).

## 12. HR schedules employee count  [admin /hr/schedules]

`GET /api/shift_schedules` and `/:id` items add `employee_count: number` = employees with an assignment active today (effective_date <= today and end_date null or >= today).

## 13. Pagination totals  [DataPagination]

All return a total; shapes as of now:
| list | where |
|---|---|
| `/api/members` | `pagination: {total,page,limit,totalPages}` (existing) |
| `/api/contracts` | `pagination` + `meta` (existing) |
| `/api/payments` | `meta` (existing); `pagination` alias added |
| `/api/leads` | `pagination` (existing) |
| `/api/employees?page=` | `meta` (existing, opt-in on `page`); `pagination` alias added |
| `/api/classes` | NEW: `?page&limit` opt-in; response always has `pagination` (unpaginated = whole list, page 1) |
| `/api/shift_schedules`, `/api/campaigns`, `/api/member/*` lists | `pagination` (existing) |
Frontend rule: read `pagination ?? meta`.

## 14. Coach class detail  [coach /classes/:id]

existing: `GET /api/coach/classes/:id` -> `data.class_name`, `data.class_category`, `data.class_description`, `data.room`, `data.start_time`, `data.end_time`.

## Local stack

Prereqs: Docker (compose file `backend/docker-compose.yml`, image postgis/postgis:17-3.4, port 15432), bun. No `.env` needed for dev: `DATABASE_URL` defaults to `postgresql://gym_nexus:gym_nexus_dev@localhost:15432/gym_nexus`; `backend/.env.example` lists the rest (secrets are required only in production, below are inline dev values).

```bash
cd backend
bun install
docker compose up -d database          # postgres + postgis on :15432
sleep 30                               # first boot runs ../drizzle/schema/init.sql (stale snapshot), wait for it
bun run db:push -- --force             # syncs the live schema from src/db/schema.ts (adds the redesign columns/tables)
bun run db:seed                        # tenant, demo data around 2026-12 (needs an EMPTY db; to redo: docker compose down -v and start again)
ENABLE_CRON=false PORT=8056 \
SESSION_SECRET=dev-session-secret-0123456789abcdef \
MEMBER_JWT_SECRET=dev-member-secret-0123456789abcdef01 \
COACH_JWT_SECRET=dev-coach-secret-0123456789abcdef012 \
  bunx tsx src/app.ts                  # API on http://localhost:8056 (health: /health)
```
Stop and wipe: `docker compose down -v` (in `backend/`).

Demo logins: admin `admin@gym.com` / `admin` (POST /api/auth/login, returns a bearer token); manager `manager.taipei@gym.com` / `manager123`; member `member1@example.com` / `member123` (POST /api/member/auth/login, send `X-Member-Token`); coach `coach.chen@gym.com` / `coach123`.

Seeded data for the redesign (all dated around 2026-12-03, deterministic): 5 campaigns (cost/revenue/ROI from +68% to -100%), 12 leads with status/assignment/note timelines, coupons DOUBLE12 / FRIEND500, 4 issues for member1 with status history, 4 performance reviews with 4 KPIs each, salary records for 2026-10 (PAID) and 2026-11 (APPROVED) for 6 staff, 4 shift templates with 2 assigned staff each, classes + sessions 2026-11-28..12-11, member1 upcoming bookings plus waitlist position 2 of 2 on the Saturday 核心肌力小班, member1 COUNT_BASED 20-class contract (14 left) and member2 10-class (4 left), social bindings (member1: LINE + Google), weekly targets (member1 4 days / 180 min, 3 days / 155 min done this week).

Schema changes (applied by `db:push`; hand-written upgrade script for existing DBs: `drizzle/migrations/0009_ui_redesign_data.sql`): `campaigns.actual_cost`, `leads.campaign_id`, `lead_activities.old_value/new_value`, new `issue_status_logs`, new `member_weekly_targets`.
