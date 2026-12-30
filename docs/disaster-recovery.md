# Gym Nexus Disaster Recovery Plan

> **Updated for Hono.js + Drizzle ORM architecture**

This document outlines procedures for recovering from various disaster scenarios affecting the Gym Nexus platform.

## Table of Contents

1. [Recovery Objectives](#recovery-objectives)
2. [Backup Strategy](#backup-strategy)
3. [Disaster Scenarios](#disaster-scenarios)
4. [Recovery Procedures](#recovery-procedures)
5. [Testing Schedule](#testing-schedule)
6. [Contact Information](#contact-information)

---

## Recovery Objectives

### Recovery Time Objective (RTO)

| Severity | Target RTO | Description |
|----------|------------|-------------|
| Critical | 1 hour | Complete system outage |
| High | 4 hours | Major feature unavailable |
| Medium | 24 hours | Minor feature degradation |
| Low | 72 hours | Non-critical functionality |

### Recovery Point Objective (RPO)

The `backup` service in `docker-compose.prod.yml` needs both `BACKUP_S3_*` and `BACKUP_ENCRYPTION_KEY` for [off-site backups](#setup). Until then the container is `unhealthy` and losing the server loses all local dumps.

| Data Type | RPO | Backup Frequency |
|-----------|-----|------------------|
| Database | about 1 hour | Hourly `pg_dump` (`BACKUP_INTERVAL_MINUTES`), copied off the host |
| Files in R2 | about 1 hour | Copied to the backup bucket with each dump |
| Configuration | last commit (`.env` is not in Git) | Git; store `.env` separately |
| Logs | not backed up | Docker log rotation (`docker-compose.prod.yml`) |

A shorter recovery point needs WAL archiving, which is not configured.

---

## Backup Strategy

The commands in this document run from `backend/` on the API host, with the production Compose files selected once per shell:

```bash
cd /opt/gym-nexus/backend   # wherever the repository is checked out
export COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
```

The database service is `database`, the API service is `api`, and the database and its owner are both `gym_nexus` (change the commands if `.env` sets `DB_USER` / `DB_DATABASE` differently).

### How it works

`backend/backup/backup.sh` runs in the `backup` container and, every hour:

1. dumps the database, checks that the archive is readable and keeps two days of dumps in the `db_backups` volume;
2. uploads it to `database/hourly/` (kept 3 days); the first dump of each day also goes to `database/daily/` (kept 90 days);
3. copies new uploads from `R2_BUCKET` to `files/`. Existing copies are never overwritten or deleted, so files deleted in the app stay in the backup. Without R2, contract signatures and PDFs are inside PostgreSQL and the dump covers them.

The backup service encrypts dumps and file copies with rclone crypt before upload. The bucket shows the original directory names and filenames with a `.bin` suffix. The `secure:` remote handles encryption, decryption and the suffix. Local dumps and the original R2 objects are unchanged.

Once a week it downloads and decrypts the newest off-site dump, restores it into a scratch database (`<database>_restore_test`), compares it with the live one and drops it.

Old copies are deleted only after a new one has been stored.

### Setup

**Losing `BACKUP_ENCRYPTION_KEY` makes all off-site backups encrypted with it unrecoverable.** Generate a separate 64-digit hex key with `openssl rand -hex 32`. Never reuse `PERSONAL_DATA_KEY`. Save the key in a password manager, never in the backup bucket. Set `BACKUP_ENCRYPTION_KEY` in `backend/.env` for the backup service only.

After rotation, old backups still require the old key. Keep it for at least 90 days and as long as any archived files need it. Use a fresh backup bucket for the new key so existing file copies are backed up again.

1. Create a **private** bucket for backups, separate from the API's. A different Cloudflare account or another S3 provider also protects against losing the account itself.
2. Create an access key that can read and write **only that bucket**. Do not give this key to the API.
3. On R2, add a [bucket lock rule](https://developers.cloudflare.com/r2/buckets/bucket-locks/) for the prefix `database/daily/`, 30 days, so that a stolen key cannot delete the history. Keep it below 90 days or the clean-up fails.
4. Fill in `.env` (`BACKUP_S3_ENDPOINT` for R2 is `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`; for other providers also set `BACKUP_S3_PROVIDER`, an rclone provider name or `Other`, and `BACKUP_S3_REGION`).
5. For alerts, create a check at a service such as healthchecks.io (period 1 hour, grace 2 hours) and put its URL in `BACKUP_PING_URL`. It is pinged after each success and at `/fail` after a failure; silence means that the host is down. Without it, a failed backup is visible only as an `unhealthy` container.
6. Start it and confirm:

```bash
docker compose up -d --build backup
docker compose logs -f backup          # expect "stored off-site", then "restores"
docker compose exec backup backup.sh check && echo healthy
```

7. Keep a copy of `.env`, including the backup key, in a password manager. It is not in any backup, and without it the backup cannot be reached.

Other commands: `docker compose exec backup backup.sh run` (back up now, for example before a migration) and `backup.sh verify` (test a restore now).

### Encrypted personal data recovery

Generate `PERSONAL_DATA_KEY` once with `openssl rand -hex 32` for a new installation. Keep it in a password manager separate from database backups. Restore the exact key used when the backup was made on every API host before starting the API. Losing this key makes member ID numbers, coach notes, class health text, legacy contract text and signature strokes, and signed contracts (signatures and PDFs) stored in the database permanently unrecoverable. If startup rejects a restore, verify the key and backup pairing before allowing writes.

### Configuration Backups

All configuration is version controlled in Git:

```bash
# Critical files tracked
backend/.env.example
backend/docker-compose.yml
backend/docker-compose.prod.yml
backend/src/db/schema.ts      # Drizzle schema
drizzle/schema/init.sql       # Schema for a fresh database
.github/workflows/
```

---

## Disaster Scenarios

### Scenario 1: Database Corruption

**Symptoms:**
- Application errors referencing database
- Queries returning unexpected results
- PostgreSQL crash loops

**Impact:** Critical - All services affected

**Detection:**
```bash
# Check for corruption
docker compose exec -T database pg_dumpall -U gym_nexus > /dev/null
echo $?  # Non-zero indicates corruption

# Check database health
curl https://api.example.com/health | jq '.services.database'
```

### Scenario 2: Complete Server Failure

**Symptoms:**
- All services unreachable
- No SSH access
- Hosting provider outage

**Impact:** Critical - Complete outage

### Scenario 3: API Service Failure

**Symptoms:**
- API endpoints returning 500 errors
- Health check failing
- High response times

**Impact:** High - All frontends affected

**Detection:**
```bash
# Check health endpoint
curl -f https://api.example.com/health

# Check container status
docker compose ps api

# Check logs
docker compose logs api --tail 100
```

### Scenario 4: File Storage Loss

**Symptoms:**
- Missing member photos
- Missing contract documents
- 404 errors on downloads

**Impact:** High - Data loss visible to users

### Scenario 5: Security Breach

**Symptoms:**
- Unauthorized access logs
- Data exfiltration detected
- Suspicious admin activity

**Impact:** Critical - Security incident

---

## Recovery Procedures

### Procedure 1: Database Recovery

Everything written after the dump was taken is lost. Use the bucket and `BACKUP_ENCRYPTION_KEY` from the date of the dump. Set `FILE` with the `.dump` name shown by `lsf`, without `.bin`.

```bash
# 1. Stop writes, and stop new backups while the database is incomplete
docker compose stop api backup

# 2. Choose a dump (database/daily/ goes back 90 days)
docker compose run --rm backup backup.sh rclone lsf secure:database/hourly/

# 3. Download and check it, then replace the database. Stops at the first error.
docker compose run --rm -e FILE=hourly/gym_nexus_YYYYMMDD_HHMMSS.dump backup sh -ec '
  backup.sh rclone copyto "secure:database/$FILE" /tmp/restore.dump
  pg_restore -l /tmp/restore.dump > /dev/null
  dropdb --force "$PGDATABASE"
  createdb -T template0 "$PGDATABASE"
  pg_restore --exit-on-error --no-acl -d "$PGDATABASE" /tmp/restore.dump'

# 4. If the dump predates the deployed schema, apply only the pending migrations
# documented in deployment-runbook.md#database-migrations. Never replay init.sql.

# 5. Verify restoration
docker compose exec -T database psql -U gym_nexus -d gym_nexus \
  -c "SELECT COUNT(*) FROM members;"

# 6. Restore the current backup settings before restarting.
# db-setup runs first to install audit triggers, the API's role and its grants.
docker compose up -d

# 7. Verify health
curl https://api.example.com/health
```

For a local dump from the last two days, list files in step 2 with `docker compose run --rm backup ls /backups`. In step 3, keep the `hourly/` prefix in `FILE` and replace the download line with `cp "/backups/${FILE#hourly/}" /tmp/restore.dump`.

### Procedure 2: Complete Server Recovery

**Without the original `BACKUP_ENCRYPTION_KEY`, all off-site backups made with it are unrecoverable.** Retrieve it from the password manager, never from the backup bucket. After rotation, retain the previous key for at least 90 days and use it for backups made before the change.

```bash
# 1. Provision new server
# - Same specs as original
# - Same region for latency

# 2. Install Docker and dependencies
curl -fsSL https://get.docker.com | sh

# 3. Clone repository
git clone https://github.com/your-org/gym-nexus.git
cd gym-nexus/backend

# 4. Restore environment configuration
# Recreate .env from the copy in the password manager
export COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml

# 5. Start only the database
docker compose up -d database

# 6. Restore: steps 2 and 3 of Procedure 1

# 7. Check for pending migrations as in step 4 of Procedure 1.

# 8. Restore the current backup settings, then start everything
docker compose up -d --build

# 9. Files: objects in R2 are unaffected by losing the server. If the bucket itself
# was lost, see Procedure 4.

# 10. Update DNS
# Point api.example.com to new server IP

# 11. Verify all services
curl https://api.example.com/health
```

### Procedure 3: API Service Recovery

```bash
# Option A: Restart container
docker compose restart api

# Verify health
curl http://localhost:8056/health

# Option B: Rebuild and redeploy
docker compose up -d --build

# Option C: Rollback to previous version
# The image is built on the host, so check out the previous release and rebuild.
# Check first that it works with the current database schema.
git checkout PREVIOUS_RELEASE   # replace with the tag or commit
docker compose up -d --build
```

### Procedure 4: File Storage Recovery

Applies to object storage. Files kept in PostgreSQL come back with Procedure 1.

```bash
# Copy missing objects back from the backup bucket (does not delete or need an API stop)
docker compose run --rm backup sh -c \
  'backup.sh rclone copy --ignore-existing secure:files/ "files:$FILES_BUCKET"'

# Verify: open an affected photo or contract in the admin app
```

### Procedure 5: Security Breach Response

What each step ends:

| Action | Ends | Does not end |
|--------|------|--------------|
| `DELETE FROM sessions` | every staff (admin web) login, at once | member and coach tokens |
| New `MEMBER_JWT_SECRET` | all member access and refresh tokens, pending password-recovery links and in-progress social logins; phone hashes in `otp_send_logs` stop matching earlier rows | staff and coach logins |
| New `COACH_JWT_SECRET` | all coach access and refresh tokens | staff and member logins |
| New `CHECKIN_QR_SECRET` | check-in QR codes currently on screen (they expire in 30 s anyway) | any login |

`SESSION_SECRET` signs nothing. Rotating it ends no session.

**Keep `PERSONAL_DATA_KEY` unchanged during signing key rotation.** Changing it alone can block API startup and makes existing encrypted values unreadable.

If the key was exposed, pause writes and arrange a controlled migration of `members.id_number`, `coach_notes.content`, `class_records.member_condition`, `class_records.coach_notes`, `files.local_content`, `legacy_contract_documents.content`, `legacy_contract_documents.signature` and `branch_notification_config.mitake_password`. Re-encrypt each value with the new key using the same table, column and row ID, except `mitake_password`, which is bound to its `branch_id` instead of the row ID. Audit history can restore ciphertext written with the old key. Before switching all hosts together, verify reads in all eight columns (the startup check samples only signature PNGs in `files` and never checks contract PDFs or `mitake_password`) and ensure undo cannot write unreadable values back into live records. Retain the original key separately for older backups and audit history.

Immediate actions (within 15 minutes), from `backend/`:

```bash
export COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml

# 1. Forensic snapshot, before changing anything (contains personal data: keep it private)
(umask 077; docker compose exec -T database pg_dump -U gym_nexus -d gym_nexus -Fc > forensic_$(date +%s).dump)

# 2. Generate three new, different secrets and put them in .env as
#    MEMBER_JWT_SECRET, COACH_JWT_SECRET and CHECKIN_QR_SECRET
for i in 1 2 3; do openssl rand -hex 32; done

# 3. Recreate the API with the new secrets
docker compose up -d

# 4. End all staff sessions
docker compose exec -T database psql -U gym_nexus -d gym_nexus -c "DELETE FROM sessions;"

# 5. Give every platform and gym admin a new password. Staff have no self-service reset,
#    so never blank password_hash. Each new password is printed once.
for ID in $(docker compose exec -T database psql -U gym_nexus -d gym_nexus -At \
    -c "SELECT id FROM users WHERE role IN ('super_admin', 'admin')"); do
  read -r PW HASH <<< "$(docker compose run --rm --no-deps -T api node -e '
    const { hash } = require("@node-rs/argon2");
    const pw = require("crypto").randomBytes(18).toString("base64url");
    hash(pw, { memoryCost: 19456, timeCost: 2, outputLen: 32, parallelism: 1 })
      .then(h => console.log(pw + " " + h));
  ' </dev/null)"
  [ -n "$HASH" ] || { echo "hashing failed; nothing changed for $ID" >&2; break; }
  docker compose exec -T database psql -U gym_nexus -d gym_nexus -v ON_ERROR_STOP=1 -v id="$ID" -v hash="$HASH" <<'SQL'
UPDATE users SET password_hash = :'hash', token_version = token_version + 1,
  failed_attempts = 0, locked_until = NULL, updated_at = now()
WHERE id = :'id' RETURNING email, role;
SQL
  echo "password: $PW"
done

# 6. Block suspicious IPs (if identified) in the firewall/WAF
```

Then:

- Sign in as each admin, change the password, deactivate accounts you do not recognise, and reset other staff passwords from the admin app.
- To sign out members or coaches without rotating a secret, increment their `token_version` (`members`, or `users` for coaches). The API may keep accepting an old token for reads for up to 3 seconds.
- Rotate any other credential that may have leaked (database passwords, R2, SMTP, SMS, payment gateway keys, `TUNNEL_TOKEN`) at its provider and in `.env`.

Post-incident:

- Review access logs
- Check for data exfiltration
- Notify affected users if required
- File incident report

---

## Testing Schedule

### Monthly Tests

| Test | Procedure | Success Criteria |
|------|-----------|------------------|
| Backup Verification | [Checklist](#backup-verification-checklist) | Healthy, recent restore test |
| Health Check Monitoring | Verify alerts fire | Notifications received |
| Recovery Drill | Full DR procedure | Meet RTO targets |

### Quarterly Tests

| Test | Procedure | Success Criteria |
|------|-----------|------------------|
| Full DR Exercise | Complete recovery from scratch | All systems operational |
| Security Drill | Simulated breach response | Proper procedures followed |

### Annual Tests

| Test | Procedure | Success Criteria |
|------|-----------|------------------|
| Region Failover | Recover in alternate region | Services restored |
| Vendor Failure | Switch cloud providers | Business continuity |

---

## Backup Verification Checklist

The container tests a restore every week by itself. Monthly, check that this is still true:

- [ ] `docker compose ps backup` shows `healthy`
- [ ] `docker compose logs backup | grep "restore test"` shows plausible row counts
- [ ] The newest object under `database/hourly/` is less than two hours old
- [ ] The monitoring service has sent a test alert to someone who reads it
- [ ] The `.env` copy in the password manager is current

Quarterly, follow Procedure 2 on a spare machine.

---

## Contact Information

### Emergency Contacts

| Role | Name | Phone | Email |
|------|------|-------|-------|
| Incident Commander | TBD | TBD | incident@example.com |
| DevOps On-Call | TBD | TBD | devops@example.com |
| Database Admin | TBD | TBD | dba@example.com |
| Security Lead | TBD | TBD | security@example.com |

### External Contacts

| Service | Support URL | Account ID |
|---------|-------------|------------|
| Cloudflare | support.cloudflare.com | TBD |
| Sentry | sentry.io/support | TBD |

### Escalation Path

1. **Level 1** (0-15 min): On-call engineer
2. **Level 2** (15-30 min): Team lead + backup engineer
3. **Level 3** (30-60 min): Engineering manager + all hands
4. **Level 4** (60+ min): Executive notification

---

## Document Control

| Version | Date | Author | Changes |
|---------|------|--------|---------|
| 1.0 | 2024-01-15 | DevOps Team | Initial version |
| 2.0 | 2024-12-XX | DevOps Team | Updated for Hono.js architecture |

**Review Schedule:** Quarterly
**Next Review:** TBD
