#!/usr/bin/env bash
# Installs EV Charger as a systemd service (Raspberry Pi, a home server…), running as the current user.
# Instalează EV Charger ca serviciu systemd, sub utilizatorul curent.
#   EVCS_HOST=192.168.1.50 ./install-linux.sh
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
NODE="$(command -v node || true)"
[[ -z "$NODE" ]] && { echo "Node.js 25+ is required: https://nodejs.org"; exit 1; }
[[ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -lt 25 ]] && { echo "Node.js 25+ is required (you have $("$NODE" -v))."; exit 1; }
HOST="${EVCS_HOST:-}"
[[ -z "$HOST" ]] && read -rp "IP address of the Victron EV Charging Station: " HOST
[[ -z "$HOST" ]] && { echo "No station address, nothing installed."; exit 1; }

sudo tee /etc/systemd/system/ev-charger.service >/dev/null <<UNIT
[Unit]
Description=EV Charger (Victron EV Charging Station)
After=network-online.target
Wants=network-online.target

[Service]
User=$(id -un)
WorkingDirectory=$DIR
Environment=EVCS_HOST=$HOST
Environment=PORT=${PORT:-8380}
ExecStart=$NODE $DIR/server.mjs
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable --now ev-charger
echo "Running: http://$(hostname -I 2>/dev/null | awk '{print $1}'):${PORT:-8380}   (logs: journalctl -u ev-charger -f)"
echo "Next: set a password for changes with   node \"$DIR/set-password.mjs\""
