# Configuration

## Environment variables

Only `EVCS_HOST` is required. Everything else has a sensible default.

| Variable | Default | What it does |
|---|---|---|
| `EVCS_HOST` | (required) | IP address of the station |
| `EVCS_PORT` | `502` | Modbus TCP port of the station |
| `PORT` | `8380` | port of the web app |
| `HTTP_PORT` | off | an extra port to listen on, e.g. `80` |
| `POLL_MS` | `5000` | how often the station is read, in ms |
| `DATA_DIR` | see below | database, car photos, push keys, backups |
| `LOG_DIR` | see below | error log; a log over 2 MB is trimmed to its last 512 KB. Empty = off |
| `BACKUP_DIR` | `DATA_DIR/backup` | daily database copies (last 7 days + one per month for 12 months). Empty = off |
| `TZ` | system | time zone, used for session times, daily copies and the monthly summary |

Default folders:

| | `DATA_DIR` | `LOG_DIR` |
|---|---|---|
| macOS | `~/Library/Application Support/ev-charger` | `~/Library/Logs/ev-charger` |
| Linux | `~/.local/share/ev-charger` | `~/.local/state/ev-charger` |
| Docker | `/data` (the `./data` folder) | `/data/logs` |

With the install scripts, change a variable by running the script again with the new value (`EVCS_HOST=… ./install-linux.sh`), or by editing the service file (`/etc/systemd/system/ev-charger.service` or `~/Library/LaunchAgents/ev-charger.plist`) and restarting.

## In the app: Settings

Everything else is set in the app and needs no restart.

- **App**: name and logo shown in the header, the simple screen, **Access** (open viewing or private).
- **Rates**: electricity price per kWh, with the date it applies from. Add a new rate when the price changes: earlier sessions keep the price they had. Also the petrol price and the currency (EUR, USD, RON, MDL).
- **The petrol car we compare with**: its consumption, used for the savings.
- **Automations**:
  - **On connect**: start charging when a car is plugged in, if the station was left stopped.
  - **Car habits**: each car's usual target, start time and current, applied when the car is chosen.
  - **When cars plug in**: guess the car from the phases it charges on, or ask.
- **Phone notifications**: turned on separately on each phone. They come when charging is done, when it stops at a target, when a car plugs in and when the station doesn't respond, plus a note when the app hasn't recorded for a while and a monthly summary on the 1st.

## Cars

Each car has a name, a year, a photo, its average consumption (kWh/100 km) and optionally **charging losses** in watts: what the on-board charger, battery cooling and electronics use while charging. Km and savings are counted only from the energy that reached the battery.

A car called **Guest** exists from the start, for cars that are not yours.
