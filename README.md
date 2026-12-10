# HuntLinq
Private GPS location sharing for hunting groups.

Free for solo use (offline maps, waypoints, wind, solo GPS). A one-time $5 unlock, paid through Google Play by the person who creates a group that shares live location; members join free. The web app does not charge; the Play unlock is a later Android task (see `groupUnlock` in `index.html`).

## Where to find things

| Work | Location |
| --- | --- |
| Group sign-in, live map and voluntary sharing | `index.html` |
| Public-land parcels and map styling | `public-land.js` |
| The map you land on (no sign-in, no Firebase): topo/satellite, GPS, waypoints, wind, area downloads; Start a group / Join a group sit under it | `offline.html`, `offline.js`, `offline-states.json` |
| Keeping viewed map tiles for no-signal use (up to 3,000 tiles, least recently viewed dropped first) | `sw.js` |
| Private named waypoints | `waypoints.js` |
| Hunt Assistant (answers on the phone, no AI service) | `assistant.js` |
| Current wind arrow (US National Weather Service, no key) | `wind.js` |
| Help and FAQ | `help.html` |
| Offline startup and installation | `sw.js`, `manifest.webmanifest`, icons, `vendor/leaflet/` and `vendor/firebase/` (bundled SDK, see its README) |
| Firebase location and membership permissions | `database.rules.json` |
| Browser and Firebase emulator tests | [QA instructions](_qa/README.md) |
| Project requirements and release approvals | [AGENTS.md](AGENTS.md) |

GitHub Pages serves the app from the repository root. `main` tracks the release line.
Offline public-land downloads are on `codex/offline-public-land`. Earlier feature
branches are snapshots of work already incorporated into the release line.
Fetch from GitHub before comparing the release with a development branch.
