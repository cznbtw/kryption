#!/usr/bin/env bash
# deploy/update.sh: pull the latest code and restart.  bash deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."
git pull --ff-only
npm ci --omit=dev
pm2 restart rare-answer
pm2 status rare-answer
