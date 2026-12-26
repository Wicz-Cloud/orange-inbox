#!/usr/bin/env bash
# Copy everything the app stores to a local folder: the D1 database as a SQLite
# file, plus the raw mail and attachments in R2. Safe to run daily from cron.
#
#   ./scripts/backup.sh /path/to/backups
#
# Needs: sqlite3; wrangler auth (`npx wrangler login`, or CLOUDFLARE_API_TOKEN
# and CLOUDFLARE_ACCOUNT_ID); and, for R2, rclone with a remote named "r2" (see
# docs/DEPLOY-ciunowicz.md). The backup holds all your mail unencrypted.
#
# RCLONE_REMOTE  rclone remote name (default r2); "" skips R2.
# KEEP_DAYS      how long to keep database copies (default 30).
set -euo pipefail

DEST=${1:?usage: backup.sh DEST_DIR}
REMOTE=${RCLONE_REMOTE-r2}
KEEP_DAYS=${KEEP_DAYS:-30}
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

umask 077
mkdir -p "$DEST/d1"
DEST=$(cd "$DEST" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# The plain export refuses databases with a full-text index, which this has. The
# sqlite3_cli_only format is remote-only, so scripts/test-db.sh passes its own
# dump in D1_DUMP_FILE.
if [ -n "${D1_DUMP_FILE:-}" ]; then
  cp "$D1_DUMP_FILE" "$work/dump.sql"
else
  (cd "$ROOT/email-worker" && npx wrangler d1 export orange-inbox --remote \
    --skip-confirmation --compatibility sqlite3_cli_only --output "$work/dump.sql" >/dev/null)
fi

# Load it now: a dump that doesn't load is not a backup.
sqlite3 -bail "$work/db.sqlite" < "$work/dump.sql" >/dev/null
[ "$(sqlite3 "$work/db.sqlite" 'PRAGMA integrity_check')" = ok ] || {
  echo "backup failed: the exported database is corrupt" >&2
  exit 1
}
messages=$(sqlite3 "$work/db.sqlite" 'SELECT COUNT(*) FROM messages')
out="$DEST/d1/orange-inbox-$(date -u +%Y%m%dT%H%M%SZ).sqlite"
mv "$work/db.sqlite" "$out"
echo "Database: $out ($messages messages)"

if [ -n "$REMOTE" ]; then
  # copy, not sync: mail deleted in the app stays in the backup.
  for bucket in orange-inbox-raw orange-inbox-attachments; do
    rclone copy "$REMOTE:$bucket" "$DEST/r2/$bucket"
    echo "Files: $DEST/r2/$bucket"
  done
fi

find "$DEST/d1" -name 'orange-inbox-*.sqlite' -mtime "+$KEEP_DAYS" -delete
