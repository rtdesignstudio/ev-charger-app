# How it works

One Node.js process, no npm dependencies. It reads the station over Modbus TCP every 5 seconds, turns the readings into sessions, stores them in SQLite (`node:sqlite`) and serves the web app. The interface gets live updates over Server-Sent Events.

```
station ──Modbus TCP──▶ collector ──▶ SQLite ──▶ HTTP + SSE ──▶ browser / phone
                            │
                            └──▶ automations ──Modbus write──▶ station
```

## What it reads

Holding registers 5000–5025, unit id 1, from Victron's public *EV Charging Station Modbus TCP register list*:

| Register | Meaning |
|---|---|
| 5001–5006 | serial number |
| 5007–5008 | firmware version |
| 5009 | mode: 0 manual, 1 auto, 2 scheduled |
| 5010 | charging started (start/stop) |
| 5011–5013 | power per phase, W |
| 5014 | total power, W |
| 5015 | status: 0 disconnected, 1 connected, 2 charging, 3 charged, … |
| 5016 | current set, A |
| 5017 | maximum current, A |
| 5018 | actual current, 0.1 A |
| 5019–5020 | session time, s |
| 5021 | session energy, 0.01 kWh |
| 5023–5024 | total energy meter, 0.01 kWh |

It writes only two things, and only in manual mode: start/stop (5010) and the current (5016).

## How it counts

- **A session** runs from plug-in to unplug. A disconnection shorter than 45 seconds doesn't end it: the station's Wi-Fi link can be flaky.
- **Energy** comes from the station's total meter (start and end), not from its session counter, so nothing is lost if the station restarts. If the app started recording after the car was plugged in, the energy charged before that is shown separately.
- **Charging time** counts only the time the car draws more than 300 W. A full car that wakes up for a few seconds doesn't move the end time.
- **Power samples** are stored every 15 seconds while charging, for the chart.
- **Cost** is kWh × the rate valid on the day the session started. A new rate doesn't change past sessions.
- **Savings** compare with what the same km would have cost in the petrol car set in Settings. **CO₂** is the petrol that wasn't burned (2.31 kg per litre), at the tailpipe only.

## The power limit

You set it in kW. The app turns it into amps for the phases the car is using (at 230 V), rounded down. Real mains voltage is often higher than 230 V, and the station doesn't report it, so the app compares the measured power with the limit: if it goes over three readings in a row, it lowers the current by 1 A; if it stays well under, it gives the amp back. "5 kW" means at most 5 kW measured.

## Automations

- **Stop at a target**: in kWh, km (using the car's consumption) or money (using the current rate).
- **Scheduled start**: start charging at a set time.
- **Start on plug-in**: if the station was left stopped, start when a car connects.
- **The car guessed**: from the phases it charges on and from history; if two cars look the same, the app asks.
- **Car habits**: each car's usual target, start time and current, applied when it is chosen.

## Housekeeping

- A daily copy of the database: last 7 days + one per month for 12 months.
- Logs over 2 MB are trimmed to their last 512 KB.
- Notifications when the station stops answering for 3 minutes, and when the app itself hasn't recorded for more than 15 minutes (the computer was off or asleep).
- A monthly summary on the 1st: kWh and cost per car.

## Code

| Path | |
|---|---|
| `server.mjs` | HTTP API, SSE, static files, CSV export |
| `src/modbus.mjs` | Modbus TCP client (functions 3 and 6) |
| `src/collector.mjs` | readings → sessions and samples |
| `src/auto.mjs` | automations and the power limit correction |
| `src/db.mjs` | SQLite schema and queries |
| `src/push.mjs` | Web Push (VAPID, RFC 8291 encryption) |
| `src/auth.mjs` | password and sessions |
| `src/upkeep.mjs` | backups, log trimming, gap and monthly notifications |
| `public/` | the interface, no build step |
| `tools/simulator.mjs` | a simulated station for testing |
| `test/` | `npm test` |

Code comments are in Romanian.
