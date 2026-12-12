#!/usr/bin/env bash
# deploy/setup.sh: one-time setup of a fresh Ubuntu 24.04 EC2 instance.
# Run from the cloned repo:  bash deploy/setup.sh
set -euo pipefail
cd "$(dirname "$0")/.."

sudo apt update && sudo apt upgrade -y
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs nginx git build-essential sqlite3
sudo npm install -g pm2

# 1 GB RAM on t3.micro: add 1 GB swap so npm installs do not run out of memory.
if [ ! -f /swapfile ]; then
  sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile
  sudo mkswap /swapfile && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
fi

npm ci --omit=dev

sudo cp deploy/nginx.conf /etc/nginx/sites-available/rare-answer
sudo ln -sf /etc/nginx/sites-available/rare-answer /etc/nginx/sites-enabled/rare-answer
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx

pm2 start ecosystem.config.js
pm2 save
# Make PM2 start on boot (runs the command pm2 would print).
sudo env PATH="$PATH:/usr/bin" "$(command -v pm2)" startup systemd -u "$USER" --hp "$HOME"

# Nightly DB backup at 03:00 server time.
# Auto-deploy: every minute, pull and restart if origin/main changed.
( crontab -l 2>/dev/null | grep -v -e deploy/backup.sh -e deploy/autoupdate.sh
  echo "0 3 * * * bash $PWD/deploy/backup.sh"
  echo "* * * * * bash $PWD/deploy/autoupdate.sh" ) | crontab -

echo "Done. Open http://<this server's public IP>/"
