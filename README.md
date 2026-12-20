# La mort se rapproche

A shared space for reflecting on Qur’an 3:185 and setting reminders to do good today. Timers and life calendars are shared by everyone using the same Flask and SQLite instance. A calendar’s chosen age is a reference point, not a prediction.

## Install and use offline

Serve the app over **HTTPS** (or `localhost` for development). Select **Installer l’application** in the footer, or use the browser menu:

- **iPhone:** Safari → Share → Add to Home Screen → Add. Leave **Open as Web App** enabled if offered.
- **Android:** Chrome → ⋮ → Add to Home screen → Install.
- **Mac:** Safari (macOS Sonoma or newer) → File → Add to Dock, or use Chrome’s install icon in the address bar.

Open the installed app **once while online**, sign in if required, and let the timer list load. The installed app may have separate storage from the browser. Once loaded, you can reopen it offline, view the countdowns and create or delete timers. Changes sync with the shared list when the app is open and connected again. A timer starts when you save it, not when it syncs. Keep the device clock accurate.

Use a trusted device: the last list and unsynced changes are stored locally and readable without a network check. Passwords are not saved by the app. Sign out online to clear the local copy. If the server rejects an expired session, sign in again to sync pending changes. Clearing site data or removing the app can erase unsynced changes.

## Local development

Requires Python 3.12.

```sh
python3.12 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
export APP_PASSWORD='choose-a-password'
flask --app app run --host 127.0.0.1 --port 8000
```

Open <http://localhost:8000>. The Flask development server is for local development only. Data defaults to `./data`; local cookies default to non-secure and proxy trust defaults to disabled. Environment variables must be exported for this command; the application does not require a dotenv loader.

**Without `APP_PASSWORD`, anyone who can reach the app can read, create, change and delete all timers.** Setting a password gates the shared instance, not individual timers.

Run the behavioral checks with `python -m unittest -v`. They cover calendar boundaries, SQLite persistence, validation, password sessions, and request protection.

## Docker

```sh
docker build -t minuteur .
docker volume create minuteur-data
docker run -d --name minuteur --restart unless-stopped \
  -p 8000:8000 \
  -v minuteur-data:/data \
  -e APP_PASSWORD='choose-a-password' \
  -e COOKIE_SECURE=false \
  minuteur
```

This example uses local HTTP. For production HTTPS, use `COOKIE_SECURE=true` (the image default) and place the app behind your trusted reverse proxy. The container runs as UID/GID `10001:10001`, using one Gunicorn worker with four threads, and checks `/healthz` with Python's standard library. Named volumes inherit the writable `/data` ownership. A host bind mount must be writable by UID 10001; do not solve permissions by running the app as root.

## Docker Compose

```sh
cp .env.example .env
# Edit .env: set APP_PASSWORD and use COOKIE_SECURE=true for HTTPS.
docker compose up -d --build
docker compose logs -f
```

Compose publishes host port 8000 and persists `/data` in the `sqlite-data` named volume. It defaults `COOKIE_SECURE` to `false` for local HTTP and enables proxy trust, matching the image's proxy setting. Compose reads `.env` for the password, optional session secret and cookie setting; its `TRUST_PROXY` value is explicitly `true` in `compose.yaml`. The `.env.example` proxy value instead documents the direct, non-proxied local development setting.

```sh
docker compose down
```

This keeps the data volume. **`docker compose down -v` deletes the volume and its timers.** Do not run multiple replicas; deploy one instance with one Gunicorn worker against the local SQLite volume.

## Coolify

1. Create an application from this repository and select the **Dockerfile** build pack, using `Dockerfile` at the repository root.
2. Set the application/container port to **8000** and configure your domain with HTTPS.
3. Add persistent volume storage mounted at **`/data`**. Ensure it is writable by UID/GID `10001:10001`.
4. Set `APP_PASSWORD` to a strong shared password. Set `COOKIE_SECURE=true` and `TRUST_PROXY=true`.
5. Deploy a single replica. `/healthz` is the unauthenticated health endpoint.

`SESSION_SECRET` is optional. If unset or empty, the app generates a secret in `/data/.session-secret`, preserving sessions across restarts. If provided, use a long random value (for example, generate one with `python -c 'import secrets; print(secrets.token_hex(32))'`) and keep it stable. Replacing the secret invalidates existing sessions.

### HTTPS and proxy trust

