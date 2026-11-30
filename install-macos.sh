#!/bin/zsh
# Installs EV Charger as a launchd service for the current user (starts at login, restarts if it stops).
# Instalează EV Charger ca serviciu launchd (pornește la login, repornește singur).
#   EVCS_HOST=192.168.1.50 ./install-macos.sh
set -euo pipefail

LABEL=ev-charger
DIR="${0:A:h}"
NODE="$(command -v node || true)"
[[ -z "$NODE" ]] && { echo "Node.js 25+ is required: https://nodejs.org"; exit 1; }
[[ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -lt 25 ]] && { echo "Node.js 25+ is required (you have $("$NODE" -v))."; exit 1; }
HOST="${EVCS_HOST:-}"
[[ -z "$HOST" ]] && read "HOST?IP address of the Victron EV Charging Station: "
[[ -z "$HOST" ]] && { echo "No station address, nothing installed."; exit 1; }
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGS="$HOME/Library/Logs/ev-charger"
mkdir -p "$LOGS" "$HOME/Library/LaunchAgents"

cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$NODE</string><string>$DIR/server.mjs</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>EVCS_HOST</key><string>$HOST</string>
    <key>PORT</key><string>${PORT:-8380}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOGS/out.log</string>
  <key>StandardErrorPath</key><string>$LOGS/err.log</string>
</dict>
</plist>
PL

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Running: http://localhost:${PORT:-8380}   (logs: $LOGS)"
echo "Next: set a password for changes with   node \"$DIR/set-password.mjs\""
