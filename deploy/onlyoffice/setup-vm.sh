#!/usr/bin/env bash
# Prepares the ONLYOFFICE VM (Ubuntu 24.04) and starts the Document Server (docs/07 §6).
# Run as root from /opt/onlyoffice after creating .env:
#   sudo APP_SERVER=10.10.0.10 ADMIN_NET=10.10.0.0/28 ./setup-vm.sh
set -euo pipefail

APP_SERVER="${APP_SERVER:?set APP_SERVER to the Windows server's LAN address, e.g. 10.10.0.10}"
ADMIN_NET="${ADMIN_NET:?set ADMIN_NET to the IT admin network allowed to SSH, e.g. 10.10.0.0/28}"
cd "$(dirname "$0")"

[[ -f .env ]] || { echo ".env missing: copy .env.example and fill it in" >&2; exit 1; }
chmod 600 .env
grep -q 'CHANGE_ME' .env && { echo ".env still contains CHANGE_ME" >&2; exit 1; }

echo "==> Docker Engine"
if ! command -v docker >/dev/null; then
  apt-get update
  apt-get install -y ca-certificates curl ufw unattended-upgrades
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi
systemctl enable --now docker

echo "==> Firewall: HTTP from the app server only, SSH from the admin network only"
ufw --force reset
ufw default deny incoming
ufw default allow outgoing
ufw allow from "$APP_SERVER" to any port 80 proto tcp
ufw allow from "$ADMIN_NET" to any port 22 proto tcp
ufw --force enable
# Docker publishes ports through iptables and bypasses ufw: also restrict at the DOCKER-USER chain.
iptables -C DOCKER-USER -p tcp --dport 80 ! -s "$APP_SERVER" -j DROP 2>/dev/null \
  || iptables -I DOCKER-USER -p tcp --dport 80 ! -s "$APP_SERVER" -j DROP
apt-get install -y iptables-persistent >/dev/null
netfilter-persistent save

echo "==> Document Server"
mkdir -p data logs lib db fonts
docker compose pull
docker compose up -d

echo "==> Waiting for /healthcheck"
for _ in $(seq 1 60); do
  if curl -fsS http://localhost/healthcheck 2>/dev/null | grep -q true; then
    echo "Document Server is ready."
    echo "On the Windows server, check:  Invoke-WebRequest http://$(hostname -I | awk '{print $1}')/healthcheck -UseBasicParsing"
    exit 0
  fi
  sleep 5
done
echo "Document Server did not become ready; see: docker compose logs documentserver" >&2
exit 1
