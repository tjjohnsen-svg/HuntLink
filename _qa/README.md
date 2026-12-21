# Local QA

Run the commands from the repository root. The browser runner creates a fresh temporary directory and browser profiles for each run. It uses a mock group and GPS, generated map tiles, and generated parcels. Group checks block network connections. Offline checks serve the test map locally and cut the connection to test a cold restart.

| Checks | Command | Local prerequisites |
| --- | --- | --- |
| Group map and offline maps in Chromium | `python3 _qa/run.py chrome` | Google Chrome on PATH and Node.js 22.4+ |
| Same flows in mobile-sized WebKit | `/usr/bin/python3 _qa/run.py webkit` | Linux graphical session, PyGObject, GTK 3 and WebKit2GTK 4.1 |
| Service worker cache version and public-land helpers (also run first by `run.py`) | `python3 _qa/sw_version.py` and `node _qa/public-land-unit.mjs` | Python 3 and Node.js 22+ |
| Phone taps on the offline map (Pixel 7 emulation): waypoints on topo and on public-land parcels, rename, delete, reload; Hunt Assistant without a group; wind arrow with a mocked weather service; saved-map age warning; network off with GPS; Topo/Satellite remembered on the solo map; the first-open "Show where you are on the map?" ask; viewed satellite tiles kept by the service worker, trimmed to its cap (patched to 40 tiles for the test) and shown with no signal (also run by `run.py chrome`) | from a folder prepared by `run.py`, `node _qa/offline-p0.mjs` | Google Chrome and `npm i playwright` |
| First run against the Firebase emulators: demo, create a group and its password, copy, wrong password, join, both share, Hunt Assistant in a group | start the emulators as below, then `node _qa/p0-e2e.mjs` | Java, Node.js 22+, Google Chrome and `npm i playwright firebase-tools` |
| Text-an-invite flow against the Firebase emulators (about 20 seconds): a new phone lands on the map and makes no sign-in or database requests; Start a group (name only); Invite friends (share sheet, then text-message link, then copy); a second phone taps the link, taps Join as its name and both see each other; remembered name; bad and cut-off links offer Type the password instead; password in lower case with spaces; leaving returns to the map | start the emulators as below, then `HUNTLINQ_SHOTS=/some/folder node _qa/text-invite-e2e.mjs` | Java, Node.js 22+, Google Chrome and `npm i playwright` |
| Firebase permissions | `python3 _qa/rules.py /path/to/firebase-database-emulator.jar` | Java and the Firebase Realtime Database emulator JAR |
| HuntLinq groups with several phones against the Firebase emulators (about 1 minute): start a group, invite link, QR and code, join preview, remembered phones, group isolation, new code, leaving, and the original password group alongside | Start the emulators as below, then `HUNTLINQ_SHOTS=/some/folder node _qa/groups-e2e.mjs` | Same as the next row |
| Multi-user group map against the Firebase emulators (about 5 minutes) | `npx firebase-tools emulators:start --only auth,database --project demo-huntlink`, then in another shell `node _qa/emulator-e2e.mjs` | Java, Node.js 22+, Google Chrome and `npm i playwright` |

Use `/usr/bin/python3 _qa/run.py` to run both browsers. On an X11 system with graphics issues, prefix the WebKit command with `env GDK_BACKEND=x11 WEBKIT_DISABLE_COMPOSITING_MODE=1`.

The group tests cover the privacy page link, the Who can see me disclosure in the Hunters list, the optional auto-stop sharing timer (it ends sharing on time and never resumes after it ends), sign-in (including the name helper text and that the group password is never stored on the phone), voluntary sharing, GPS freshness, peer distance and direction, pause and resume, and leaving the group. The offline tests cover area selection, cached topo and public-land boundaries, private GPS, and waypoints. Chromium also exercises interrupted downloads and verifies that the previous map survives.

The rules test starts a local emulator with generated credentials. It exercises the current rules and legacy timestamp compatibility, then the per-group rules: a group can only be created by its own leader in one step, invite links and codes can be looked up but never listed, the right key is needed to join, members of one group can never read or write another group, only leaders make new codes, and leaving removes your name and spot. Browser simulations do not verify physical-phone GPS reception or a live deployment.

The group tests also cover the stationary heartbeat, weak-GPS handling during timeouts, the persistent sharing indicator and temporary notices, hunter colors, initials and distances, in-place list updates, last-known spots kept for 6 hours, the on-device cache for the offline map, and the kept-awake screen. The offline tests also cover several saved areas, tile retries, resuming an interrupted download, the group's cached spots on the offline map, and opening a pack saved by the earlier single-area version.

The emulator test copies the checkout to a temporary folder and points the copy at `127.0.0.1`, so it never writes to the production database. It runs two to five simulated phones and checks bundled Leaflet and Firebase with the CDNs blocked, the heartbeat for a hunter who isn't moving, returning after a reload (login again with the name filled in, membership dropped until the password is entered, sharing paused until then and resumed after), last-known spots after a hunter loses signal, the 6-hour cleanup rule, GPS timeouts, opening without signal (login points to the offline maps, which open without the password), a changed group password, leaving the group, and the load-failure message.

If `google-chrome --dump-dom` stalls in a headless container, load `group.html` from the prepared folder in Playwright and read the page title instead.

After changing any file the service worker caches (for example `public-land.js`, `offline.js` or `map-nav.css`), run `python3 _qa/sw_version.py --update`. It bumps the cache version in `sw.js` so installed phones download the new files; `run.py` fails until you do.


### Field map acceptance checks

Use the demo Firebase emulators and synthetic phones only. Run at 375 and 430 CSS px. Keep one group member stationary with a nine-minute-old measurement and a recent heartbeat. Include two nearby hunters with the same initials, a distant hunter over a mile away, a last-known spot and a spot older than six hours.

1. Start sharing. Confirm the indicator only goes live after the emulator receives a fresh fix. Keep the first-use reminder open.
2. Open Hunters. Check fresh hunters are nearest first, then older and last-known spots. Check the expired spot is absent. Tap the numbered marker and verify the filtered list and All hunters.
3. Pick one friend. Check the list collapses, the selection takes priority over the reminder, and Show both of us frames the correct two points. Everyone should clear the selection and the line.
4. Select the stationary hunter and disconnect the viewing phone from the database. The map, list and card should all retain the nine-minute age. Reconnect while sharing and check for a fresh acknowledged update.
5. Disconnect again and stop sharing. The device should stop immediately and warn about the remaining spot. Reconnect and verify removal on the server and confirmation on the phone. Looking up a hunter privately should never restore sharing.
6. Deny GPS on a fresh phone. Confirm sharing stays off and the app explains how to restore permission.

### Mobile sharing prompt

Run `node _qa/text-invite-e2e.mjs --permissions` against the same demo emulators with Playwright WebKit and Chrome installed. The iPhone 13 and Pixel 7 profiles exercise browser and simulated Home Screen modes, tab sessions, returning hunters, denial, return from Settings, retries, stale WebKit permissions and private GPS. These tests use browser permission overrides with synthetic fixes. On physical phones, also verify the native location dialog after tapping Share my location, including when launched from the Home Screen.
