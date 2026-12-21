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

Map © OpenStreetMap contributors (tile.openstreetmap.org — fine for personal use).
