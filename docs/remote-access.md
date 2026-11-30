# Remote access and https

The app is meant to run on your local network. Two things need more than that:

- seeing it from **outside your home**;
- **phone notifications** and **installing it as an app**, which browsers only allow over **https**.

## Never do this

- **Never forward the station's Modbus port (502) on your router.** The station accepts commands from anyone who can reach it, with no password.
- **Don't forward port 8380 either.** The app has a password, but it is not built to face the open internet.

## Tailscale (recommended)

[Tailscale](https://tailscale.com) makes a private network between your own devices. Nothing is opened to the internet, and it is free for personal use.

1. Install Tailscale on the computer running EV Charger and on your phone, and sign in with the same account on both.
2. On the computer, give the app an https address inside your tailnet:

   ```bash
   tailscale serve --bg 8380
   ```

3. Open the address it prints (`https://<computer-name>.<tailnet>.ts.net`) on your phone. From there you can allow notifications and add the app to your home screen.

Only devices in your tailnet can open it. To give someone else access, share just that computer with them from the Tailscale admin console.

## WireGuard or another VPN

Any VPN into your home network works for viewing. For notifications you still need https: put a reverse proxy with a certificate in front of the app (Caddy, nginx), or use `tailscale serve`.

## Cloudflare Tunnel

A [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) gives the app a public https address without opening any port. Anyone with the link can reach it, so:

- set a password, and consider **private** mode (Settings → App → Access);
- or put **Cloudflare Access** in front of it, so only people you allow get through.

## Notifications

Notifications use Web Push and work in Chrome, Edge and Firefox on Android and desktop, and on iPhone (iOS 16.4 or newer) once the app is added to the home screen. Turn them on in **Settings → Phone notifications** on each phone. The keys are created on first start and kept in `DATA_DIR/vapid.json`; keep that file when you move the app, or phones will need to allow notifications again.
