#!/usr/bin/env bash
set -euo pipefail

INTEL_CODE_DIR="/home/admin/life_journey/market_intel"
INTEL_DATA_DIR="/home/admin/pickleball-intel/data"
BACKUP_DIR="/home/admin/pickleball-intel/backups"
LOG_DIR="/home/admin/pickleball-intel/logs"
DB_PATH="$INTEL_DATA_DIR/reclub_kl.db"
SEEDS_PATH="$INTEL_CODE_DIR/seed_urls.json"
OUT_JSON="/home/admin/life_journey/market_insights_data.json"
LOCK_FILE="/tmp/pickleball_market_daily.lock"

mkdir -p "$INTEL_DATA_DIR" "$BACKUP_DIR" "$LOG_DIR"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "[$(date -u +%FT%TZ)] Another daily market run is already active. Exiting."
  exit 0
fi

LOG_FILE="$LOG_DIR/daily_$(TZ=Asia/Kuala_Lumpur date +%Y-%m-%d).log"
exec > >(tee -a "$LOG_FILE") 2>&1

echo "=== [$(TZ=Asia/Kuala_Lumpur date '+%Y-%m-%d %H:%M:%S MYT')] Starting daily collection ==="

if [ ! -f "$DB_PATH" ] && [ -f "$INTEL_CODE_DIR/seed_reclub_kl.db" ]; then
  cp "$INTEL_CODE_DIR/seed_reclub_kl.db" "$DB_PATH"
fi

python3 "$INTEL_CODE_DIR/collect_reclub_kl.py" \
  --db "$DB_PATH" \
  --seeds "$SEEDS_PATH" \
  --skip-flat-files \
  --max-workers 4 \
  --delay 0.3

echo "=== Exporting market_insights_data.json atomically ==="
python3 "$INTEL_CODE_DIR/export_market_json.py" \
  --db "$DB_PATH" \
  --out "$OUT_JSON"

echo "=== Creating compressed SQLite backup ==="
TODAY_MYT="$(TZ=Asia/Kuala_Lumpur date +%Y-%m-%d)"
BACKUP_DB="$BACKUP_DIR/reclub_kl_${TODAY_MYT}.db"
python3 -c "
import sqlite3
src = sqlite3.connect('$DB_PATH')
dst = sqlite3.connect('$BACKUP_DB')
src.backup(dst)
dst.close()
src.close()
"
gzip -f "$BACKUP_DB"
find "$BACKUP_DIR" -name "reclub_kl_*.db.gz" -mtime +30 -delete

echo "=== [$(TZ=Asia/Kuala_Lumpur date '+%Y-%m-%d %H:%M:%S MYT')] Daily market run complete ==="