`COOKIE_SECURE=true` restricts session cookies to HTTPS; use `false` only for local HTTP. `TRUST_PROXY=true` trusts **exactly one proxy hop**, not an arbitrary chain. The proxy must overwrite forwarded headers and the application port must not be publicly reachable around it. Restrict direct access with your deployment network/firewall. If there is no proxy, set `TRUST_PROXY=false` (override it in `compose.yaml` when using Compose). If your deployment has multiple proxies, configure the edge/proxy topology to meet this one-hop contract rather than blindly trusting additional client-supplied headers.

## Countdown semantics

Year and month inputs are added as UTC calendar offsets, clamping the day to the last valid day of the target month (for example, January 31 plus one month becomes February 28, or February 29 in a leap year). Days, hours and minutes are then added. UTC calculation avoids daylight-saving changes affecting durations.

Each timer displays four independent totals: years, months, weeks and days. Each is rounded down from the entire remaining duration. A year is **365.2425 days**, a month is **365.2425 / 12 days**, a week is **7 days**, and a day is **24 hours**. Year/month totals are approximate fixed equivalents, not a fresh calendar calculation. Under one day, all four totals are zero.

The red-on-black seven-segment display shows the four totals on the first line and `HH:MM:SS` on the second. The second line counts down the time left after subtracting whole days: 2 days, 3 hours and 4 minutes displays `03:04:00`. Numbers in the totals are grouped with spaces (for example, `3 000 000`). Desktop shows two timer cards per row; mobile shows one.

Choose **Nouveau rappel** for a countdown or **Vie en mois** for a life calendar. Both appear on the shared dashboard, work offline and rotate together in full screen.

## Life in months

Enter a birth date and target age (1–120 years). Sleep, meals, hygiene and screen time reduce the available share of each day, **not the target age**. Enter sleep and combined phone, TV and computer use in hours (rounded to the nearest minute), meals and hygiene in minutes. Blank fields deduct nothing. Count overlapping activities only once; the total cannot exceed 24 hours. Birth dates and routines are shared with everyone who can access the instance.

The countdown multiplies the time until the target birthday at midnight UTC by the available fraction of a day. For a birth date of 20 December 1990, a target of 72 years and 12 hours of daily sleep, the deadline is 20 December 2062. On 20 December 2026, 18 of the 36 available years have elapsed and 18 remain. The clock counts down one available second every two real seconds in this example. February 29 birthdays use February 28 in non-leap years.

Each row shows one year as 12 monthly cells, grouped into quarters. Read down each column of years, then move to the next column on the right. Age labels mark five-year groups.

The grid starts with the lifetime shares of sleep (purple), meals (yellow), hygiene (blue) and screen time (pink), in that order. Each nonzero activity gets at least one cell. The remaining cells show available time: gray for elapsed, orange for the current month and green for the future. The red counters show independent totals of available weeks and days remaining, plus `HH:MM:SS` after whole days. They stop at zero.

## Order

New timers and calendars appear first. To reorder them, drag a card by its dotted handle (mouse or touch; hold near the top or bottom edge to scroll), or focus the handle and use the arrow keys. The order is saved on the server, shared with every device on the instance, and works offline like other changes.

## Full screen

Choose **Plein écran** to show one timer at a time in dashboard order. Every 10 seconds the next timer slides in from the left, looping back to the first. Swipe left for the next timer or right for the previous one. Swiping works in both directions across the ends of the list and restarts the 10-second interval unless paused. **Pause** stops automatic rotation without stopping the countdown or swiping; **Reprendre** restarts it. Choose **Quitter** or press Escape to return to the dashboard. Browsers without fullscreen support use the available window instead.

## Backups

SQLite can have active journal/WAL sidecar files. **Do not copy only the database file while the app is running.** Use SQLite's online backup API or the `sqlite3` shell's `.backup` command against the actual database file:

```sh
# Database: /data/timers.sqlite3 in Docker, ./data/timers.sqlite3 locally.
# Set DATABASE_PATH and an independent BACKUP_PATH before running.
sqlite3 "$DATABASE_PATH" ".backup '$BACKUP_PATH'"
```

Run this where the data volume is accessible and `sqlite3` is installed; the production image intentionally does not include the SQLite command-line tool. Store backups outside the live volume and also preserve `/data/.session-secret` securely if retaining sessions matters.

Alternatively, stop the container (`docker compose stop` or `docker stop minuteur`), copy the entire `/data` directory from its volume to independent storage, then start it again. Restore with the application stopped, preserving ownership for UID/GID 10001. Protect backups because they contain shared timer data and may include the session secret.
