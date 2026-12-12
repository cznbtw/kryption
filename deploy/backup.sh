#!/usr/bin/env bash
# deploy/backup.sh: safe SQLite copy (works while the server runs), keeps 14 days.
set -euo pipefail
cd "$(dirname "$0")/.."
DB="${DB_PATH:-data/game.db}"
mkdir -p backups
sqlite3 "$DB" ".backup backups/game-$(date +%F).db"
find backups -name 'game-*.db' -mtime +14 -delete
