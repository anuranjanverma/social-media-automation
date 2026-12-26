# Deployment (cPanel shared hosting)

Live instance: **https://socialai.webkarma.co**
Host: `sh012.webhostingservices.com` (cPanel, account `webkarma`)

The app is local-first by design: `Frontend/backend/config.py` binds the API to
`127.0.0.1:8765` and only accepts local `Host` headers. On a shared host we keep
that guarantee and put a thin reverse proxy in front of it.

## Layout on the server

| Path | Purpose |
|---|---|
| `/home2/webkarma/public_html/socialaiwebkarma` | project copy + built SPA (docroot) |
| `/home2/webkarma/socialai-data` | backend data dir, `700`, **outside** the docroot |
| `~/.local/share/uv/python/cpython-3.11-*` | Python 3.11 runtime (via `uv`) |
| `~/local/node` | Node.js 22 runtime used only to build the SPA |

The built SPA is copied to the docroot (`index.html` = `dist/client/_shell.html`,
plus `assets/`). Project sources stay in `Frontend/` but are blocked by
`.htaccess`.

## Request flow

```
browser ──HTTPS──> Apache (cPanel)
                      ├── /assets/*, /            → static files from docroot
                      ├── /dashboard, /login, ...  → index.html (SPA fallback)
                      └── /api/*                   → api-proxy.php → 127.0.0.1:8765
```

Apache `[P]` (mod_proxy) rewrites are refused on this host (403), so `/api/*` is
proxied by `deploy/api-proxy.php` using curl. PHP sets `Host: 127.0.0.1:8765`
implicitly, which is what the backend's `_host_ok()` check requires.

## Backend process

There is no systemd/sudo for the account, and every process has a hard
`RLIMIT_CPU=120s` limit set by the host — a long-running Python server is
killed by `SIGXCPU` after roughly 40–60 minutes. Two scripts deal with that:

| Script | Role |
|---|---|
| `start-backend.sh` | cron watchdog, runs every minute; launches the supervisor if its `flock` is free |
| `run-backend.sh` | supervisor loop; runs the backend under `timeout 1200` and restarts it on exit |

The supervisor recycles the backend every 20 minutes (`SOCIALAI_BACKEND_TTL`,
default `1200` seconds) — well before the CPU limit — and restarts it within
seconds if it exits for any reason. Each start/exit is logged to
`~/socialai-data/watchdog.log` (`backend exited status=152` confirms the CPU
limit killed it). One supervisor is guaranteed by `flock` on
`~/socialai-data/supervisor.lock`.

```cron
* * * * * /bin/bash /home2/webkarma/socialai-data/start-backend.sh >/dev/null 2>&1
```

Install both scripts with the Python path baked in (replace `__PYTHON_BIN__`
with the `uv` python), `chmod 700` them, and add the cron line above.

Environment (`~/socialai-data/backend.env`, `600`):

```
SOCIALAI_DATA_DIR=/home2/webkarma/socialai-data
SOCIALAI_BACKEND_PORT=8765
SOCIALAI_ALLOWED_ORIGINS=https://socialai.webkarma.co,https://www.socialai.webkarma.co,http://socialai.webkarma.co,http://www.socialai.webkarma.co
SOCIALAI_OAUTH_REDIRECT_URI=https://socialai.webkarma.co/api/oauth/callback
```

## First deploy / upgrade

1. Build locally or on the server with the deploy config:

   ```sh
   cd Frontend
   npm install
   VITE_LOCAL_BACKEND_URL=https://socialai.webkarma.co \
     npx vite build --config vite.config.deploy.ts
   ```

   The build emits `dist/client/_shell.html` (SPA shell) instead of
   `index.html`; copy it as `index.html`.

2. Sync to the server (exclude `node_modules`, `.git`, `data`, `dist`):

   ```sh
   scp -r Frontend backend docs main.py requirements.txt \
       webkarma@162.214.80.34:/home2/webkarma/public_html/socialaiwebkarma/
   ```

3. Publish the build and refresh the proxy/config:

   ```sh
   cp -a Frontend/dist/client/. ~/public_html/socialaiwebkarma/
   cp -f Frontend/dist/client/_shell.html ~/public_html/socialaiwebkarma/index.html
   ```

4. Install `deploy/.htaccess` as the docroot `.htaccess` and
   `deploy/api-proxy.php` as the docroot `api-proxy.php`.

5. Restarting the backend: the supervisor recycles it automatically (every
   `SOCIALAI_BACKEND_TTL` seconds, or after a crash). To force a restart, wait
   for the next cycle or stop the supervisor (it cannot be signalled reliably
   from an SSH session on this host, because jailshell gives each session its
   own PID namespace) and let the cron watchdog launch a fresh one.

   For diagnosing, `~/socialai-data/watchdog.log` records every supervisor
   start and every `backend exited status=...` line.

## Verification

```sh
curl -sS -o /dev/null -w '%{http_code}\n' https://socialai.webkarma.co/            # 200
curl -sS https://socialai.webkarma.co/api/health                                  # {"ok": true, ...}
curl -sS -o /dev/null -w '%{http_code}\n' https://socialai.webkarma.co/Frontend/  # 403
```

ModSecurity rejects the default `Python-urllib` user agent with 406; test
`POST` endpoints with a browser-like `User-Agent` header.

## Security notes

- `~/socialai-data` is `700` and outside the docroot; the SQLite file and
  `backend.env` are `600`.
- `.htaccess` denies direct access to `Frontend/`, `docs/`, `memory/`,
  `scripts/`, `cgi-bin/`, `main.py`, `requirements.txt`, `.env*`, `*.py`,
  `*.sqlite`, `*.log`, `*.md`.
- On Linux the app stores provider secrets base64-encoded in
  `socialai-data/secrets.json` (`600`) instead of Windows DPAPI. Treat the host
  as trusted and rotate provider keys if the account is compromised.
