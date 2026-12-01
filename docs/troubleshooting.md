# Troubleshooting

## The app says the station is not responding

- Check the address and port: `nc -z <station-ip> 502 && echo ok`. If it fails, the computer can't reach the station.
- **Modbus TCP must be turned on** at the station.
- The station may have a new IP address after a power cut. Give it a fixed one (a DHCP reservation in your router) and update `EVCS_HOST`.
- The station's Wi-Fi link is often weak. The app tolerates a few failed readings before saying "not responding"; if it happens often, improve the Wi-Fi coverage where the station is.

## Docker: the container stops with `EACCES` or `permission denied` on `/data`

The app runs as user 1000 inside the container and can't write to `./data`, usually because Docker created that folder as root. Fix it with `sudo chown -R 1000:1000 data`, then `docker compose up -d`.

## Start, stop or the power limit do nothing

The station only takes commands in **manual mode**. In auto or scheduled mode it decides by itself, and the app shows the mode and only reads. Switch the station to manual in VictronConnect or in its own interface.

## Costs show 0

Add an electricity rate in **Settings → Rates**. The rate applies from the date you give it; sessions before that date have no rate.

## The power is a bit above the limit I set

At first it can be: the station assumes 230 V, while the real voltage is often higher. Within a few readings the app measures the difference and lowers the current. A limit can only go down in whole amps, so the result is the highest power that stays under it.

## The wrong car was chosen

Tap the car on the Now screen or in the session to change it. If two of your cars charge on the same number of phases, the app can't tell them apart and asks which one it is.

## Notifications don't arrive

- The app must be opened over **https** (see [Remote access](remote-access.md)). Over plain `http://` the browser doesn't offer notifications.
- On iPhone, add the app to the home screen first, then turn on notifications from inside it.
- Turn them on in **Settings → Phone notifications** on each phone, and check that the phone allows notifications for the browser or the app.

## Times are off by an hour or more

The computer or container has the wrong time zone. In Docker, set `TZ` in `docker-compose.yml`; elsewhere, set the system time zone.

## I forgot the password

On the computer running the app, run `node set-password.mjs` again (Docker: `docker compose exec ev-charger node set-password.mjs`) and set a new one.

## Where are the logs?

- Docker: `docker compose logs -f`
- Linux: `journalctl -u ev-charger -f`, plus `~/.local/state/ev-charger/`
- macOS: `~/Library/Logs/ev-charger/`

## Try without a station

To check the app itself, run it against the simulator:

```bash
node tools/simulator.mjs                                                  # terminal 1 (c = plug/unplug, q = quit)
EVCS_HOST=127.0.0.1 EVCS_PORT=1502 DATA_DIR=/tmp/ev-demo node server.mjs  # terminal 2
```
