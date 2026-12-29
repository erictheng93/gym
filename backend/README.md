# Gym Nexus API

Modern REST API for Gym Nexus built with Hono.js and Drizzle ORM.

Contract and invoice PDFs use Chrome. Contract signatures and signed PDFs use the configured R2 or S3-compatible bucket. Without a configured bucket these documents are stored in PostgreSQL and included in database backups. The Docker image includes Chromium. For local development, install Google Chrome or set `PUPPETEER_EXECUTABLE_PATH` to your Chromium executable.

## Tech Stack

- **Runtime:** Node.js 22 (production image); [bun](https://bun.sh/) for package management and scripts
- **Framework:** [Hono.js](https://hono.dev/) v4.x - Fast, lightweight web framework
- **ORM:** [Drizzle](https://orm.drizzle.team/) ^0.45 - Type-safe PostgreSQL access
- **Auth:** own DB-backed sessions (staff, `node:crypto`, only token hash stored) + JWT (member/coach)
- **Database:** PostgreSQL 17 + PostGIS 3.4

## Quick Start

```bash
# Install dependencies
bun install

# Copy environment file
cp .env.example .env

# Start database
docker compose up database -d

# Push schema to database
bun run db:push

# Start development server
bun run dev
```

API will be available at `http://localhost:8056`

## Development Commands

```bash
bun run dev              # Start with hot reload
bun run build            # Build for production
bun run start            # Start production server (node dist/app.js)
bun run typecheck        # Type check
bun run lint             # Lint code
bun run test             # Run tests
bun run test:coverage    # Run tests with coverage
bun run db:generate      # Generate migrations
# Upgrade existing databases using the ordered SQL files and db:push in
# ../docs/deployment-runbook.md#database-migrations
bun run db:push          # Push schema changes
bun run db:studio        # Open Drizzle Studio
bun run db:seed          # Seed database with test data
bun run db:bootstrap-sql  # Export extensions + schema as SQL
bun run db:backfill-tenant # Backfill tenant_id on existing rows
bun run typecheck:tests   # Type check tests
```

## Project Structure

```
src/
├── app.ts              # Main application entry
├── auth/
│   └── staff-session.ts # Staff session tokens, cookie, renewal
├── db/
│   ├── index.ts        # Database connection
│   ├── schema.ts       # Drizzle schema (65 tables)
│   ├── seed.ts         # Database seeding
│   ├── seed-demo.ts    # Demo data seeding
│   ├── backfill-tenant.ts # Tenant backfill script
│   └── prepare-extensions.ts # Creates required PG extensions before db:push
├── routes/             # API routes (57 route files)
│   ├── auth.ts         # Staff authentication
│   ├── member-*.ts     # Member app endpoints (17 routes)
│   ├── coach-*.ts      # Coach app endpoints (7 routes)
│   └── ...             # Other API routes
├── services/           # Business services (21 services + index)
│   ├── email.ts        # SMTP email with templates
│   ├── push.ts         # Web push notifications (VAPID)
│   ├── sms.ts          # Mitake SMS (Taiwan)
│   ├── otp.ts          # Member OTP codes
│   ├── payment.ts      # Multi-gateway payments
│   ├── contract-payment.ts # Contract payment settlement
│   ├── booking.ts      # Class booking rules
│   ├── checkin-qr.ts   # Signed check-in QR tokens
│   ├── attendance-timing.ts # Staff attendance timing rules
│   ├── campaign-roi.ts # Campaign ROI metrics
│   ├── weekly-target.ts # Member weekly targets
│   ├── lead-activity.ts # Lead activity logging
│   ├── idempotency.ts  # Idempotency-key handling
│   ├── auth-cache.ts   # Auth lookup cache
│   ├── device-sessions.ts # Member device sessions
│   ├── export.ts       # Excel export
│   ├── pdf.ts          # PDF generation
│   ├── files.ts        # S3/R2 file storage
│   ├── member-jwt.ts   # Member JWT tokens
│   └── coach-jwt.ts    # Coach JWT tokens
├── middleware/         # Middleware (8 middleware)
│   ├── auth.ts         # Staff auth (sessions)
│   ├── member-auth.ts  # Member JWT validation
│   ├── coach-auth.ts   # Coach JWT validation
│   ├── tenant-context.ts # Multi-tenant context
│   ├── client-ip.ts    # Trusted-proxy client IP resolution
│   ├── rate-limiter.ts # Rate limiting
│   └── api-logger.ts   # Request/response logging
├── cron/               # Scheduled jobs (4 jobs + hourly cleanup)
│   ├── index.ts        # Scheduler (leader-locked, Asia/Taipei)
│   ├── billing.ts      # Daily billing (03:00)
│   ├── analytics.ts    # Daily analytics (04:00)
│   ├── rfm.ts          # RFM segmentation (Sunday 05:00)
│   └── contract-expiry.ts # Expiry notifications (09:00)
├── types/              # TypeScript type definitions
└── utils/              # Utility functions
```

## API Routes (57 route files)

### Public
| Route | Description |
|-------|-------------|
| `/api/public/branding` | Tenant branding (no auth) |
| `/health` | Health check |

### Authentication
| Route | Auth | Description |
|-------|------|-------------|
| `/api/auth` | - | Staff login (sessions) |
| `/api/member/auth` | - | Member JWT auth |
| `/api/member/otp` | - | Member OTP login |
| `/api/member/oauth` | - | Member OAuth (Google, LINE, Apple) |
| `/api/coach/auth` | - | Coach JWT auth |

### Member App (X-Member-Token header)
| Route | Description |
|-------|-------------|
| `/api/member/me` | Profile CRUD |
| `/api/member/push` | Push notification subscription |
| `/api/member/notifications` | In-app notifications |
| `/api/member/check-in` | Check-in & history |
| `/api/member/workouts` | Workout logs |
| `/api/member/goals` | Fitness goals |
| `/api/member/measurements` | Body measurements |
| `/api/member/fitness` | Fitness summary |
| `/api/member/reviews` | Class reviews |
| `/api/member/issues` | Support tickets |
| `/api/member/payments` | Payments |
| `/api/member/contracts` | Contracts |
| `/api/member/classes` | Class browsing |
| `/api/member/bookings` | Class bookings |

### Coach App (X-Coach-Token header)
| Route | Description |
|-------|-------------|
| `/api/coach/me` | Profile |
| `/api/coach/classes` | Classes & attendance |
| `/api/coach/schedule` | Weekly schedule |
| `/api/coach/students` | Students & notes |
| `/api/coach/lesson-plans` | Lesson planning |
| `/api/coach/teaching-materials` | Exercise library |

### Admin API (Cookie session)
| Route | Description |
|-------|-------------|
| `/api/members` | Member CRUD |
| `/api/contracts` | Contract management |
| `/api/contract-logs` | Contract events |
| `/api/payments` | Payment processing |
| `/api/payments/webhook` | Payment gateway webhooks |
| `/api/branches` | Branch management |
| `/api/employees` | Employee management |
| `/api/users` | Staff user management |
| `/api/job-titles` | Job title configuration |
| `/api/membership-plans` | Membership plan management |
| `/api/classes` | Class management |
| `/api/bookings` | Booking management |
| `/api/check-ins` | Check-in management |
| `/api/payroll` | HR payroll |
| `/api/performance` | Performance reviews |
| `/api/attendances` | Staff attendance |
| `/api/shift_schedules`, `/api/employee_shifts` | Shift scheduling |
| `/api` (hr-requests) | Leave and make-up requests |
| `/api/leads` | Lead management |
| `/api/campaigns` | Campaign management |
| `/api/coupons` | Coupon management |
| `/api/issue-reports` | Member issue reports |
| `/api/reports` | Analytics & reports |
| `/api/dashboard` | Dashboard data |
| `/api/admin/dashboard`, `/api/admin/analytics`, `/api/admin/reports` | War-room dashboards |
| `/api/admin/tenants` | Tenant administration |
| `/api/notifications` | System notifications |
| `/api/files` | File management |
| `/api/pdf` | PDF generation |
| `/api/tenant` | Tenant configuration |

## Docker

```bash
# Development
docker compose up -d

# Production
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

## Environment Variables

See `.env.example` for all available options. Key variables:

| Variable | Description |
|----------|-------------|
| `DATABASE_URL` | PostgreSQL connection string |
| `SESSION_SECRET` | Staff auth session secret |
| `MEMBER_APP_URL` | Member app base URL (OAuth callbacks, email links); required in production, the app refuses to start without it |
| `MEMBER_JWT_SECRET` | Member app JWT secret |
| `COACH_JWT_SECRET` | Coach app JWT secret |
| `CHECKIN_QR_SECRET` | Signing key for the member check-in QR (distinct from the JWT secrets) |
| `PERSONAL_DATA_KEY` | Required in production for member ID encryption. Generate once with `openssl rand -hex 32`. Keep in a password manager separate from backups. Restores need the original key. |
| `SMTP_*` | SMTP configuration (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_SECURE`, `SMTP_FROM`) |
| `VAPID_*` | Web push notification keys |
| `LINE_CHANNEL_ID` / `LINE_CHANNEL_SECRET` | LINE Login keys |
| `STRIPE_*` | Stripe payment keys |
| `ECPAY_*` | ECPay (Taiwan) keys |
| `R2_*` | File storage (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_URL`) |

## Database Schema

The database contains 65 tables (`src/db/schema.ts`) organized by domain:

- **Authentication:** users, sessions, tenants, auditLogs, files
- **Billing:** subscriptions, invoices, usageRecords, revenueTargets
- **Infrastructure:** cronJobSlots, idempotencyRequests
- **Core Business:** branches, employees, jobTitles, membershipPlans, members, contracts, contractLogs, payments
- **Classes:** classes, classSchedules, classSessions, bookings, checkIns
- **Member App:** memberCredentials, memberSocialAccounts, memberOauthStates, appSpentRefreshTokens, memberRevokedSessions, otpTokens, otpSendLogs, pushSubscriptions, memberWeeklyTargets, classReviews, workoutLogs, memberGoals, bodyMeasurements, issueReports, issueStatusLogs
- **Coach App:** coachMemberAssignments, coachNotes, lessonPlans, teachingMaterials, classRecords
- **HR:** attendances, leaveRequests, leaveBalances, makeupRequests, leaveApprovalLogs, makeupApprovalLogs, shiftSchedules, employeeShifts, salaryRecords, performanceReviews, promotionRecords, kpiTemplates
- **Marketing:** leads, leadActivities, campaigns, coupons, couponUsages
- **Notifications:** notifications, branchNotificationConfig, smsLogs

## Architecture

| Feature | Implementation |
|---------|----------------|
| Auth | Own staff sessions + JWT (member/coach) |
| ORM | Drizzle with type-safe queries |
| Business logic | Route handlers + `services/` modules |
| File storage | S3/R2 compatible |
| Notifications | Email, Push, LINE, SMS |
| Payments | Stripe, ECPay, LINE Pay, Manual |
