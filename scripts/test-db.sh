#!/usr/bin/env bash
# Check, on throwaway local databases, that every migration applies and that a
# backup restores to identical data. Touches nothing in Cloudflare.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export CI=1 WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true
cd "$ROOT/email-worker"

# Each database gets its own config, because local state lives next to it.
for db in old new; do
  mkdir "$work/$db"
  cat > "$work/$db/wrangler.json" <<JSON
{ "name": "test", "compatibility_date": "2026-05-08", "d1_databases": [{ "binding": "DB",
  "database_name": "orange-inbox", "database_id": "$db", "migrations_dir": "$ROOT/db/migrations" }] }
JSON
done
migrate() { npx wrangler d1 migrations apply orange-inbox --local -c "$work/$1/wrangler.json" >/dev/null; }
execute() { npx wrangler d1 execute orange-inbox --local -c "$work/$1/wrangler.json" --file "$2" >/dev/null; }
file() { find "$work/$1" -name '*.sqlite' ! -name 'metadata.sqlite' | head -1; }

migrate old & a=$!
migrate new & b=$!
wait "$a"; wait "$b"
echo "ok: migrations apply"

cat > "$work/seed.sql" <<'SQL'
INSERT INTO domains (id, name) VALUES ('d', 'example.org');
INSERT INTO mailboxes (id, domain_id, local_part) VALUES ('m', 'd', 'bob');
INSERT INTO threads (id, mailbox_id, subject_normalized, last_message_at) VALUES ('t', 'm', 'hi', 1);
INSERT INTO messages (id, thread_id, mailbox_id, message_id_header, direction, from_addr, to_json, date, raw_r2_key, subject, text_body)
  VALUES ('x', 't', 'm', 'x@y', 'inbound', 'a@b.c', '[]', 1, 'k', 'it''s "quoted"', 'line one
line two; pelican 🍊');
INSERT INTO message_calendar_events (message_id, starts_at, raw_ics, rrule, tz) VALUES ('x', 1, 'ics', 'FREQ=DAILY', 'UTC');
SQL
execute old "$work/seed.sql"

sqlite3 "$(file old)" .dump > "$work/dump.sql"
D1_DUMP_FILE="$work/dump.sql" RCLONE_REMOTE="" "$ROOT/scripts/backup.sh" "$work/backup"
"$ROOT/scripts/restore-sql.sh" "$work"/backup/d1/*.sqlite "$work/restore.sql"
execute new "$work/restore.sql"

"$ROOT/scripts/restore-sql.sh" "$(file old)" "$work/a.sql" >/dev/null
"$ROOT/scripts/restore-sql.sh" "$(file new)" "$work/b.sql" >/dev/null
diff "$work/a.sql" "$work/b.sql"
[ "$(sqlite3 "$(file new)" "SELECT COUNT(*) FROM messages_fts WHERE messages_fts MATCH 'pelican'")" = 1 ]
echo "ok: a backup restores to identical data, search included"
