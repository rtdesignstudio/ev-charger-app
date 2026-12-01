# EV Charger — for the Victron EV Charging Station

A small self-hosted web app for your **Victron EV Charging Station**. It talks to the station over Modbus TCP on your local network and gives you:

- **Now**: what is charging, power, energy, cost, time, a live chart; start/stop and a power limit in kW.
- **Sessions**: every charge, from plug-in to unplug, on the right car, with its cost.
- **Cars**: per-car energy, cost, estimated km and savings compared to petrol.
- **Statistics**: by day, month, car and hour; CO₂ avoided at the tailpipe, explained in plain words.
- **Automations**: stop at a target (kWh, km or money), scheduled start, start on plug-in, the car guessed from its phases, each car's habits.
- **Notifications** on your phone (Web Push), installable as an app (PWA), Romanian and English, light and dark.

Everything stays on your network: no cloud, no account, no tracking. One Node.js process, **no npm dependencies**, a SQLite file for data.

Made by [RT Design Studio](https://rt.md/en/ev-charger/) for the station at our office. The story behind it: [case study](https://rt.md/academia/statia-ev/) (Romanian).

![The Now screen after a charge: energy, distance, cost, charging time and the power chart](docs/img/now-desktop.png)

<p>
  <img src="docs/img/now-phone.png" width="260" alt="The Now screen on a phone">
  <img src="docs/img/simple-phone.png" width="260" alt="The simple screen on a phone, while charging">
</p>

## Documentation

- [Install](docs/install.md): Docker, Linux, macOS, password, first steps, update, backups, uninstall
- [Configuration](docs/configuration.md): environment variables and the app's settings
- [Remote access and https](docs/remote-access.md): Tailscale, VPN, Cloudflare Tunnel, phone notifications
- [How it works](docs/how-it-works.md): registers, how sessions, energy, cost and the power limit are counted
- [Troubleshooting](docs/troubleshooting.md)

> **Not affiliated with Victron Energy.** “Victron” is a trademark of Victron Energy B.V., used here only to say which station this works with. This is an independent, personal project, provided as is, without warranty (see [LICENSE](LICENSE)).

## Before you start

1. **Modbus TCP must be on** at the station (in the station's settings / VictronConnect). The app uses the registers from Victron's public [EV Charging Station Modbus TCP register list](https://www.victronenergy.com/) (holding registers 5000–5025, unit id 1).
2. **Commands only work in manual mode.** In auto or scheduled mode the station decides; the app then only reads.
3. A computer that is always on in the same network: a Raspberry Pi, a NAS with Docker, a Mac or a Linux server. **Node.js 25 or newer** if you don't use Docker.

## Install

### Docker (Raspberry Pi, NAS, any Linux)

```bash
git clone https://github.com/rtdesignstudio/ev-charger-app.git ev-charger && cd ev-charger
mkdir -p data                                           # create it yourself, so the app can write to it
# edit docker-compose.yml: EVCS_HOST = your station's IP, TZ = your time zone
docker compose up -d
docker compose exec ev-charger node set-password.mjs   # password for changes
```

Open `http://<that-machine>:8380`. More details, including updating and backups, in [Install](docs/install.md).

### Linux (systemd)

```bash
EVCS_HOST=192.168.1.50 ./install-linux.sh
node set-password.mjs
```

### macOS (launchd, starts at login)

```bash
EVCS_HOST=192.168.1.50 ./install-macos.sh
node set-password.mjs
```

### Just run it

```bash
EVCS_HOST=192.168.1.50 node server.mjs
```

## First steps in the app

1. **Settings → Rates**: the electricity price per kWh, the petrol price and the currency. Without an electricity rate, costs show 0.
2. **Settings → The petrol car we compare with**: its consumption (L/100 km), for the savings.
3. **Cars**: add your cars with their average consumption (kWh/100 km), for km estimates and targets in km.

## Try it without a station

A simulated station is included. Time runs 60× faster.

```bash
node tools/simulator.mjs                                   # terminal 1  (c = plug/unplug, q = quit)
EVCS_HOST=127.0.0.1 EVCS_PORT=1502 DATA_DIR=/tmp/ev-demo node server.mjs   # terminal 2
```

## Security — please read

- **Never expose the station's Modbus port (502) to the internet.** The station accepts commands from anyone who can reach it, without a password. Keep it on your local network.
- **Set a password** (`node set-password.mjs`). Without one, anyone on your network can start/stop charging and change settings. With one, you choose (also later, in **Settings → App → Access**):
  - **open viewing** (default): anyone on your network sees the charging; every change asks for the password;
  - **private**: nothing is visible without signing in, only the sign-in screen.
- To reach the app from outside your home, use a VPN such as [Tailscale](https://tailscale.com) or WireGuard, or a tunnel with access control (e.g. Cloudflare Tunnel + Access). Don't forward port 8380 on your router.
- **Notifications and the installed app need https** (a browser rule). Tailscale (`tailscale serve`) or a Cloudflare Tunnel gives you that.

## Configuration

| Variable | Default | |
|---|---|---|
| `EVCS_HOST` | — (required) | IP address of the station |
| `EVCS_PORT` | `502` | Modbus TCP port |
| `PORT` | `8380` | web app port |
| `HTTP_PORT` | off | an extra port, e.g. `80` |
| `POLL_MS` | `5000` | how often the station is read |
| `DATA_DIR` | macOS `~/Library/Application Support/ev-charger`, Linux `~/.local/share/ev-charger`, Docker `/data` | database, car photos, keys |
| `LOG_DIR` | macOS `~/Library/Logs/ev-charger`, Linux `~/.local/state/ev-charger` | error log; logs over 2 MB are trimmed |
| `BACKUP_DIR` | `DATA_DIR/backup` | daily database copies: last 7 days + one per month for 12 months. Empty = off |

## How it counts

- A **session** runs from plug-in to unplug (with 45 s tolerance for a flaky Wi-Fi link).
- **Energy** comes from the station's total meter, so nothing is lost if the station restarts.
- **Charging time** counts only while the car draws more than 300 W.
- **Cost** = kWh × the tariff valid when the session started.
- **The power limit** is in kW, rounded down to whole amps, and corrected with the measured power (the station assumes 230 V; real mains are often higher).

Tested with a Victron EV Charging Station (firmware 2.10, single-phase car). Scheduled start and start on plug-in work, but have had less real-world testing — feedback welcome.

## Development

```bash
npm test          # node --test, no dependencies
```

The code is small and commented (in Romanian). `src/modbus.mjs` is the Modbus client, `src/collector.mjs` turns readings into sessions, `src/auto.mjs` the automations, `public/` the interface (no build step).

## License

[MIT](LICENSE). The Inter Tight font is under the [SIL Open Font License 1.1](https://openfontlicense.org).

---

## Pe scurt, în română

Aplicație web pentru stația **Victron EV Charging Station**, instalată la tine în rețea: ce se încarcă acum, sesiuni pe mașini, costuri, economia față de benzină, automatizări și notificări. Fără cloud și fără cont.

- Instalare: Docker (`docker compose up -d`, cu IP-ul stației în `docker-compose.yml`), `install-linux.sh` sau `install-macos.sh`.
- Pune o parolă: `node set-password.mjs`. Apoi alegi (și mai târziu, în Setări → Aplicația → Acces): oricine din rețea vede, dar doar cu parola schimbă ceva; sau privată, fără parolă nu se vede nimic.
- **Nu deschide niciodată portul Modbus (502) spre internet.** Din afara casei, folosește Tailscale sau WireGuard.
- Neafiliată cu Victron Energy. Fără garanție (licența MIT).
