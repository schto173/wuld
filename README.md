# Wuld

*Wuld Nah Kest* — sprint to your next bus. A map-first live public transport app for Luxembourg. Open it and it already shows what leaves near you; no typing.

**Live:** https://wuld.tome.lu (add to home screen to install it as an app)

## What it does
- **Near you** — GPS → nearest stops → one merged list of departures with live countdowns and delays. Buses you can't reach on foot in time are greyed out.
- **Live vehicles on the map** — every bus, tram and train in view, gliding along, refreshed every 10 s. Tap one to follow it.
- **Tap a departure or vehicle** — its real road route, all stops with live delays, and its current position.
- **Saved places** — long-press the map, tap "+ Place", or search (stops, addresses, POIs). Tap a place chip → fastest connections from where you are (changes and walks included), tap one to see it on the map.
- **Thinks ahead** — learns spots you visit on 3+ different days and offers to save them (suggests Home/Work by time of day). If your history says you usually head to a saved place around now, it shows "Heading to Work?" at the top and tags the departures that get you there.
- All personal data (places, location history) stays in your browser's localStorage. Learning can be turned off and cleared in Settings.

## How it works
Pure static site (HTML/CSS/JS + Leaflet, no build step, no backend, no API key). It talks directly to the HAFAS "mgate" endpoint that the mobiliteit.lu web app uses (`cdt.hafas.de/gate`, CORS-open):
`LocGeoPos` (nearby stops), `StationBoard` (departures), `JourneyDetails` (trip + route line + live position), `JourneyGeoPos` (live vehicles), `LocMatch` (search), `TripSearch` (routing).

⚠️ This endpoint is **unofficial**. It can change or be blocked at any time, and strictly speaking needs permission from the operator. Fine for personal use; ask the Administration des transports publics before promoting it widely. The official open API (`opendata-api@atp.etat.lu`) only offers nearby stops + departures.

## Hosting
**On the server (Traefik):**
```sh
git clone https://github.com/schto173/wuld && cd wuld
cp .env.example .env        # STACK=wuld, DOMAIN=wuld.tome.lu
docker compose up -d --build
```
Needs the external `traefik_default` network, the `websecure` entrypoint and the `letsencrypt` cert resolver. Point DNS for `DOMAIN` at the server.
Update: `git pull && docker compose up -d --build`. Only the app files are copied into the nginx image.

**GitHub Pages** also works as-is: Settings → Pages → Deploy from branch `main` / root.

## Auto-deploy

Pushes to `main` deploy themselves via a webhook — no CI runner, no open SSH. A tiny
`deploy` service ships in this repo: GitHub POSTs to it on push, it checks the HMAC
signature and runs `git reset --hard` + `docker compose up -d --build web`.

One-time setup on the server:
1. Clone into the deploy dir and fill `.env`:
   ```sh
   git clone https://github.com/schto173/wuld /srv/docker/wuld
   cd /srv/docker/wuld && cp .env.example .env
   # set STACK, DOMAIN, DEPLOY_DIR=/srv/docker/wuld, and
   # WEBHOOK_SECRET=$(openssl rand -hex 32)
   docker compose up -d --build        # starts web + the deploy webhook
   ```
   `DEPLOY_DIR` must be the real absolute path of this clone (it is bind-mounted at the
   same path inside the webhook container so build contexts resolve).
2. Add the GitHub webhook: repo → Settings → Webhooks → Add webhook
   - Payload URL: `https://wuld.tome.lu/__deploy`
   - Content type: `application/json`
   - Secret: the same `WEBHOOK_SECRET`
   - Events: just the `push` event

That's it. Every push to `main` rebuilds `web`; phones self-update on next open. GitHub's
"Recent Deliveries" on the webhook shows each call and the response. The webhook container
needs the Docker socket (mounted in compose) — standard for a self-hosted deployer.

The deploy service itself only updates when you run `docker compose up -d --build deploy`
by hand (so a bad deploy script can't take out its own updater).

Map © OpenStreetMap contributors (tile.openstreetmap.org — fine for personal use).
