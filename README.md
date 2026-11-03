# Ctrl-

Control dashboards for a [SmartThings](https://www.smartthings.com/) home, built for
wall-mounted iPads and phones.

Ctrl- is a web app. Each person signs in, builds their own dashboards from the devices,
scenes and location modes of the homes they have connected, and opens them on whatever
screen is handy. Use it on a hosted instance, or run your own.

## Who it is for

- **Old iPads on the wall.** The client is plain ES5 and works down to the iPad 2 on iOS
  9.3.5 (Safari 9), so a tablet that can no longer run current apps still makes a fine
  control panel. It has a kiosk mode for that use. Phones and desktop browsers work too.
- **Per-person dashboards.** Everyone in the household can build their own dashboards on
  their own devices. Tiles can be dragged, resized and configured.
- **Copies, not live sharing.** A dashboard can be shared with someone else as a copy that
  they then own and change as they wish.

Besides SmartThings devices, scenes and modes, the tiles include widgets (clock, weather,
calendar, unread mail, Spotify, web or app links, headings) and links to other dashboards.
Device changes are pushed to the browser as SmartThings reports them.

## Using Ctrl-

You need a SmartThings account with your devices in it, and the address of a Ctrl- instance.
A hosted service at CtrlDash.app is coming; until then, use an instance someone runs for
you, or [run your own](#running-your-own-instance).

### 1. Create an account

Open the instance's address and choose **Create account**. A username and password is all
it takes. You stay signed in on that browser, so a wall iPad needs to sign in only once.

### 2. Connect your home

On the welcome page (later under **Settings**), choose **Connect a SmartThings location**.
SmartThings asks you to sign in with your Samsung account and to pick a location to allow.
It grants one location per connection, so connect each home separately.

Want to look around first? If the instance offers it, **Try with "Demo home"** connects a
fictional house where buttons work but nothing real is switched.

### 3. Build your dashboards

Once a location is connected, **Create starter dashboards** drafts a set from your rooms
and devices: an overview with scenes, presence, safety and energy, one dashboard per room,
lights, heating and a compact one for phones. Or start from an empty dashboard.

Choose **Edit** on a dashboard to add, move, resize and configure tiles. Long-press (or
right-click) a tile to see details or edit just that tile. **All dashboards** in the menu
lists them all, in an order you can change.

### 4. Share a copy

On the **All dashboards** page, the share button gives a link. Anyone with an account on
the same instance who opens it sees a preview and can **Add a copy to my dashboards**,
together with the dashboards it links to. The copy is theirs: your later changes don't reach
it, and calendar, mail and Spotify secrets are never included. Device tiles work for them
only if they have connected the same SmartThings location.

### 5. Put it on the wall

1. On the iPad, open the instance in Safari and sign in.
2. Use **Share → Add to Home Screen**, and start Ctrl- from that icon.
3. Under **Settings → This device**, choose the **Start dashboard** and turn on **Kiosk
   mode**, which hides editing and settings. To leave kiosk mode, hold the top-right corner
   of the screen for two seconds.
4. In the iPad's settings, set Auto-Lock to Never, and turn on Guided Access to keep the
   iPad in Ctrl-.

These settings are stored in that browser only, so set each wall iPad separately.

**Old iPads (iOS 9) and "Cannot verify server identity".** iOS 9 does not trust Let's
Encrypt's current certificate chain: Apple added its root, ISRG Root X1, only in iOS 10.
If the instance uses Let's Encrypt, install the root on each such iPad once:

1. In Safari on the iPad, open `http://x1.i.lencr.org/` (plain HTTP; Let's Encrypt serves
   the certificate there).
2. iOS offers to install a profile. Install it. iOS 9 trusts installed roots immediately.
3. Open the Ctrl- address again; it now loads over HTTPS.

## Running your own instance

Run Ctrl- on any machine that your tablets can reach, such as a Raspberry Pi, a NAS or a
small VPS, in a container or with Node.js and pm2. Live device updates need a public HTTPS
address. The step-by-step guide, from nothing to a connected SmartThings location, is
[docs/self-hosting.md](docs/self-hosting.md): install, `.env`, HTTPS with Caddy, creating
your own SmartThings app with `scripts/setup-smartthings-app.sh`, the certificate for old
iPads, and updating.

### Try it locally

You need Node.js 22 or newer.

```sh
git clone <this repository>
cd ctrldash
npm install
npm start     # http://localhost:6872
```

Open the page, create an account and choose **Try with "Demo home"**. The Demo home is a
fictional house simulated in the server (see `fixtures/demo/`), so you can build dashboards
and press buttons without any SmartThings account.

## Contributing

Bug reports, ideas and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md)
first; in short, keep the client ES5, run `npm test`, and sign off your commits (DCO).

```sh
npm run dev      # restarts on changes; offers the Demo home
npm test         # server tests, and a check that the client stays ES5 / Safari 9 compatible
npm run icons    # rebuild public/icons.svg after using new icon names
```

| Path | What |
|---|---|
| `server/` | Express app: auth, SmartThings (OAuth, event subscriptions), dashboards and sharing, integrations, widget data |
| `public/js/` | ES5 client: `util` → `caps` (capability registry) → `layout` → `tiles` (tile types) → `app` → `details` → `edit` → `starter` → `screens` |
| `public/css/app.css` | Styles (Safari 9 compatible) |
| `fixtures/demo/` | The fictional Demo home (generated by `npm run fixtures:demo`) |
| `scripts/` | Icon sprite builder, SmartThings app setup, user admin, deploy |
| `mockups/` | The earlier clickable mock-ups, served at `/mockups/` |

## Licence

Copyright the Ctrl- contributors. Ctrl- is free software under the [GNU Affero General
Public License, version 3 or (at your option) any later version](LICENSE)
(AGPL-3.0-or-later). If you run a modified version as a service for other people, the
licence requires you to offer them its source code.

## Deploying (maintainers)

```sh
npm run deploy -- --dry-run   # run the tests, list what would be sent, change nothing
npm run deploy                # tests, rsync, npm ci --omit=dev, pm2 reload
```

It refuses to deploy uncommitted changes unless given `--force`. `DEPLOY_HOST` (default
`ctrldash.app`) and `DEPLOY_DIR` (default `github/ctrldash`) pick the server. Git history,
local notes, `data/`, `.env` and real fixtures are never sent; `--delete` does not remove such
files already on the server.

The test instance's SmartThings app was created with:

```sh
scripts/setup-smartthings-app.sh --url https://test.ctrldash.app --name ctrldash-test-2026 \
  --ssh ctrldash.app:github/ctrldash
```
