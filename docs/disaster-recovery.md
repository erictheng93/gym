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

**Nothing in this repository makes backups.** No backup job, WAL archiving or snapshot ships with it. Until the operator sets up the jobs under [Backup Strategy](#backup-strategy), a lost database or server cannot be recovered. The recovery points below apply only once those jobs run.

| Data Type | RPO with the setup below | Backup Frequency |
|-----------|--------------------------|------------------|
| Database | up to 24 hours | Daily `pg_dump`, copied off the host |
| Files in R2 | up to 24 hours | Daily copy to a second bucket |
| Configuration | last commit (`.env` is not in Git) | Git; store `.env` separately |
| Logs | not backed up | Docker log rotation (`docker-compose.prod.yml`) |

A shorter database recovery point needs WAL archiving or more frequent dumps; neither is provided here.

---

## Backup Strategy

The commands in this document run from `backend/` on the API host, with the production Compose files selected once per shell:

```bash
cd /opt/gym-nexus/backend   # wherever the repository is checked out
export COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
```

The database service is `database`, the API service is `api`, and the database and its owner are both `gym_nexus` (change the commands if `.env` sets `DB_USER` / `DB_DATABASE` differently).

### Database Backups

Set this up on the host: save the script as `/opt/scripts/backup-database.sh`, make it executable, create `/backups/database`, and configure an `rclone` remote (here `r2:`) with a private bucket for backups.

```bash
#!/bin/bash
# /opt/scripts/backup-database.sh
set -euo pipefail
umask 077
cd /opt/gym-nexus/backend
FILE=/backups/database/gym_nexus_$(date +%Y%m%d_%H%M%S).dump

docker compose exec -T database pg_dump -U gym_nexus -d gym_nexus -Fc > "$FILE.part"
docker compose exec -T database pg_restore -l < "$FILE.part" > /dev/null   # readable archive?
mv "$FILE.part" "$FILE"

rclone copy "$FILE" r2:gym-nexus-backups/database/                      # off the host
find /backups/database -name '*.dump' -mtime +30 -delete                # local: 30 days
rclone delete --min-age 90d r2:gym-nexus-backups/database/              # remote: 90 days
```

```bash
# crontab -e (daily at 02:00)
0 2 * * * /opt/scripts/backup-database.sh >> /var/log/gym-backup.log 2>&1
```

Cron does not report failures by itself: alert when the newest remote dump is older than a day. Run the [restore test](#backup-verification-checklist) monthly.

### File Backups

Where files live depends on the configuration (`backend/src/services/files.ts`):

- **Object storage configured** (R2 credentials): files are in the `R2_BUCKET` bucket (default `gym-nexus-files`), not on the server. The database holds only their records, so back up both.
- **Not configured:** only contract signatures and signed contract PDFs can be stored, inside PostgreSQL, so the database dump covers them. Other uploads are refused.

```bash
# Daily, after the database backup. `copy` keeps objects that were deleted from the source.
rclone copy r2:gym-nexus-files r2:gym-nexus-files-backup
```

### Configuration Backups

All configuration is version controlled in Git:

```bash
# Critical files tracked
backend/.env.example
backend/docker-compose.yml
backend/docker-compose.prod.yml
backend/src/db/schema.ts      # Drizzle schema
drizzle/                      # init.sql and migration files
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

#### From Daily Backup

Everything written after the dump was taken is lost.

```bash
# 1. Stop application
docker compose stop api

# 2. Drop and recreate database
docker compose exec -T database dropdb -U gym_nexus --maintenance-db=postgres --force gym_nexus
docker compose exec -T database createdb -U gym_nexus --maintenance-db=postgres -T template0 gym_nexus

# 3. Restore from backup (rclone copy it back from r2:gym-nexus-backups/database/ if needed)
docker compose exec -T database pg_restore -U gym_nexus -d gym_nexus \
  < /backups/database/gym_nexus_YYYYMMDD_HHMMSS.dump

# 4. Run any pending migrations
# Follow the Hono upgrade steps in deployment-runbook.md#database-migrations.

# 5. Verify restoration
docker compose exec -T database psql -U gym_nexus -d gym_nexus \
  -c "SELECT COUNT(*) FROM members;"

# 6. Restart application (runs db-setup first: audit triggers and the API's role)
docker compose up -d

# 7. Verify health
curl https://api.example.com/health
```

Point-in-time recovery is not available: this repository configures no WAL archiving.

### Procedure 2: Complete Server Recovery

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
# Copy .env from secure backup location
scp backup-server:/secure/gym-nexus/.env .
export COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml

# 5. Fetch the newest database dump
rclone lsf r2:gym-nexus-backups/database/
rclone copy r2:gym-nexus-backups/database/gym_nexus_YYYYMMDD_HHMMSS.dump .

# 6. Start services
docker compose up -d

# 7. Restore database
docker compose stop api
docker compose exec -T database pg_restore -U gym_nexus -d gym_nexus -c \
  < gym_nexus_YYYYMMDD_HHMMSS.dump
docker compose up -d   # db-setup runs again

# The dump carries the audit triggers and the immutability trigger. pg_restore reports ignored
# errors for objects that -c could not drop on a fresh schema, and for grants to the API's role
# if that role does not exist yet; the db-setup service (run by `up -d`) recreates the role and grants.
# Rehearsed 2026-12-11: row counts, 54 audit triggers and audit_logs immutability were intact after restore.

# 8. Run migrations to ensure schema is current
# Follow deployment-runbook.md#database-migrations against the restored database.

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
rclone copy r2:gym-nexus-files-backup r2:gym-nexus-files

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

`SESSION_SECRET` signs nothing; rotating it ends no session.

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
| Backup Verification | Restore to test environment | All data present |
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

Run monthly to ensure backups are valid:

```bash
#!/bin/bash
# verify-backups.sh
cd /opt/gym-nexus/backend
export COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml

echo "=== Backup Verification Report ==="
echo "Date: $(date)"
echo

# 1. Check latest database backup exists
LATEST_DB=$(ls -t /backups/database/*.dump | head -1)
if [ -z "$LATEST_DB" ]; then
  echo "ERROR: No database backup found!"
  exit 1
fi
echo "Latest DB backup: $LATEST_DB"
echo "Size: $(du -h $LATEST_DB | cut -f1)"
echo "Age: $(stat -c %y $LATEST_DB)"

# 2. Verify backup integrity
echo
echo "Verifying backup integrity..."
docker compose exec -T database pg_restore -l < $LATEST_DB > /dev/null
if [ $? -eq 0 ]; then
  echo "Backup integrity: OK"
else
  echo "ERROR: Backup corrupted!"
  exit 1
fi

# 3. Test restore to temporary database
echo
echo "Testing restore..."
docker compose exec -T database dropdb -U gym_nexus --maintenance-db=postgres --if-exists gym_nexus_restore_test
docker compose exec -T database createdb -U gym_nexus --maintenance-db=postgres -T template0 gym_nexus_restore_test

docker compose exec -T database \
  pg_restore -U gym_nexus -d gym_nexus_restore_test < $LATEST_DB 2>&1

if [ $? -eq 0 ]; then
  echo "Restore test: OK"
else
  echo "WARNING: Restore had errors (check manually)"
fi

# 4. Verify data counts
echo
echo "Data verification:"
docker compose exec -T database psql -U gym_nexus -d gym_nexus_restore_test \
  -c "SELECT 'members' as table_name, COUNT(*) as count FROM members
      UNION ALL
      SELECT 'contracts', COUNT(*) FROM contracts
      UNION ALL
      SELECT 'bookings', COUNT(*) FROM bookings;"

# 5. Cleanup
docker compose exec -T database dropdb -U gym_nexus --maintenance-db=postgres gym_nexus_restore_test

echo
echo "=== Verification Complete ==="
```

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
