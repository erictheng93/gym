#!/bin/sh
# Database and file backups. Setup and restore: docs/disaster-recovery.md
#
#   backup.sh loop     back up every BACKUP_INTERVAL_MINUTES, test a restore weekly
#   backup.sh run      back up once, now
#   backup.sh verify   restore the newest off-site dump into a scratch database
#   backup.sh check    container health: are the last backup and restore test recent?
set -eu
umask 077

DIR=/backups
INTERVAL=${BACKUP_INTERVAL_MINUTES:-60}
REMOTE="backup:${BACKUP_S3_BUCKET:-}"

log() { echo "$(date '+%F %T') $*"; }
die() { log "ERROR: $*" >&2; exit 1; }
need_remote() {
  [ -n "${BACKUP_S3_BUCKET:-}" ] || die "BACKUP_S3_BUCKET is not set: dumps exist only on this host"
}
# Dead man's switch (healthchecks.io style): no ping, or /fail, raises the alert
ping_monitor() {
  [ -n "${BACKUP_PING_URL:-}" ] || return 0
  wget -q -T 10 -O /dev/null "$BACKUP_PING_URL$1" || log "WARNING: monitor ping failed"
}

run() {
  file="$DIR/gym_nexus_$(date +%Y%m%d_%H%M%S).dump"
  rm -f "$DIR"/*.part
  pg_dump -Fc -f "$file.part"
  pg_restore -l "$file.part" > /dev/null
  mv "$file.part" "$file"
  # Every deletion comes after a good new copy, so failures never eat the old ones
  find "$DIR" -name '*.dump' -mmin +2880 -delete

  need_remote
  rclone copy "$file" "$REMOTE/database/hourly/"
  rclone copyto --ignore-existing "$file" "$REMOTE/database/daily/gym_nexus_$(date +%Y%m%d).dump"
  rclone delete --min-age 3d "$REMOTE/database/hourly/"
  rclone delete --min-age 90d "$REMOTE/database/daily/"

  # Uploads have random names and never change: copy new ones, never overwrite or delete
  if [ -n "${RCLONE_CONFIG_FILES_ACCESS_KEY_ID:-}" ]; then
    rclone copy --ignore-existing "files:$FILES_BUCKET" "$REMOTE/files/"
  fi
  touch "$DIR/last_backup"
  log "OK: $(basename "$file") ($(du -h "$file" | cut -f1)) stored off-site"
}

verify() {
  need_remote
  scratch="${PGDATABASE}_restore_test"
  newest=$(rclone lsf "$REMOTE/database/hourly/" | sort | tail -n 1)
  [ -n "$newest" ] || die "no off-site dump to test"
  trap 'rm -f "$DIR/restore.part"; dropdb --if-exists --force "$scratch"' EXIT

  rclone copyto "$REMOTE/database/hourly/$newest" "$DIR/restore.part"
  dropdb --if-exists --force "$scratch"
  createdb -T template0 "$scratch"
  pg_restore --exit-on-error -d "$scratch" "$DIR/restore.part"

  tables="select count(*) from information_schema.tables where table_schema = 'public'"
  live=$(psql -Atc "$tables")
  restored=$(psql -Atc "$tables" -d "$scratch")
  [ "$restored" = "$live" ] || die "$newest restored $restored tables, the live database has $live"
  for table in members contracts payments; do
    live=$(psql -Atc "select exists (select from $table)")
    restored=$(psql -Atc "select count(*) from $table" -d "$scratch")
    [ "$live" = f ] || [ "$restored" -gt 0 ] || die "$newest restored an empty $table table"
    log "restore test: $table $restored rows"
  done
  touch "$DIR/last_verify"
  log "OK: $newest restores"
}

recent() { [ -n "$(find "$DIR/$1" -mmin "-$2" 2>/dev/null)" ]; }

case "${1:-}" in
  loop)
    while :; do
      # Separate processes: `set -e` is ignored inside a function called from a condition
      if "$0" run && { recent last_verify 10080 || "$0" verify; }; then
        ping_monitor ""
      else
        log "ERROR: backup failed, retrying in $INTERVAL minutes" >&2
        ping_monitor /fail
      fi
      sleep $((INTERVAL * 60))
    done ;;
  run | verify)
    # A manual run waits for the scheduled one
    exec 9> "$DIR/.lock"
    flock 9
    "$1" ;;
  check)
    recent last_backup $((INTERVAL * 3)) || die "no off-site backup in the last $((INTERVAL * 3)) minutes"
    recent last_verify 11520 || die "no successful restore test in the last 8 days" ;;
  *) die "usage: backup.sh loop|run|verify|check" ;;
esac
