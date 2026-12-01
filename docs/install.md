# Install

EV Charger runs on any computer that is always on and sits on the same network as your station. Pick one way below.

- [Before you start](#before-you-start)
- [Docker](#docker-raspberry-pi-nas-any-linux) (Raspberry Pi, NAS, any Linux)
- [Linux with systemd](#linux-systemd)
- [macOS](#macos-launchd)
- [Run it by hand](#run-it-by-hand)
- [Set a password](#set-a-password)
- [First steps in the app](#first-steps-in-the-app)
- [Update](#update)
- [Back up and move](#back-up-and-move)
- [Uninstall](#uninstall)

## Before you start

1. **Find the station's IP address**, in your router's list of devices or in VictronConnect. Give it a fixed address (a DHCP reservation in the router), so it doesn't change after a power cut.
2. **Turn on Modbus TCP** at the station, in its settings or in VictronConnect. The app reads holding registers 5000–5025 on unit id 1, port 502.
3. **Manual mode for commands.** Start, stop and the power limit only work when the station is in manual mode. In auto or scheduled mode the station decides by itself, and the app only reads.
4. Check that the computer can reach the station: `nc -z <station-ip> 502 && echo ok`.

## Docker (Raspberry Pi, NAS, any Linux)

You need Docker with the Compose plugin.

```bash
git clone https://github.com/rtdesignstudio/ev-charger-app.git ev-charger
cd ev-charger
```

Edit `docker-compose.yml`:

```yaml
    environment:
      EVCS_HOST: 192.168.1.50   # your station's IP
      TZ: Europe/Berlin         # your time zone
```

Then:

```bash
mkdir -p data      # create it yourself: a folder Docker creates belongs to root and the app can't write to it
docker compose up -d
docker compose exec ev-charger node set-password.mjs
```

Open `http://<that-machine>:8380`.

The database, car photos and keys live in `./data` next to `docker-compose.yml`. Logs: `docker compose logs -f`.

## Linux (systemd)

You need **Node.js 25 or newer** (`node -v`). The script installs a systemd service that runs as your user and starts at boot.

```bash
git clone https://github.com/rtdesignstudio/ev-charger-app.git ev-charger
cd ev-charger
EVCS_HOST=192.168.1.50 ./install-linux.sh
node set-password.mjs
```

- Logs: `journalctl -u ev-charger -f`
- Restart: `sudo systemctl restart ev-charger`
- Data: `~/.local/share/ev-charger/`

## macOS (launchd)

You need **Node.js 25 or newer**. The script installs a LaunchAgent: it starts when you log in and restarts by itself if it stops.

```bash
git clone https://github.com/rtdesignstudio/ev-charger-app.git ev-charger
cd ev-charger
EVCS_HOST=192.168.1.50 ./install-macos.sh
node set-password.mjs
```

- Logs: `~/Library/Logs/ev-charger/`
- Restart: `launchctl kickstart -k gui/$(id -u)/ev-charger`
- Data: `~/Library/Application Support/ev-charger/`

A LaunchAgent only runs while your user is logged in. On a Mac that should run unattended, turn on automatic login, and turn off sleep in System Settings → Energy.

## Run it by hand

Good for a first try:

```bash
EVCS_HOST=192.168.1.50 node server.mjs
```

All settings are environment variables; see [Configuration](configuration.md).

## Set a password

Without a password, anyone who can open the app can also start and stop charging and change settings. Set one right after installing:

```bash
node set-password.mjs        # Docker: docker compose exec ev-charger node set-password.mjs
```

It asks for a username (default `admin`), a password of at least 8 characters, and whether the app should be **private**:

- **No** (default): anyone on your network sees the charging; every change asks for the password.
- **Yes**: nothing is visible without signing in, only the sign-in screen.

You can switch between the two later, in **Settings → App → Access**. To remove the password, run the script again and leave the password empty. No restart is needed.

## First steps in the app

1. **Settings → Rates**: the electricity price per kWh, the petrol price and the currency. Without an electricity rate, every cost shows 0.
2. **Settings → The petrol car we compare with**: its consumption in L/100 km, for the savings.
3. **Cars**: add each car with its average consumption in kWh/100 km. This gives km estimates and lets you set targets in km.
4. **Phone notifications** (optional) need the app opened over https; see [Remote access](remote-access.md).

## Update

```bash
cd ev-charger
git pull
```

Then restart:

- Docker: `docker compose up -d --build`
- Linux: `sudo systemctl restart ev-charger`
- macOS: `launchctl kickstart -k gui/$(id -u)/ev-charger`

The database is upgraded by itself on start. A daily copy is kept anyway (see below).

## Back up and move

The app keeps **a daily copy of the database** in `DATA_DIR/backup`: the last 7 days, plus one per month for the last 12 months.

To move to another computer, stop the app, copy the whole data folder (`ev.db`, `photos/`, the push keys) to the new one, then install there. Keeping the push keys means phones that already allowed notifications keep getting them.

## Uninstall

- Docker: `docker compose down`, then delete the folder (including `data/`).
- Linux: `sudo systemctl disable --now ev-charger && sudo rm /etc/systemd/system/ev-charger.service`, then delete the folder and `~/.local/share/ev-charger`.
- macOS: `launchctl bootout gui/$(id -u)/ev-charger && rm ~/Library/LaunchAgents/ev-charger.plist`, then delete the folder, `~/Library/Application Support/ev-charger` and `~/Library/Logs/ev-charger`.
