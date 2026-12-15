#!/bin/bash
set -e

# 1. Reload Nginx if installed
if command -v nginx >/dev/null 2>&1; then
  sudo nginx -t
  sudo systemctl reload nginx
fi

# 2. Build both Customer (dist/) and Admin (dist-admin/) frontends
cd ~/atech_vps_portal/public
npm run build

# 3. Reload PM2 services
cd ~/atech_vps_portal
pm2 reload atech-backend --update-env || pm2 start server.js --name atech-backend
pm2 save

echo "========================================="
echo "  ATECH PORTAL & ADMIN ONLINE & READY    "
echo "========================================="
