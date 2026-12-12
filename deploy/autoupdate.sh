#!/usr/bin/env bash
# deploy/autoupdate.sh: run by cron every minute. Deploys only when origin/main has new commits.
# Log: ~/rare-answer/autoupdate.log
set -euo pipefail
cd "$(dirname "$0")/.."
exec 9>/tmp/rare-answer-update.lock
flock -n 9 || exit 0            # previous run still busy
git fetch -q origin main
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] && exit 0
echo "$(date '+%F %T') deploying $(git rev-parse --short origin/main)" >> autoupdate.log
bash deploy/update.sh >> autoupdate.log 2>&1
