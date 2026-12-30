# Gym Nexus Environment Variables Reference

> ⚠️ **Updated for Hono.js + Drizzle ORM architecture**
>
> 本文件已更新為新架構。完整的環境變數範例請參考 [`/backend/.env.example`](../backend/.env.example)

## Quick Reference

### Backend (`/backend/.env`)

```env
# Database
DATABASE_URL=postgresql://postgres:postgres@localhost:15432/gym_nexus

# Server
PORT=8056
NODE_ENV=development
ENABLE_CRON=true

# Auth Secrets
SESSION_SECRET=your-session-secret-min-32-chars
MEMBER_JWT_SECRET=your-member-jwt-secret-min-32-chars
COACH_JWT_SECRET=your-coach-jwt-secret-min-32-chars
CHECKIN_QR_SECRET=your-checkin-qr-secret-min-32-chars

# Sensitive personal data encryption (member IDs, coach notes, class health notes,
# PostgreSQL-stored contract signatures/PDFs, branch Mitake passwords). Required in production.
# Generate once with openssl rand -hex 32.
# Keep in a password manager separate from database backups. Reuse the same key on restore.
PERSONAL_DATA_KEY=

# CORS
CORS_ORIGIN=http://localhost:3001,http://localhost:3002,http://localhost:3003
```

### Frontend (`/frontend/apps/*/env`)

```env
API_BASE_URL=http://localhost:8056
```

---

## Complete Environment Variables

### Database

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `DATABASE_URL` | **Yes** | - | PostgreSQL connection string |

**Format:** `postgresql://USER:PASSWORD@HOST:PORT/DATABASE`

**Example:**
```
DATABASE_URL=postgresql://postgres:postgres@localhost:15432/gym_nexus
```

