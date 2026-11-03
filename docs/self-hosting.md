# Running your own Ctrl-

This guide takes you from nothing to a SmartThings location connected to your own Ctrl-
instance. You need:

- a machine that is always on and that your tablets can reach: a Raspberry Pi, a NAS, a small
  VPS or any Linux box;
- a SmartThings account with your devices in it;
- a domain name that points at the machine, for the HTTPS address SmartThings needs (see
  [step 4](#4-https)).

## 1. Get the code

On the server:

```sh
git clone https://github.com/samuelmr/ctrldash.git ctrldash
cd ctrldash
```

## 2. Configure

On the server, in the `ctrldash` folder:

```sh
cp .env.example .env
openssl rand -hex 32        # paste the result as SECRET_KEY
```

Edit `.env`:

- **`PUBLIC_URL`**: the address people really type to open Ctrl-, without a trailing slash.
  Behind HTTPS (step 4) that is `https://dashboard.example.net`. For a try-out on your LAN it
  is `http://<server-ip>:6872`. Get this right: with an `https://` value Ctrl- marks its login
  cookie `Secure`, and then logging in over plain http silently does nothing.
- **`SECRET_KEY`**: encrypts SmartThings and Spotify tokens and integration secrets at rest.
  Keep a copy somewhere safe. If you change or lose it, everyone has to reconnect their
  locations.
- `ST_CLIENT_ID` and `ST_CLIENT_SECRET` stay empty for now: step 5 fills them in. Until they
  are set, the SmartThings sign-in is off.

Optional: `ALLOW_SIGNUP=false` once your household has accounts, and `FIXTURES` to choose the
demo homes offered (default `demo`).

## 3. Start it

Pick one.

**A container (Docker with Compose).** Works on a PC or server and on a NAS with Docker
(tested on a QNAP).

```sh
docker compose up -d --build
```

It listens on port 6872 and keeps its data in a Docker volume called `data`, so it survives
rebuilds. The Ctrl- service is named `app`.

**Node and pm2.** Needs Node.js 22 or newer. This is the route for a Raspberry Pi.

```sh
npm ci --omit=dev
npm install -g pm2
pm2 start ecosystem.config.cjs
pm2 save && pm2 startup     # start again after a reboot; pm2 prints one command to run
```

Check it: open `http://<server-ip>:6872`, create an account and try **Try with "Demo home"**.
This works before anything else is set up. Anyone who can reach the address can create an
account while `ALLOW_SIGNUP` is not `false`, so set that once your household has accounts.

## 4. HTTPS

SmartThings pushes device events to a public HTTPS address, and the login cookie is
secure-only when `PUBLIC_URL` starts with `https://`. So put a reverse proxy with a
certificate in front of port 6872. You need:

- a domain (or subdomain) with a DNS record pointing at the machine's public IP address;
- ports 80 and 443 on your router forwarded to the machine, if it is at home. Let's Encrypt
  needs both to hand out a certificate.

Choose one of the three ways below. Whichever you use, set `PUBLIC_URL` in `.env` to
`https://dashboard.example.net` (your own domain) and restart Ctrl- afterwards.

### Caddy

[Caddy](https://caddyserver.com/) gets and renews the certificate by itself.

**As a container next to Ctrl-.** Add the domain to `.env` (without `https://`):

```sh
DOMAIN=dashboard.example.net
```

and start Caddy together with Ctrl-:

```sh
docker compose --profile https up -d
```

The compose file tells Ctrl- to trust only this Caddy container for the visitor's real IP, so the
login attempt limit counts each visitor separately (the `TRUST_PROXY` setting, which you normally leave alone).

> **Not on a QNAP (or Synology) as it is.** The NAS's own web interface already uses ports 80
> and 443, so Caddy cannot bind them unless you move the NAS interface to other ports first.
> Do that in the NAS settings, or run the proxy on another machine in your network and
> forward to `<nas-ip>:6872`.

**Caddy installed on the host.** Use this when Ctrl- runs under pm2. In the Caddyfile:

```caddyfile
dashboard.example.net {
	reverse_proxy localhost:6872
}
```

Then `sudo systemctl reload caddy`.

### nginx

Create a virtual host, for example `/etc/nginx/sites-available/ctrldash` (on Debian, Ubuntu
and Raspberry Pi OS; link it into `sites-enabled`):

```nginx
server {
    listen 80;
    server_name dashboard.example.net;

    location / {
        proxy_pass http://127.0.0.1:6872;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

Enable it and get a certificate with [certbot](https://certbot.eff.org/), which adds the
HTTPS settings to this file and renews the certificate:

```sh
sudo ln -s /etc/nginx/sites-available/ctrldash /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d dashboard.example.net
```

### Apache

Enable the proxy modules, then create a virtual host, for example
`/etc/apache2/sites-available/ctrldash.conf`:

```sh
sudo a2enmod proxy proxy_http ssl
```

```apache
<VirtualHost *:80>
    ServerName dashboard.example.net

    ProxyPreserveHost On
    ProxyPass / http://127.0.0.1:6872/
    ProxyPassReverse / http://127.0.0.1:6872/
</VirtualHost>
```

Enable it and get a certificate with certbot, which adds the HTTPS virtual host:

```sh
sudo a2ensite ctrldash
sudo apache2ctl configtest && sudo systemctl reload apache2
sudo certbot --apache -d dashboard.example.net
```

If the proxy runs in front of a container on another machine, replace `127.0.0.1` with that
machine's address.

### Trying it without HTTPS

To try Ctrl- on your home network first, set `PUBLIC_URL=http://<server-ip>:6872`. You can
create an account and use the Demo home. You cannot connect a real SmartThings location this
way: it needs the HTTPS address from this step.

## 5. Create your SmartThings app

Ctrl- talks to SmartThings through an app of your own, registered in your developer account.
No one else's account is involved. You do this once.

1. Install the [SmartThings CLI](https://github.com/SmartThingsCommunity/smartthings-cli) on
   any computer with Node.js and a browser; your laptop is fine. It does not need to run on
   the server. The first command that needs it opens a browser to sign in with your Samsung
   account.
2. On that computer, in a copy of the repository, look at what will be created:

   ```sh
   scripts/setup-smartthings-app.sh --url https://dashboard.example.net --dry-run
   ```

   It prints the app definition: the redirect address, the event address and an app name
   (`ctrldash-` and six random characters unless you give `--name`). Nothing is created yet.
3. Create the app and store its client id and secret in the server's `.env`. Choose one:

   ```sh
   # the server is reachable over ssh (reloads Ctrl- if it runs under pm2)
   scripts/setup-smartthings-app.sh --url https://dashboard.example.net --ssh you@server:ctrldash

   # or write a file here and copy its two lines into the server's .env yourself
   scripts/setup-smartthings-app.sh --url https://dashboard.example.net --env-file st.env
   ```

   The secret is written to the file (mode 600) and never printed. If you are already on the
   server and it has the CLI, `--env-file ./.env` does it in place.
4. Restart Ctrl- so it reads the new values: `docker compose up -d` for the container, or
   `pm2 reload ecosystem.config.cjs --update-env`.

`--url` must be exactly your `PUBLIC_URL`; the redirect address has to match it. To start
over, delete the app with `smartthings apps:delete` and run the script again.

## 6. Connect your locations

Open your address, sign in, and under **Settings** (or on the welcome page) choose **Connect a
SmartThings location**. Sign in with your Samsung account and pick a location. SmartThings
grants one location per connection, so repeat it for each home. Then choose **Create starter
dashboards**. The rest is in the [README](../README.md#using-ctrl-).

## 7. Old iPads: the certificate

iPads on iOS 9, such as the iPad 2, do not trust Let's Encrypt's current certificate chain,
and Safari says "Cannot verify server identity". Install the root certificate once on each
such iPad:

1. In Safari on the iPad, open `http://x1.i.lencr.org/` (plain http; Let's Encrypt serves the
   certificate there).
2. iOS offers to install a profile. Install it. iOS 9 trusts installed roots immediately.
3. Open your Ctrl- address again; it now loads over HTTPS.

Newer iPads need nothing. The wall-mounting steps (Home Screen icon, kiosk mode, Guided
Access) are in the [README](../README.md#5-put-it-on-the-wall).

## Updating

On the server, `git pull`, then:

```sh
docker compose up -d --build --remove-orphans     # container; add --profile https if you use Caddy
# or
npm ci --omit=dev && pm2 reload ecosystem.config.cjs --update-env
```

`--remove-orphans` clears out containers left by older versions of the compose file, which
named the Ctrl- service differently.

## Looking after it

- **Backups.** Everything is in `data/db.json`. In the container it lives in the `data`
  volume: `docker compose cp app:/app/data/db.json .` copies it out. Back up `.env` too, as
  `SECRET_KEY` is needed to read the file.
- **Users.** `node scripts/users.js list | delete <name> | password <name> <new password>`.
  Stop Ctrl- first (`pm2 stop`), as the running server would overwrite the change. In the
  container: `docker compose stop app`, then
  `docker compose run --rm app node scripts/users.js list`, then `docker compose start app`.
- **Spotify (optional).** Create an app at
  [developer.spotify.com](https://developer.spotify.com/dashboard) with the redirect address
  `<PUBLIC_URL>/auth/spotify/callback` and put `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`
  in `.env`.

## Limitations

- A real SmartThings location needs a public HTTPS address: a domain, and ports 80 and 443
  reachable from the internet. Without it you get the Demo home only.
- Caddy in the container cannot run on a NAS that already uses ports 80 and 443 (see step 4).
- The container image is tested on x86 (a QNAP NAS), not yet on arm64 or a Raspberry Pi. On
  a Pi, use Node and pm2.
- Not supported yet: running only on your home network without a public address, and tunnel
  services such as Cloudflare Tunnel or Tailscale Funnel for people who cannot open ports.

## When something does not work

| Symptom | Likely cause |
|---|---|
| Sign-in does nothing, no error | `PUBLIC_URL` says `https://` but you opened the instance over http. Use the address `PUBLIC_URL` names. |
| No "Connect a SmartThings location" button | `ST_CLIENT_ID` / `ST_CLIENT_SECRET` are empty, or Ctrl- was not restarted after step 5. |
| SmartThings shows an error about the redirect address | The app was created with another URL than your `PUBLIC_URL`. Delete it and run step 5 again with the exact address. |
| Devices only change when you reload | SmartThings cannot reach `<PUBLIC_URL>/smartthings/events`: it needs https, a public address and open ports. |
| Caddy does not start, "address already in use" | Something else (on a NAS: its own web interface) owns ports 80 or 443. |
| Caddy cannot get a certificate | The domain does not point at this machine yet, or ports 80 and 443 are not reachable from the internet. |
| An old iPad says "Cannot verify server identity" | See [step 7](#7-old-ipads-the-certificate). |
