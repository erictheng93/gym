# Gym Nexus Deployment Runbook

> **Updated for Hono.js + Drizzle ORM architecture**

This document provides step-by-step procedures for deploying Gym Nexus to production and staging environments.

## Table of Contents

1. [Pre-deployment Checklist](#pre-deployment-checklist)
2. [Environment Setup](#environment-setup)
3. [Backend Deployment](#backend-deployment)
4. [Frontend Deployment](#frontend-deployment)
5. [Database Migrations](#database-migrations)
6. [Post-deployment Verification](#post-deployment-verification)
7. [Rollback Procedures](#rollback-procedures)
8. [Troubleshooting](#troubleshooting)

---

## Pre-deployment Checklist

### Code Quality
- [ ] All tests passing (`bun run test`)
- [ ] TypeScript compilation successful (`bun run typecheck`)
- [ ] ESLint passing (`bun run lint`)
- [ ] Backend builds successfully (`cd backend && bun run build`)

### Database
- [ ] Before deploying the coach login change, run the [login impact query before migration 0047](#upgrading-from-an-older-version-in-order) on production. Hold deployment until the query succeeds and each affected gym confirms how to handle its accounts.
- [ ] Database migrations reviewed and tested locally
- [ ] Production database backup taken (within last hour)
- [ ] Migration rollback scripts prepared (if applicable)

### Configuration
- [ ] Environment variables configured for target environment
- [ ] Secrets rotated if required (SESSION_SECRET, JWT secrets)
- [ ] CORS origins updated for production domains

### Infrastructure
- [ ] Docker images built and tested locally
- [ ] Sufficient disk space on target servers
- [ ] PostgreSQL services healthy
- [ ] Chrome or Chromium available on every API host (see [Chrome for PDFs](#chrome-for-pdfs))

### Communication
- [ ] Deployment window communicated to stakeholders
- [ ] Support team notified of potential downtime
- [ ] Rollback plan reviewed with team

---

## Environment Setup

### Required Environment Variables

Create `backend/.env` from `.env.production.example`. The main settings:

```bash
# Database (Required)
DATABASE_URL=postgresql://gym_nexus:SECURE_PASSWORD@db.example.com:5432/gym_nexus

# Server
PORT=8056
NODE_ENV=production
# Process overdue classes every minute, including deadlines missed during downtime.
ENABLE_CRON=true

# Auth Secrets (Required - generate with: openssl rand -hex 32)
JWT_SECRET=<64-char-random-string>
SESSION_SECRET=<64-char-random-string>
MEMBER_JWT_SECRET=<64-char-random-string>
COACH_JWT_SECRET=<64-char-random-string>
CHECKIN_QR_SECRET=<64-char-random-string>
PERSONAL_DATA_KEY=<64-hex-digits>

# CORS (Required - your production domains)
CORS_ORIGIN=https://admin.example.com,https://app.example.com,https://coach.example.com

# Reverse proxies that append to X-Forwarded-For (Required behind Cloudflare Tunnel: 1)
TRUST_PROXY=1

# Email (Amazon SES recommended)
SMTP_FROM=Gym Nexus <noreply@example.com>
SMTP_HOST=email-smtp.ap-northeast-1.amazonaws.com
SMTP_PORT=587
SMTP_USER=<ses-smtp-username>
SMTP_PASSWORD=<ses-smtp-password>

# Push Notifications
VAPID_PUBLIC_KEY=<generated-vapid-public-key>
VAPID_PRIVATE_KEY=<generated-vapid-private-key>
VAPID_SUBJECT=mailto:admin@example.com

# SMS (Mitake) - Required for member phone OTP (login, phone change, complete-profile)
MITAKE_USERNAME=<username>
MITAKE_PASSWORD=<password>

# Private file storage (without it only contract signatures and PDFs are kept, in PostgreSQL)
R2_ACCOUNT_ID=<account-id>
R2_BUCKET=gym-nexus-files
R2_ACCESS_KEY_ID=<r2-access-key>
R2_SECRET_ACCESS_KEY=<r2-secret-key>
# Keep the file bucket private. Disable public bucket domains and anonymous object reads.

# Payment (if using)
STRIPE_SECRET_KEY=sk_live_xxx
STRIPE_WEBHOOK_SECRET=whsec_xxx
```

### Member phone OTP: SMS (`MITAKE_*`) and gym scope (`TENANT_SLUG`)

Member phone codes (OTP login `POST /api/member/otp/send`, phone verification
`POST /api/member/me/phone/otp`) go out by Mitake SMS. In production:

- `MITAKE_USERNAME` / `MITAKE_PASSWORD` are **required** (or per-branch Mitake
  credentials with SMS enabled in `branch_notification_config`; a branch's own
  account is used for its members, the env account otherwise). Without any SMS
  account these endpoints answer `503 SMS_UNAVAILABLE` and record
  `success=false` in `otp_send_logs`; a Mitake error does the same. Codes are
  never written to the application log or to `sms_logs`.
- In `development`/`test` without credentials no SMS is sent and the code is
  returned in the response (`_devCode` / `data.otp`), as before.

The member-app's `TENANT_SLUG` (the gym's `tenants.slug`, already read for
branding) is now also sent with OTP login, so a phone or email registered at
several gyms logs into this deployment's gym. Set it on every member-app
deployment. A login without it that matches members of several gyms is refused
after the code is verified (`409 MULTIPLE_ACCOUNTS`) instead of picking one.
A wrong slug makes OTP login find no one (send still answers 200), so check it
against `select slug from tenants`.

Check after deploying: request a login code for a real member and confirm the
SMS arrives and `otp_send_logs` has `success = true`; `docker compose logs api`
must not contain the code.

### Client address behind the proxy (`TRUST_PROXY`)

Rate limits keyed by client address (staff and coach login, and every limiter
without its own key) count requests per address. The API reads that address as
follows:

- `TRUST_PROXY` unset / `false` / `0`: the TCP peer of the connection.
  `X-Forwarded-For` and `X-Real-IP` are ignored, since any client can send them.
- `TRUST_PROXY=<n>` (`true` = 1): the *n*-th `X-Forwarded-For` entry from the
  right, i.e. the address the outermost trusted proxy appended. Entries to its
  left come from the client and are never used.

Production runs Cloudflare edge → cloudflared (`tunnel` service) → API. The edge
appends the visitor's address and cloudflared forwards it, so `TRUST_PROXY=1`
(set in `docker-compose.prod.yml`). Add one per extra proxy that appends to the
header (e.g. Traefik in front of the API in Dokploy: `2`).

Required with it:

- The API port must only be reachable through those proxies. Otherwise a client
  connecting directly writes its own right-most entry.
  `docker-compose.prod.yml` publishes 8056 on `127.0.0.1` only.
- Without `TRUST_PROXY` behind the tunnel every visitor shares cloudflared's
  address, so 5 failed staff logins in 15 minutes lock out everyone.

Check after deploying: `docker compose logs api` shows no `429` on normal logins,
and six wrong passwords from one machine get `429` while another machine can
still log in.

### Generate Secrets

Generate a distinct value for each secret. For member IDs, generate `PERSONAL_DATA_KEY` once with `openssl rand -hex 32` in a private terminal. Save it in a password manager separate from database backups, then configure it in each API host’s `.env`. Reuse that key for upgrades and restores. Losing the key permanently loses access to the ID numbers. Never print the key in deployment logs.

```bash
# Generate random secrets
openssl rand -hex 32

# Generate VAPID keys
npx web-push generate-vapid-keys
```

---

## Backend Deployment

Before starting this version against an existing Hono database, apply the [database migrations](#database-migrations), including `0011_member_phone_uniqueness.sql`. It normalizes member phone numbers and enforces uniqueness within each gym. If it reports conflicting member codes, verify those records and correct the phone numbers before rerunning. The migration rolls back on a conflict.

### First deployment with Docker Compose (recommended)

This sequence was rehearsed end to end on 2026-12-24, including an update and a rollback, with the production Compose files and an empty volume.

1. In `backend/`, copy `.env.production.example` to `.env` and set at least `DB_PASSWORD`, `APP_DB_PASSWORD`, the six secrets, `MEMBER_APP_URL`, `CORS_ORIGIN` and `TUNNEL_TOKEN`. Compose stops if `APP_DB_PASSWORD` is missing; the API exits if `MEMBER_APP_URL` is missing. The API starts without the following, but each one missing switches a function off:

   | Setting | Without it |
   |---|---|
   | `MITAKE_*` | Members cannot sign in by phone code (503) |
   | `SMTP_*` | No password reset, email code or reminder is delivered |
   | `R2_*` | File uploads fail. Contract signatures and PDFs still work: they are kept in PostgreSQL |
   | `VAPID_*` | No push notifications |
   | `BACKUP_S3_*`, `BACKUP_PING_URL` | Backups stay on this server and failures alert no one |

2. Start the stack. The order is automatic: the database builds its schema from `drizzle/schema/init.sql`, `db-setup` installs the audit triggers and the API's restricted login, then the API starts.
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
   ```
3. Create the first accounts. Nothing else can create a login on an empty database. Two generated passwords are printed once; change both after signing in.
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm --no-deps \
     -e TENANT_NAME='<gym name>' -e TENANT_SLUG=<gym-slug> \
     -e ADMIN_EMAIL=<gym admin email> -e PLATFORM_EMAIL=<platform operator email> \
     api node dist/db/create-first-admin.js
   ```
4. Check `/health`, sign in as the gym admin, and add job titles in 職位管理 before creating staff. Give each title its 職級: managers can see the pay of anyone whose title is not above theirs.
   After adding staff, enter this year's annual leave for each of them in 休假管理 → 特休額度: without it they cannot apply for annual leave. Repeat for the new year before it starts.
5. Before entering real data, finish the [backup setup](disaster-recovery.md#setup) and confirm the log says both "stored off-site" and "restores".

The API and the admin site must share a parent domain (`api.example.com`, `admin.example.com`). Staff sessions use a `SameSite=Lax` cookie, so a `*.pages.dev` admin address cannot stay signed in.

A first deployment applies no files from `drizzle/migrations/`.

**Later releases.** Apply new files under `drizzle/migrations/` as the schema owner before starting the new image. The API refuses to start when a column is missing, but it cannot notice a skipped data, index or permission migration, so list the files instead of relying on it. From `backend/`:

```bash
export COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
old=$(git rev-parse HEAD)
git pull
git diff --name-only --diff-filter=A $old HEAD -- ../drizzle/migrations   # the files to apply, in this order
docker compose exec backup backup.sh run                                  # must end with "stored off-site"
docker compose exec -T database psql -U gym_nexus -d gym_nexus -v ON_ERROR_STOP=1 < ../drizzle/migrations/<file>.sql
docker tag gym-api:2.0 gym-api:previous                                   # kept for rollback
docker compose up -d --build
```

Read the note for each file under [Database Migrations](#database-migrations) first: some must run again after the new version is live. Record the commit and the applied files in the deployment record.

`db-setup` runs again on every `up` and refreshes the triggers.

### Option 1: Single container

Without Compose nothing runs `db-setup` for you. Before the first start, and after every release, run `node dist/db/install-audit-triggers.js` from the image as the schema owner with `APP_DB_USER` and `APP_DB_PASSWORD` set, and give the API a `DATABASE_URL` for that restricted login.


```bash
# Build production image
cd backend
docker build -t gym-nexus-api:latest .

# Run container
docker run -d \
  --name gym-nexus-api \
  --env-file .env \
  -p 8056:8056 \
  --restart unless-stopped \
  gym-nexus-api:latest
```

### Option 2: Direct Node.js

```bash
cd backend

# Install dependencies
bun install --frozen-lockfile

# Build. The trigger installer reads the SQL file next to its bundle
bun run build
cp src/db/audit-triggers.sql dist/db/

# Before the first start and after every release, as the schema owner, with APP_DB_USER and APP_DB_PASSWORD set
node dist/db/install-audit-triggers.js

# Start with PM2
pm2 start dist/app.js --name gym-nexus-api

# Or start directly
NODE_ENV=production node dist/app.js
```

### Chrome for PDFs

Contract and invoice PDFs are rendered by Chrome inside the API process, so every host or replica that runs the API needs it. Without it the API still starts and passes the health check, and PDF requests fail.

- **Docker image:** Chromium, CJK fonts, `PUPPETEER_EXECUTABLE_PATH` and `PDF_DISABLE_SANDBOX=true` are already set. Nothing to install.
- **Direct Node.js:** install Google Chrome, or install Chromium and set `PUPPETEER_EXECUTABLE_PATH` to its executable. Install a Traditional Chinese font (for example Noto Sans CJK), otherwise Chinese text prints as empty boxes. Set `PDF_DISABLE_SANDBOX=true` only where Chrome's sandbox cannot start, such as inside a container.

After deploying, download one contract PDF from each host to confirm.

**Memory.** `docker-compose.prod.yml` limits the API container to 512 MB, and Chromium runs inside it. The API starts Chromium for the first PDF and closes it 30 seconds after the last one, so between PDFs it uses no memory. While a PDF renders, Chromium adds about 210 MB to the API's own memory (about 70 MB at idle). PDFs render one at a time (`PDF_MAX_CONCURRENCY`, default 1); further requests wait, each about 0.1 s. Rendering two at once adds up to 310 MB: raise the API memory limit before setting `PDF_MAX_CONCURRENCY` above 1. To watch for out-of-memory kills, see [Monitor PDF memory](#monitor-pdf-memory).

### Docker Compose (with database)

```bash
cd backend

# Production deployment
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

### Verify Backend

```bash
# Health check
curl https://api.example.com/health

# Expected response:
# {"status":"healthy","services":{"api":"up","database":"up"},"version":"2.0.0"}
```

---

## Frontend Deployment

For member social login, set the API's `MEMBER_APP_URL` to the public member
app origin and include that origin in `CORS_ORIGIN`. Register
`<MEMBER_APP_URL>/auth/callback/google`, `/auth/callback/line`, and
`/auth/callback/apple` under the corresponding provider. Deploy the member
app's Pages worker with the static assets so it can receive Apple's form POST.
A login can return to another tab at the same app origin in the originating
browser. A separate browser or profile prompts the member to start a fresh
login. The verifier is sent to the API in the callback body and expires with
the ten-minute authorization state.

To exercise the production Pages worker, build the member app and run
`bun e2e/member-app/oauth-production.mjs` from `frontend/` with `DATABASE_URL`
pointing to a migrated test database. This starts a local Pages worker and
uses Chromium, the Hono OAuth handlers, and simulated Google, LINE and Apple
authorization responses.

### Cloudflare Pages (Recommended)

1. Connect GitHub repository to Cloudflare Pages
2. Configure build settings:

```yaml
# Admin Web
Build command: cd frontend && bun install && bun run build:admin
Build output directory: frontend/apps/admin-web/dist
Root directory: /

# Member App
Build command: cd frontend && bun install && bun run build:member
Build output directory: frontend/apps/member-app/dist

# Coach App
Build command: cd frontend && bun install && bun run build:coach
Build output directory: frontend/apps/coach-app/dist
```

3. Set environment variables:
```
API_BASE_URL=https://api.example.com
TENANT_SLUG=<gym-slug>   # tenants.slug; read at build time by all three apps
```

### Manual Build

```bash
cd frontend

# Install dependencies
bun install

# Read at build time. Without API_BASE_URL the apps call http://localhost:8056
export API_BASE_URL=https://api.example.com TENANT_SLUG=<gym-slug>

# Build all apps
bun run build

# Or build specific app
bun run build:admin
bun run build:member
bun run build:coach
```

---

## Database Migrations

### Upgrading from an older version (in order)

Run these steps on an existing database. Take the backup (see "Backup Before Migration" below) first. All commands
run from `backend/` against the target `DATABASE_URL`.

```bash
set -e
cd backend

# 1. Backfill tenant_id on legacy rows (#109/#116). Must run BEFORE db:push,
#    which adds NOT NULL to members/contracts/payments.tenant_id.
bun run db:backfill-tenant -- --dry-run   # report only
bun run db:backfill-tenant                # apply (no-op if nothing is NULL)

# 2. Build the check-in index WITHOUT blocking writes (#13). db:push would run a
#    plain CREATE INDEX, which blocks inserts into check_ins (every check-in) while
#    it builds. CONCURRENTLY cannot run inside a transaction, so run it on its own.
#    db:push then sees the index already exists and only drops the old one.
psql "$DATABASE_URL" -c "CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_check_ins_member_time ON check_ins (member_id, check_in_time);"
#    If it was interrupted it leaves an INVALID index: DROP INDEX CONCURRENTLY
#    idx_check_ins_member_time; and run it again.

# Apply the HR tables and build the booking and search indexes online.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0004_hr_requests.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0005_booking_and_search_indexes.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0006_booking_operations.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0007_cron_job_slots.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0008_shared_hr_columns.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0009_ui_redesign_data.sql
#    0010 widens otp_tokens/otp_send_logs.identifier to varchar(255) (long email
#    login addresses). Run it before db:push: push treats this change as data loss
#    and would TRUNCATE otp_send_logs. Metadata-only, re-run safe.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0010_otp_identifier_length.sql
# Reconcile the reported member codes before retrying if phone normalization finds duplicates.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0011_member_phone_uniqueness.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0012_redact_provider_secrets.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0013_attendance_checkout_location.sql
#    0014 adds class and booking access to the built-in FRONT, MGR and AMGR job titles,
#    and contract creation plus branch/plan/employee read access to FRONT. It only
#    updates a title whose permissions still equal the original defaults, so a title the
#    gym has edited is skipped without any message, and its staff get 403 on the class
#    and booking screens. Check afterwards and grant the missing access in 職位管理:
#      psql "$DATABASE_URL" -c "SELECT tenant_id, code, permissions_config FROM job_titles WHERE code IN ('FRONT','MGR','AMGR') AND NOT permissions_config ? 'bookings';"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0014_front_desk_and_manager_permissions.sql
#    0015 signs out every platform operator (super_admin) that was linked to a gym or an
#    employee record and removes those links. It cannot be undone without the backup.
#    Before running, list who is affected; after it, follow the platform operator notes
#    below (rotate passwords, provision dedicated accounts):
#      psql "$DATABASE_URL" -c "SELECT email, tenant_id, employee_id FROM users WHERE role = 'super_admin';"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0015_detach_platform_admins.sql
# Files linked to contracts inherit their contract branch. Unattributed historical files stay visible to HQ only.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0016_file_branches.sql
# Rebuild the stored phone column and its index during a maintenance window. A collision reports member codes and rolls back.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0017_member_phone_country_prefix.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0018_payroll_overtime_rate.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0019_contract_file_content.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0020_user_login_lock.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0021_identity_scope.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0022_member_phone_and_payment_amount.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0023_salary_audit.sql
# Existing plans initially include group classes. Managers can change this in plan management.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0024_plan_group_classes.sql
# Staff sessions now store only a SHA-256 of the token; this drops the old plaintext-id rows. All staff must log in again after this release. Re-run safe.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0025_hashed_staff_sessions.sql
# Stop and report the row count if the retired table contains any production data.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction -f - <<'SQL'
DO $$ DECLARE rows_found bigint; BEGIN
  IF to_regclass('public.line_message_logs') IS NOT NULL THEN
    LOCK TABLE public.line_message_logs IN ACCESS EXCLUSIVE MODE;
    SELECT count(*) INTO rows_found FROM public.line_message_logs;
    IF rows_found <> 0 THEN RAISE EXCEPTION 'line_message_logs contains % rows; stop deployment', rows_found; END IF;
  END IF;
END $$;
\i ../drizzle/migrations/0026_drop_line_message_logs.sql
SQL
# Adds the personal training tables: coach weekly hours, days off and sessions. Re-run safe.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0027_personal_training.sql
# Decision 22: teaching materials become public or coach-private. Every existing material
# becomes public, so all coaches still see it, but only a manager or admin can edit or delete
# it from then on; tell the coaches before release. New coach materials are private. Re-run safe.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0029_teaching_material_visibility.sql
# Decision 32: drops employees.supervisor_id and its foreign key. No app reads or writes it; approvals follow role and branch. Re-run safe.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0033_drop_supervisor.sql
# Adds the nullable leads.member_id (member who tapped 「我有興趣」) with its FK and index. Additive, re-run safe.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0034_lead_member_link.sql
# Link existing member-app leads by exact phone within their branch’s tenant before starting the API.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0035_backfill_lead_member.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0036_review_creator.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0037_group_attendance.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0038_payroll_incentives.sql
# Stop writes until db-setup installs capture_commission. Backfill uses the first later
# seller change in the audit trail, falling back to the contract's seller if unavailable, and
# splits each refund over the contract's receipts newest first (decision 83). Run it as the
# owner of payments: it pauses the payments audit trigger for the backfill only, so no audit row
# is written per payment (decision 86). Copy its NOTICE (time and receipt/refund counts) into
# the deployment record. Re-run safe (second run reports 0 and 0).
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0039_commission.sql
# Personal-leave deduction: run BEFORE the new version generates payroll. A pending slip left with an
# empty personal_leave_deduction counts as never charged, so recalculating it would charge the leave
# a second time. The backfill reads what earlier payroll runs charged from the audit log. Re-run safe.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0040_personal_leave_deduction.sql
# Decision 96: pause promotion writes and the promotions cron. Run before db:push.
# Give HR the migration header SELECT results. Record the NOTICE in the deployment log.
# Only adding applied_at backfills records due through today (Taipei), without editing employees.
# If applied_at exists, the migration skips all rows. Before resuming the cron, check pending
# records (applied_at IS NULL) against the original rollout date and HR's change history.
# For the old fixed-date migration, review the gap after 2026-12-15. If db:push created
# the column first, review all due rows, including changes effective at creation.
# Mark only individually confirmed historical records handled. Leave live schedules pending.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0041_promotion_applied_at.sql
# Member notification preferences move from members.tags to their own column. Run BEFORE the new API starts
# (it refuses to start without the column) and once more right after it is live, to pick up preferences the
# old version saved in between. Re-run safe. The header has a query for preferences the weekly RFM job erased.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0042_member_notification_preferences.sql
# Backfills class_reviews.coach_id from the session's instructor, for coach performance ratings. Run it again
# right after the new version is live, to pick up reviews the old version saved in between. Re-run safe.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0043_review_coach.sql
# Non-cancellable classes (decision 109). Run BEFORE the new API starts: it refuses to start without the columns. Re-run safe.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0044_non_cancellable_classes.sql
# Indexes for the attendance job and the reminders. Builds without blocking writes. Re-run safe.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0045_query_indexes.sql
# Other branches (decision 116). Run BEFORE the new API starts. It refuses to start with missing columns.
# Safe to repeat. Re-run db-setup after applying this migration to install the audit triggers.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0046_branch_memberships.sql
# Before deploying the coach login change (decisions 61 and 117), check which active
# accounts will lose admin-web access, including existing sessions. If any rows appear,
# confirm with each gym first. Correct the title or direct the user to the coach app.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
SELECT t.slug, u.role, count(*) FROM users u
JOIN employees e ON e.id = u.employee_id
JOIN job_titles j ON j.id = e.job_title_id
JOIN tenants t ON t.id = u.tenant_id
WHERE u.is_active AND u.role NOT IN ('admin', 'super_admin', 'coach', 'staff')
  AND j.code IN ('COACH', 'SRCOACH')
GROUP BY 1, 2;
SQL
# Teaching branches (decision 116). Run BEFORE the new API starts. Safe to repeat.
# No new tables, so 0047 alone needs no db-setup. Rolling the API back will treat
# hours at other branches as hours at the coach's main branch.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0047_teaching_branch.sql
# First upgrade to encrypted member IDs (decision 119). Check before applying 0048.
# If the count is nonzero, stop. Arrange encryption of any existing plaintext before proceeding.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM members WHERE id_number IS NOT NULL;'
# After confirming zero, provision PERSONAL_DATA_KEY as above and back up the database.
# Apply 0048 before the API. No db-setup rerun is needed for this migration.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0048_encrypted_id_number.sql
# Deploy the API before admin-web. The old API silently ignores ID input.
# On rollback keep 0048 and the key. The old API leaves this field untouched.
# Decision 53: from this release group classes are CLOSED for every gym unless switched on.
# Members can no longer book group classes or see the timetable; existing bookings still
# work (cancel, attendance, auto-close). A manager can reopen them under 系統設定 → 開放團課.
# To keep them open for a gym with no gap, run this before starting the new version:
#   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "UPDATE tenants SET settings = coalesce(settings, '{}'::jsonb)
#     || jsonb_build_object('system', coalesce(settings->'system', '{}'::jsonb)
#     || jsonb_build_object('bookingSettings', coalesce(settings#>'{system,bookingSettings}', '{}'::jsonb)
#     || '{\"groupClassesEnabled\": true}'::jsonb)) WHERE slug = '<gym-slug>';"
#    0009 also links users.employee_id to employees and converts flat job-title
#    permissions ({"members": true}) to { module: { action: true } }. Re-run safe.
#    A flat module `true` becomes create/read/update WITHOUT delete; only {"all": true}
#    gets delete. Before running, review what each title has today:
#      psql "$DATABASE_URL" -c "SELECT name, permissions_config FROM job_titles ORDER BY level DESC;"
#    and afterwards grant delete per title in 職位管理 where it is wanted.

# Tenant management (/admin/tenants) is platform-only: role super_admin.
# Existing admin accounts are tenant admins and will see 「需要平台管理員權限」.
# Migration 0015 detaches existing platform operators and revokes their old
# tenant-linked sessions. Rotate any platform password previously controlled by
# a tenant. For a new operator, provision a dedicated account with a fresh
# Argon2id password hash through a trusted database connection.
# In an interactive psql session:
#   \prompt 'Platform operator email: ' operator_email
#   \prompt 'Argon2id password hash: ' operator_hash
#   INSERT INTO users (email, password_hash, role, email_verified)
#   VALUES (lower(:'operator_email'), :'operator_hash', 'super_admin', true);

# Install the nullable audit columns and remove foreign keys before schema push.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ../drizzle/migrations/0028_audit_log.sql

# 3. Apply the schema. One db:push covers every schema change since the old version:
#    - members/contracts/payments.tenant_id NOT NULL      (#116)
#    - payments.receipt_no widened varchar(30) -> (100)   (#112)
#    - payments.status added, existing rows = COMPLETED   (#119)
#    - performance_reviews.overall_score decimal(5,2)     (#131)
#    - bookings.override_reason / override_by added (NULL) (#136)
#    - check_ins: idx_check_ins_member_id replaced by
#      idx_check_ins_member_time (member_id, check_in_time) (#13; built in step 2)
#    - contracts.transferred_from_contract_id added (NULL, FK -> contracts.id): contract transfer
#    - revenue_targets table created (empty; set targets in the war room)
#    - otp_tokens/otp_send_logs.identifier varchar(255)  (applied by 0010 above;
#      if db:push still lists `truncate table "otp_send_logs"`, 0010 was skipped)
bun run db:push
```

Verify:

```bash
# payments.status exists, and no legacy rows are left without a tenant
psql "$DATABASE_URL" -c "SELECT column_name, data_type, character_maximum_length FROM information_schema.columns WHERE table_name = 'payments' AND column_name IN ('status', 'receipt_no', 'tenant_id');"
psql "$DATABASE_URL" -c "SELECT count(*) AS payments_without_status_or_tenant FROM payments WHERE status IS NULL OR tenant_id IS NULL;"   # expect 0
psql "$DATABASE_URL" -c "SELECT numeric_precision, numeric_scale FROM information_schema.columns WHERE table_name = 'performance_reviews' AND column_name = 'overall_score';"   # expect 5, 2
psql "$DATABASE_URL" -c "SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'bookings' AND column_name IN ('override_reason', 'override_by');"   # expect 2 rows (text, uuid)
psql "$DATABASE_URL" -c "SELECT c.relname, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname LIKE 'idx_check_ins_member%';"   # expect idx_check_ins_member_time and idx_check_ins_member_branch_time, both valid
psql "$DATABASE_URL" -c "SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'contracts' AND column_name = 'transferred_from_contract_id';"   # expect 1 row (uuid)
psql "$DATABASE_URL" -c "SELECT count(*) FROM revenue_targets;"   # table exists (0 rows on a fresh upgrade)
psql "$DATABASE_URL" -c "SELECT table_name, character_maximum_length FROM information_schema.columns WHERE table_name IN ('otp_tokens', 'otp_send_logs') AND column_name = 'identifier';"   # expect 255, 255
```

The first query must list `status` (varchar 20), `receipt_no` (varchar 100) and
`tenant_id`, and the bookings query must return both override columns. If `db:push` fails on NULL `tenant_id`, you skipped step 1.

The supported Hono upgrade procedure uses the explicit SQL files above and `bun run db:push`. The historical journal lists only 0000. Files 0000 and 0003 describe an earlier schema and have already been superseded on installations running the current Hono schema.

Booking idempotency responses are retained for seven days. The hourly cleanup removes expired records.

- [ ] The Compose `db-setup` service installs the audit triggers and the API's restricted database login on every `docker compose up`; it is safe to repeat. Outside Compose, run `bun run postdb:push` from `backend/` as the schema owner, with `APP_DB_USER` and `APP_DB_PASSWORD` set to create that login.
- [ ] Set `APP_DB_PASSWORD` in the production `.env`; `docker-compose.prod.yml` refuses to start without it. In production the API connects as `APP_DB_USER` (default `gym_app`), which can read and write rows but cannot disable triggers or change `audit_logs`. `DB_USER` owns the schema and is used only by `db-setup` and manual migrations.
- [ ] In production the API refuses to start while any audit trigger is missing, or while the database lacks a column the code expects (a schema change deployed without its file from `drizzle/migrations/`). The error names what is missing.
- [ ] First deployment only: create the first accounts. The seed script refuses to run in production, and no API can create the first login.
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm --no-deps \
    -e TENANT_NAME='<gym name>' -e TENANT_SLUG=<gym-slug> \
    -e ADMIN_EMAIL=<gym admin email> -e PLATFORM_EMAIL=<platform operator email> \
    api node dist/db/create-first-admin.js
  ```
  It creates the platform operator, the gym with its headquarter branch, and the gym's admin, and prints two generated passwords once. Change both after signing in. It refuses to run when any account already exists. The new gym has no job titles; add them in 職位管理 before creating staff.
- [ ] Installing the triggers takes a brief lock on every audited table, so writes can stall for up to about 5 seconds. If a write transaction is still open, the install times out after 5 seconds and `db:push` fails; nothing is changed, and running it again is safe. Prefer a quiet period.
- [ ] Capacity reference from the rehearsal (one API process, pool of 20, mixed reads, check-ins and audited writes, on a laptop VM, with the production limits of 1 CPU / 512 MB for the API and 1 CPU / 768 MB for Postgres): about 590 requests per second, no errors up to 160 concurrent requests, latency rising with queue length once the pool is full (median 27 ms at 20 concurrent, 268 ms at 160). Both containers sat at 100% of their CPU; memory peaked at 92 MB (API) and 309 MB (Postgres). Receipt PDFs under the same load: 12 requested at once all succeeded at about 5 s each, with API memory peaking at 425 MB of 512 and no out-of-memory kill; contract PDFs were not measured. Before the CPU limit the same test gave about 1,200 requests per second. Measure again on the real host. A pool of 50 gave no more throughput, so leave `DB_MAX_CONNECTIONS` at its default. Postgres allows 50 connections (`max_connections` in `docker-compose.yml`) and one API process opens up to 26 (pool 20, cron 5, LISTEN 1): raise `max_connections` before setting `DB_MAX_CONNECTIONS` above 20. Audit rows cost about 0.55 KB each.
- [ ] During the first production peak after enabling audit logging, record database connections and lock waits from `pg_stat_activity`. For the same interval, use the API logs from both replicas to record request rate, p95 latency, and timeout counts for `POST /api/check-ins` and `POST /api/member/bookings`.

Every successful `bun run db:push` also installs the audit triggers. A fresh volume is initialized from `drizzle/schema/init.sql`, which has no triggers; `db-setup` adds them before the API starts.

**Fresh database versus upgrade.** `init.sql` already matches the current schema (verified column by column against `db:push`), so a first deployment runs no SQL files from `drizzle/migrations/`: not 0028, 0029 or 0033. Those files, the notice to coaches that existing teaching materials become public (0029), and the `hr-api` retirement below apply only when upgrading a database or host that predates them. Inspect writes without application context using the following query.

```sql
SELECT resource_type, count(*)
FROM audit_logs
WHERE actor_type = 'direct_db' AND created_at >= now() - interval '1 day'
GROUP BY resource_type ORDER BY count(*) DESC;
```

On an empty database, `bun run db:push` creates the complete schema. Compose initializes a fresh volume with the equivalent generated SQL. After changing `backend/src/db/schema.ts`, regenerate it from `backend/` with `bun run --silent db:bootstrap-sql > ../drizzle/schema/init.sql`. CI compares that snapshot with the schema on every build.

### Performance score column widened

`performance_reviews.overall_score` is now `decimal(5,2)` (was `decimal(4,2)`,
which overflowed at a score of 100). `bun run db:push` applies it as an
in-place `ALTER COLUMN TYPE`; widening precision is lossless and needs no backfill.

### Booking override columns

`bookings` gains two nullable columns, `override_reason` (text) and `override_by`
(uuid, FK `users.id`, `ON DELETE SET NULL`), which record a manager+ booking made
without a valid contract (trial / make-up class). `bun run db:push` adds them; no
backfill is needed (existing rows stay NULL).

### Tenant backfill details (#109)

`members`, `contracts` and `payments` now have `tenant_id NOT NULL`. `db:push`
fails on a database that still has legacy rows with NULL `tenant_id`, so
backfill them from their branch first (take the backup below beforehand):

```bash
cd backend

# 1. Report NULL counts; changes nothing
bun run db:backfill-tenant -- --dry-run

# 2. Backfill in one transaction (no-op if step 1 found nothing)
bun run db:backfill-tenant

# 3. Apply the schema (adds the NOT NULL constraints)
bun run db:push
```

If the script exits non-zero with `BLOCKED`, the listed branches have NULL
`tenant_id`: set `branches.tenant_id` for each one by hand, then re-run from
step 1. The script never changes anything in that case.

### Payment status column

`payments.status` (`PENDING` / `COMPLETED` / `FAILED`) is added by `db:push` as
`varchar(20) NOT NULL DEFAULT 'COMPLETED'`, so every existing row is backfilled as
`COMPLETED` (all existing rows were entered by staff). No backfill script is
needed: run `bun run db:push` as usual (after `db:backfill-tenant` above).
Gateway checkouts are inserted as `PENDING`, become `COMPLETED` when the gateway
confirms them and `FAILED` when the checkout expires or cannot be created; only
`COMPLETED` rows count towards contract totals, revenue reports and exports.

### Manual Migration

```bash
# Connect to database
docker compose exec database psql -U gym_nexus -d gym_nexus

# Run SQL file
\i /path/to/migration.sql
```

### Backup Before Migration

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec backup backup.sh run     # must end with "stored off-site"
```

On the first deployment that includes the `backup` service, set it up before migrating (`docs/disaster-recovery.md`, Setup), or take a dump by hand:

```bash
docker compose exec -T database pg_dump -U gym_nexus -d gym_nexus -Fc > backup_$(date +%Y%m%d_%H%M%S).dump
```

---

## Post-deployment Verification

### Health Checks

```bash
# Backend API
curl -f https://api.example.com/health

# Admin Web
curl -f https://admin.example.com

# Member App
curl -f https://app.example.com

# Coach App
curl -f https://coach.example.com
```

### Functional Tests

1. **Admin Login**
   - Navigate to admin.example.com
   - Login with admin credentials
   - Verify dashboard loads

2. **Member Login**
   - Navigate to app.example.com
   - Request OTP
   - Verify OTP received and login works

3. **Coach Login**
   - Navigate to coach.example.com
   - Login with coach credentials
   - Verify schedule loads

### Monitor Logs

```bash
# Docker logs
docker compose logs -f api

# PM2 logs
pm2 logs gym-nexus-api
```

### Monitor PDF memory

When the API container reaches its 512 MB limit, the kernel kills a process inside it. If it kills Chromium, that PDF download fails with 「PDF 產生失敗」 and the API keeps running. If it kills the API itself, Docker restarts the container: check-ins, bookings and the admin site are unavailable for several seconds.

Check after each deployment, and daily during the first busy week. Run from `backend/`:

```bash
api=$(docker compose ps -q api)

# Out-of-memory kills in the last 24 hours: no output means none.
# Kept by the Docker daemon since it last started.
docker events --since 24h --until 0s --filter container=$api --filter event=oom

# Restarts since the container was created: should stay 0
docker inspect --format '{{.RestartCount}}' $api

# Processes killed inside the running container (Chromium included): oom_kill should be 0.
# Resets when the container restarts.
docker exec $api grep oom_kill /sys/fs/cgroup/memory.events

# Memory while downloading a contract PDF: expect a peak around 300 MiB of 512 MiB
docker stats $api
```

Do not rely on `docker inspect --format '{{.State.OOMKilled}}'`: Docker resets it to `false` as soon as the container restarts.

If any check shows a kill:

1. Check the time against `docker logs $api` and whether PDFs were being generated then. A kill with no PDF activity means the API itself is using too much memory: report it as a bug.
2. Confirm that `PDF_MAX_CONCURRENCY` is unset or `1`.
3. Raise the `api` memory limit in `docker-compose.prod.yml` (for example to `768M`), and take the same amount from the `database` limit and `shared_buffers` in `docker-compose.yml`, or move to a 4 GB VPS.

---

## Rollback Procedures

### Backend Rollback

[Later releases](#first-deployment-with-docker-compose-recommended) keep the replaced image as `gym-api:previous`. From `backend/`:

```bash
export COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
docker tag gym-api:previous gym-api:2.0
docker compose up -d --no-build --wait api
curl http://localhost:8056/health
```

This also reinstalls the audit triggers of the old version. It does not undo migrations: an additive one (a new table or nullable column) can stay, but if the release dropped or rewrote data the old version needs, restore the database as well. Check out the old commit too, or the next `up --build` brings the new version back.

Without Compose, check out the old commit, rebuild and restart (`pm2 restart gym-nexus-api`), then install the triggers again.

### Database Rollback

Follow [Procedure 1 in disaster-recovery.md](disaster-recovery.md#procedure-1-database-recovery). It stops the API first and replaces the whole database; everything written after the dump is lost. Never run `pg_restore -c` into the live database.

### Frontend Rollback

Cloudflare Pages:
1. Go to Deployments
2. Find previous successful deployment
3. Click "Rollback to this deployment"

---

## Troubleshooting

### Common Issues

#### API returns 500 error
```bash
# Check logs
docker logs gym-nexus-api --tail 100

# Check database connection
docker compose exec database pg_isready -U gym_nexus
```

#### API restarts or PDF downloads fail with 「PDF 產生失敗」
The API container may be running out of memory: see [Monitor PDF memory](#monitor-pdf-memory).

#### Database connection failed
```bash
# Verify DATABASE_URL
echo $DATABASE_URL

# Test connection
psql $DATABASE_URL -c "SELECT 1"
```

#### CORS errors
```bash
# Verify CORS_ORIGIN includes your frontend domains
# Must match exactly (including https://)
```

#### Auth not working
```bash
# Verify secrets are set
echo $SESSION_SECRET | wc -c  # Should be 64+

# Check cookie settings match domain
```

### Useful Commands

```bash
# View running containers
docker ps

# Restart API
docker restart gym-nexus-api

# Check disk space
df -h

# Check memory
free -h

# Database connections
docker compose exec database psql -U gym_nexus -c "SELECT count(*) FROM pg_stat_activity"
```

---

## Deployment Schedule

| Environment | Branch | Auto-deploy | Approval Required |
|-------------|--------|-------------|-------------------|
| Development | `develop` | Yes | No |
| Staging | `staging` | Yes | No |
| Production | `main` | No | Yes |

## Contact

- **DevOps Lead**: [Contact Info]
- **On-call Engineer**: [Contact Info]
- **Escalation**: [Contact Info]


### HR leave and makeup requests

Follow the Hono upgrade procedure above, applying SQL files 0004 through 0008 to the gym database before running `bun run db:push` from `backend/`. Fresh Compose volumes use the verified Hono schema snapshot.

The standalone HR service (`hr-service/`, image `hr-api`) was removed in decision 32; Hono serves all HR requests. If an `hr-api` container or its separate HR database is still running in production, retire it separately. A first deployment has neither: no Compose file defines them.

Hono 0004 enforces the balance constraint on new inserts and updates immediately. Historical rows can be reconciled after deployment. In the Hono database, list the affected records with the query below. Reconcile each row against its approved and pending requests, then run the validation command.

```sql
SELECT * FROM leave_balances
WHERE total_days IS NULL OR carried_over_days IS NULL OR used_days IS NULL OR pending_days IS NULL
   OR least(total_days, carried_over_days, used_days, pending_days) < 0
   OR used_days + pending_days > total_days + carried_over_days;

ALTER TABLE leave_balances VALIDATE CONSTRAINT leave_balances_valid_amounts;
```

New requests record the days reserved in each calendar year. Existing requests retain their historical start-year accounting when approved, rejected or cancelled.
