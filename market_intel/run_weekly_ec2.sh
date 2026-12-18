#!/usr/bin/env bash
set -euo pipefail

INTEL_CODE_DIR="/home/admin/life_journey/market_intel"
INTEL_DATA_DIR="/home/admin/pickleball-intel/data"
LOG_DIR="/home/admin/pickleball-intel/logs"
DB_PATH="$INTEL_DATA_DIR/reclub_kl.db"
LOCK_FILE="/tmp/pickleball_market_weekly.lock"

mkdir -p "$INTEL_DATA_DIR" "$LOG_DIR"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "[$(date -u +%FT%TZ)] Weekly club discovery already running. Exiting."
  exit 0
fi

LOG_FILE="$LOG_DIR/weekly_$(TZ=Asia/Kuala_Lumpur date +%Y-%m-%d).log"
exec > >(tee -a "$LOG_FILE") 2>&1

echo "=== [$(TZ=Asia/Kuala_Lumpur date '+%Y-%m-%d %H:%M:%S MYT')] Starting weekly club discovery ==="
python3 "$INTEL_CODE_DIR/discover_clubs.py" --db "$DB_PATH" --max-workers 4 --delay 0.3
echo "=== [$(TZ=Asia/Kuala_Lumpur date '+%Y-%m-%d %H:%M:%S MYT')] Weekly club discovery complete ==="
