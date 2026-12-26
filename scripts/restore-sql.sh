#!/usr/bin/env bash
# Turn a backup made by scripts/backup.sh into SQL for a NEW, empty D1 database
# that already has the migrations applied. It only writes a file; see
# docs/DEPLOY-ciunowicz.md for the whole restore.
#
#   ./scripts/restore-sql.sh backups/d1/orange-inbox-<time>.sqlite restore.sql
set -euo pipefail

DB=${1:?usage: restore-sql.sh BACKUP.sqlite OUT.sql}
OUT=${2:?usage: restore-sql.sh BACKUP.sqlite OUT.sql}
umask 077

# Ordinary tables only. The full-text index is left out because the triggers on
# messages rebuild it as the rows go in.
tables=$(sqlite3 "$DB" "
  SELECT name FROM pragma_table_list
   WHERE schema = 'main' AND type = 'table'
     AND name NOT LIKE 'sqlite\_%' ESCAPE '\\'
     AND name NOT LIKE '\_cf\_%' ESCAPE '\\'
     AND name <> 'd1_migrations'
   ORDER BY name")

{
  echo "PRAGMA defer_foreign_keys = ON;"
  # Migrations can seed rows; the backup's own copies replace them.
  for t in $tables; do echo "DELETE FROM \"$t\";"; done
  for t in $tables; do
    cols=$(sqlite3 "$DB" "SELECT group_concat('\"' || name || '\"', ',') FROM pragma_table_info('$t')")
    vals=$(sqlite3 "$DB" "SELECT group_concat('quote(\"' || name || '\")', ' || '','' || ') FROM pragma_table_info('$t')")
    sqlite3 "$DB" "SELECT 'INSERT INTO \"$t\" ($(printf %s "$cols" | sed "s/'/''/g")) VALUES (' || $vals || ');' FROM \"$t\" ORDER BY rowid" 2>/dev/null \
      || sqlite3 "$DB" "SELECT 'INSERT INTO \"$t\" ($cols) VALUES (' || $vals || ');' FROM \"$t\""
  done
} > "$OUT"

echo "Wrote $OUT ($(grep -c '^INSERT' "$OUT") rows)"