### Proxy / client address

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `TRUST_PROXY` | In production | unset (no proxy trusted) | Number of reverse proxies in front of the API that append to `X-Forwarded-For`; `true` = 1. Rate limits key on the client address taken from it. Production (Cloudflare Tunnel) uses `1`. See [deployment-runbook.md](./deployment-runbook.md#client-address-behind-the-proxy-trust_proxy). |

### Authentication

Set `TENANT_SLUG` to the deployment’s `tenants.slug` for the coach and admin apps. The coach app and its API default to `gym-nexus`.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `SESSION_SECRET` | No | - | Signs nothing today: staff sessions are random tokens stored (as SHA-256) in the `sessions` table, so rotating this does not log anyone out. The API checks that `CHECKIN_QR_SECRET` and `PERSONAL_DATA_KEY` differ from it. To end staff sessions see [disaster-recovery.md](./disaster-recovery.md#procedure-5-security-breach-response). |
| `MEMBER_JWT_SECRET` | **Yes** | - | Member app JWT secret (min 32 chars) |
| `COACH_JWT_SECRET` | **Yes** | - | Coach app JWT secret (min 32 chars) |
| `CHECKIN_QR_SECRET` | **Yes** (production) | dev fallback outside production | HMAC key for the signed 30 s member check-in QR (min 32 chars; must differ from `MEMBER_JWT_SECRET`, `COACH_JWT_SECRET`, `SESSION_SECRET`; the API refuses to start in production otherwise). Rotating it only invalidates QR codes already on screen. |
| `PERSONAL_DATA_KEY` | **Yes** (production) | development key outside production | 64 hex digits for AES-256-GCM encryption of member IDs, coach notes, class health notes, legacy contract text and signature strokes, PostgreSQL-stored contract signatures/PDFs, and branch Mitake passwords. Generate once with `openssl rand -hex 32`. Keep separate from signing secrets, `BACKUP_ENCRYPTION_KEY`, and backups. Losing it makes encrypted records unrecoverable. |

**Generate secrets:**
```bash
openssl rand -hex 32
```

### Email (SMTP)

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `SMTP_HOST` | If sending email | - | SMTP server host; empty disables sending (emails are skipped with a warning) |
| `SMTP_PORT` | No | `587` | SMTP port |
| `SMTP_USER` | If using SMTP | - | SMTP username |
| `SMTP_PASSWORD` | If using SMTP | - | SMTP password |
| `SMTP_SECURE` | No | `false` | Use TLS |
| `SMTP_FROM` | No | `noreply@example.com` | From address (e.g., `Gym Nexus <noreply@example.com>`) |

> The Docker Compose files still accept the legacy `EMAIL_SMTP_*` / `EMAIL_FROM` names as a fallback; rename them when convenient.

### Push Notifications (VAPID)

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `VAPID_PUBLIC_KEY` | If using Push | - | VAPID public key |
| `VAPID_PRIVATE_KEY` | If using Push | - | VAPID private key |
| `VAPID_SUBJECT` | If using Push | - | VAPID subject (mailto:) |

**Generate VAPID keys:**
```bash
npx web-push generate-vapid-keys
```

### SMS (Mitake - Taiwan)

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `MITAKE_USERNAME` | Production (member phone OTP) | - | Mitake username |
| `MITAKE_PASSWORD` | Production (member phone OTP) | - | Mitake password |
| `MITAKE_API_URL` | No | `https://smsapi.mitake.com.tw/...` | API endpoint |

Member phone OTP (login, phone change, complete-profile) has no other channel:
without Mitake credentials (env or per-branch) production answers
`503 SMS_UNAVAILABLE`. See [deployment-runbook.md](deployment-runbook.md#member-phone-otp-sms-mitake_-and-gym-scope-tenant_slug).

### Member app

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `TENANT_SLUG` | Yes (production) | branding: `gym-nexus`; OTP login: unscoped | `tenants.slug` of the gym this deployment serves; used for branding and to scope OTP login (read at build time for OTP; `NUXT_PUBLIC_TENANT_SLUG` overrides it at runtime) |

### Payment Gateways

#### Stripe

| Variable | Required | Description |
|----------|----------|-------------|
| `STRIPE_SECRET_KEY` | If using Stripe | Secret API key |
| `STRIPE_WEBHOOK_SECRET` | If using Stripe | Webhook signing secret |

#### ECPay (Taiwan - 綠界)

| Variable | Required | Description |
|----------|----------|-------------|
| `ECPAY_MERCHANT_ID` | If using ECPay | Merchant ID |
| `ECPAY_HASH_KEY` | If using ECPay | Hash key |
| `ECPAY_HASH_IV` | If using ECPay | Hash IV |

#### LINE Pay

| Variable | Required | Description |
|----------|----------|-------------|
| `LINEPAY_CHANNEL_ID` | If using LINE Pay | Channel ID |
| `LINEPAY_CHANNEL_SECRET` | If using LINE Pay | Channel secret |

### File Storage (Cloudflare R2)

For object storage, configure a private R2 bucket with read, write and delete access. When object storage is unconfigured, contract signatures up to 512 KiB and signed PDFs up to 10 MiB are stored in PostgreSQL. For local object storage, set `S3_COMPATIBLE_ENDPOINT` to the MinIO URL and supply its credentials in `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `R2_ACCOUNT_ID` | If using R2 | - | Cloudflare account ID |
| `R2_ACCESS_KEY_ID` | For object storage | - | R2 or local S3 access key |
| `R2_SECRET_ACCESS_KEY` | For object storage | - | R2 or local S3 secret |
| `R2_BUCKET` | No | `gym-nexus-files` | Bucket name |

Object storage downloads use short-lived signed URLs after the API checks access. Disable anonymous reads on the storage bucket. The API serves database-backed files directly after the same access check.

> The Docker Compose files still accept the legacy `S3_ACCESS_KEY` / `S3_SECRET_KEY` / `S3_BUCKET` as a fallback. `S3_ENDPOINT` and `S3_REGION` are no longer used: set `R2_ACCOUNT_ID` instead.

### Backups

Read by the `backup` service in `docker-compose.prod.yml`; setup is in [disaster-recovery.md](disaster-recovery.md#setup).

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `BACKUP_S3_BUCKET` | Production | - | Private bucket for backups only |
| `BACKUP_S3_ENDPOINT` | Production | - | S3 endpoint URL of that bucket |
| `BACKUP_S3_ACCESS_KEY_ID` | Production | - | Key limited to that bucket |
| `BACKUP_S3_SECRET_ACCESS_KEY` | Production | - | Its secret |
| `BACKUP_ENCRYPTION_KEY` | Off-site backups | - | 64 hex digits for encrypting database dumps and file copies before upload. Generate separately with `openssl rand -hex 32`. Never reuse `PERSONAL_DATA_KEY`. Save in a password manager outside the bucket and keep old keys for at least 90 days after rotation. |
| `BACKUP_S3_PROVIDER` | No | `Cloudflare` | rclone provider name, or `Other` |
| `BACKUP_S3_REGION` | No | `auto` | Bucket region |
| `BACKUP_PING_URL` | Recommended | - | Monitoring URL pinged after each backup |
| `BACKUP_INTERVAL_MINUTES` | No | `60` | Time between backups |

### OAuth Providers

#### Google

| Variable | Required | Description |
|----------|----------|-------------|
| `GOOGLE_CLIENT_ID` | If using Google | OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | If using Google | OAuth client secret |

#### LINE Login

| Variable | Required | Description |
|----------|----------|-------------|
| `LINE_CHANNEL_ID` | If using LINE | Channel ID |
| `LINE_CHANNEL_SECRET` | If using LINE | Channel secret |

#### Apple Sign In

| Variable | Required | Description |
|----------|----------|-------------|
| `APPLE_CLIENT_ID` | If using Apple | Client ID |
| `APPLE_CLIENT_SECRET` | If using Apple | Signed Apple client-secret JWT for the token endpoint |

### CORS

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `CORS_ORIGIN` | **Yes*** | - | Comma-separated allowed origins |

*Required in production

**Example:**
```
CORS_ORIGIN=https://admin.example.com,https://app.example.com,https://coach.example.com
```

### Frontend URLs

| Variable | Required | Description |
|----------|----------|-------------|
| `MEMBER_APP_URL` | In production | Public member app origin for OAuth callbacks and email links |
| `ADMIN_APP_URL` | No | Admin app URL |
| `COACH_APP_URL` | No | Coach app URL |

---

## Port Configuration

| Service | Development | Production |
|---------|-------------|------------|
| API | 8056 | 8056 |
| PostgreSQL | 15432 | 15432 |
| Admin Web | 3001 | - |
| Member App | 3002 | - |
| Coach App | 3003 | - |

---

## Security Best Practices

1. **Never commit `.env` files** - Use `.env.example` as template
2. **Use strong secrets** - Minimum 32 characters, randomly generated
3. **Rotate secrets regularly** - Especially in production
4. **Use different secrets per environment** - Dev, staging, production
5. **Restrict CORS origins** - Only allow your domains in production
