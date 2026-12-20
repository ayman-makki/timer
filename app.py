"""Single-instance countdown service backed by SQLite."""
import calendar
from collections import OrderedDict
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from functools import wraps
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import sqlite3
import threading
import time
import uuid

from flask import Flask, g, jsonify, render_template, request, session
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.exceptions import HTTPException


DURATION_FIELDS = ("years", "months", "days", "hours", "minutes")
TIMER_COLUMNS = "id,title,created_at,ends_at,life"
TIMER_ORDER = "position, created_at DESC, id"


def add_duration(start, values):
    """Apply UTC calendar years/months together, clamp day, then add time."""
    month_index = start.year * 12 + start.month - 1 + values["years"] * 12 + values["months"]
    year, month = divmod(month_index, 12)
    month += 1
    day = min(start.day, calendar.monthrange(year, month)[1])
    return start.replace(year=year, month=month, day=day) + timedelta(
        days=values["days"], hours=values["hours"], minutes=values["minutes"]
    )


def life_deadline(life):
    """Daily routines affect available time, not the target birthday."""
    birth = date.fromisoformat(life["birth_date"])
    year = birth.year + life["lifespan"]
    day = min(birth.day, calendar.monthrange(year, birth.month)[1])
    return datetime(year, birth.month, day, tzinfo=timezone.utc)


def life_calendar(body, created_at):
    life = body["life"]
    if not isinstance(life, dict) or any(field in body for field in DURATION_FIELDS):
        raise ValueError("Choose either a life calendar or a countdown duration.")
    try:
        birth = date.fromisoformat(life["birth_date"])
    except (KeyError, TypeError, ValueError):
        raise ValueError("Invalid birth date.") from None
    if birth.isoformat() != life["birth_date"] or birth > created_at.date():
        raise ValueError("Birth date must not be in the future.")
    lifespan = life.get("lifespan")
    if type(lifespan) is not int or not 1 <= lifespan <= 120 or birth.year + lifespan > 9999:
        raise ValueError("Choose a lifespan between 1 and 120 years.")
    fields = ("sleep_minutes", "eating_minutes", "hygiene_minutes", "screen_minutes")
    deductions = {key: life.get(key, 0) for key in fields}
    if (any(type(value) is not int or value < 0 for value in deductions.values())
            or sum(deductions.values()) > 1440):
        raise ValueError("Daily deductions must be whole minutes totaling at most 24 hours.")
    return dict(birth_date=birth.isoformat(), lifespan=lifespan, **deductions)


def timer_record(row):
    timer = dict(row)
    life = timer.pop("life")
    if life is not None:
        timer["life"] = json.loads(life)
        timer["life"].setdefault("screen_minutes", 0)
    return timer


def create_app(config=None):
    app = Flask(__name__)
    app.config.update(
        DATA_DIR=os.environ.get("DATA_DIR", "data"),
        APP_PASSWORD=os.environ.get("APP_PASSWORD", ""),
        SECRET_KEY=os.environ.get("SESSION_SECRET") or None,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Strict",
        SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "false").lower() == "true",
        PERMANENT_SESSION_LIFETIME=timedelta(days=14),
        MAX_CONTENT_LENGTH=16 * 1024,
    )
    if config:
        app.config.update(config)
    if os.environ.get("TRUST_PROXY", "false").lower() == "true":
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=0, x_port=0, x_prefix=0)

    data_dir = Path(app.config["DATA_DIR"])
    data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    if not app.config["SECRET_KEY"]:
        secret_path = data_dir / ".session-secret"
        try:
            fd = os.open(secret_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            app.config["SECRET_KEY"] = secret_path.read_text().strip()
            if not app.config["SECRET_KEY"]:
                raise RuntimeError("Stored session secret is empty")
        else:
            with os.fdopen(fd, "w") as stream:
                app.config["SECRET_KEY"] = secrets.token_hex(32)
                stream.write(app.config["SECRET_KEY"])

    database_path = data_dir / "timers.sqlite3"
    with closing(sqlite3.connect(database_path, timeout=10)) as initial_db:
        initial_db.execute("PRAGMA journal_mode=WAL")
        with initial_db:
            # Explicitly include schema changes in the transaction and serialize startups.
            initial_db.execute("BEGIN IMMEDIATE")
            version = initial_db.execute("PRAGMA user_version").fetchone()[0]
            if version > 6:
                raise RuntimeError("The timer database was created by a newer application version.")
            # Keep only IDs, so retrying a lost creation response cannot resurrect a deleted timer.
            initial_db.execute("CREATE TABLE IF NOT EXISTS offline_receipts (id TEXT PRIMARY KEY)")
            if version < 2:
                initial_db.execute("""CREATE TABLE timers_next (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    ends_at TEXT NOT NULL
                )""")
                legacy_table = initial_db.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='timers'"
                ).fetchone()
                if legacy_table:
                    initial_db.execute("""INSERT INTO timers_next (id,title,created_at,ends_at)
                        SELECT id,title,created_at,ends_at FROM timers""")
                    initial_db.execute("DROP TABLE timers")
                initial_db.execute("ALTER TABLE timers_next RENAME TO timers")
            if version < 3:
                initial_db.execute("ALTER TABLE timers ADD COLUMN life TEXT")
            # Version 4 shortened the deadline instead of scaling available time.
            if version == 4:
                rows = initial_db.execute("SELECT id, life FROM timers WHERE life IS NOT NULL").fetchall()
                for timer_id, life in rows:
                    end = life_deadline(json.loads(life))
                    initial_db.execute("UPDATE timers SET ends_at=? WHERE id=?",
                                       (end.isoformat(timespec="milliseconds").replace("+00:00", "Z"), timer_id))
            if version < 6:
                # Number existing timers in their previous newest-first order.
                initial_db.execute("ALTER TABLE timers ADD COLUMN position INTEGER NOT NULL DEFAULT 0")
                initial_db.execute("""UPDATE timers SET position=(SELECT COUNT(*) FROM timers AS newer
                    WHERE newer.created_at > timers.created_at
                       OR (newer.created_at = timers.created_at AND newer.id < timers.id))""")
                initial_db.execute("PRAGMA user_version=6")
    database_path.chmod(0o600)

    password = app.config["APP_PASSWORD"]
    password_digest = hashlib.sha256(password.encode()).digest()
    password_version = hmac.new(
        app.config["SECRET_KEY"].encode(), password.encode(), hashlib.sha256
    ).hexdigest()
    attempts = OrderedDict()
    attempt_lock = threading.Lock()

    def database():
        if "database" not in g:
            g.database = sqlite3.connect(database_path, timeout=10)
            g.database.row_factory = sqlite3.Row
        return g.database

    @app.teardown_appcontext
    def close_database(_error):
        connection = g.pop("database", None)
        if connection is not None:
            connection.close()

    def authenticated():
        return not password or hmac.compare_digest(str(session.get("password_version", "")), password_version)

    def require_auth(handler):
        @wraps(handler)
        def protected(*args, **kwargs):
            if not authenticated():
                return jsonify(error="Please sign in to continue."), 401
            return handler(*args, **kwargs)
        return protected

    def json_body():
        body = request.get_json()
        if not isinstance(body, dict):
            raise ValueError("Expected a JSON object.")
        return body

    @app.before_request
    def protect_mutations():
        if request.path.startswith("/api/") and request.method in {"POST", "DELETE"}:
            # Cross-origin forms cannot send this header; no CORS is enabled.
            if request.headers.get("X-Requested-With") != "Minuteur" or not request.is_json:
                return jsonify(error="A same-origin JSON request is required."), 403

    @app.after_request
    def security_headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "same-origin"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self'; "
            "img-src 'self' data:; connect-src 'self'; font-src 'self'; "
            "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        )
        if request.path.startswith("/api/") or request.path == "/":
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.errorhandler(HTTPException)
    def http_error(error):
        if request.path.startswith("/api/"):
            return jsonify(error=error.description), error.code
        return error

    @app.get("/")
    def index():
        return render_template("index.html")

    shell = ["/", "/static/app.js", "/static/life.js", "/static/style.css", "/static/manifest.webmanifest",
             "/static/icon-180.png", "/static/icon-192.png", "/static/icon-512.png",
             "/static/crepuscule.webp", "/static/fonts/lora.woff2", "/static/fonts/amiri.woff2"]
    # A new shell must install atomically, even when only the HTML or CSS changes.
    revision = hashlib.sha256()
    for path in ["templates/index.html", "templates/sw.js", *shell[1:]]:
        revision.update((Path(app.root_path) / path.lstrip("/")).read_bytes())

    @app.get("/sw.js")
    def service_worker():
        script = render_template("sw.js", shell=shell, revision=revision.hexdigest())
        return app.response_class(script, mimetype="text/javascript", headers={"Cache-Control": "no-cache"})

    @app.get("/healthz")
    def health():
        database().execute("SELECT id FROM timers LIMIT 1").fetchone()
        return jsonify(status="ok")

    @app.get("/api/session")
    def session_status():
        return jsonify(authenticated=authenticated(), password_required=bool(password))

    @app.post("/api/login")
    def login():
        try:
            supplied = json_body().get("password", "")
        except ValueError as error:
            return jsonify(error=str(error)), 400
        if not isinstance(supplied, str):
            return jsonify(error="Password must be text."), 400
        if not password:
            return jsonify(authenticated=True)
        peer = request.remote_addr or "unknown"
        now = time.monotonic()
        with attempt_lock:
            count, expires = attempts.get(peer, (0, now + 900))
            if now >= expires:
                count, expires = 0, now + 900
            if count >= 10:
                response = jsonify(error="Too many sign-in attempts. Try again in 15 minutes.")
                response.headers["Retry-After"] = str(max(1, int(expires - now)))
                return response, 429
            if not hmac.compare_digest(hashlib.sha256(supplied.encode()).digest(), password_digest):
                attempts[peer] = (count + 1, expires)
                attempts.move_to_end(peer)
                if len(attempts) > 1024:
                    attempts.popitem(last=False)
                return jsonify(error="Incorrect password."), 401
            attempts.pop(peer, None)
        session.clear()
        session.permanent = True
        session["password_version"] = password_version
        return jsonify(authenticated=True)

    @app.post("/api/logout")
    def logout():
        session.clear()
        return jsonify(authenticated=not bool(password))

    @app.get("/api/timers")
    @require_auth
    def list_timers():
        rows = database().execute(f"SELECT {TIMER_COLUMNS} FROM timers ORDER BY {TIMER_ORDER}").fetchall()
        return jsonify(timers=[timer_record(row) for row in rows])

    @app.post("/api/timers/order")
    @require_auth
    def reorder_timers():
        try:
            ids = json_body().get("ids")
            if (not isinstance(ids, list) or not all(isinstance(timer_id, str) for timer_id in ids)
                    or len(set(ids)) != len(ids)):
                raise ValueError("Expected a list of distinct timer IDs.")
        except ValueError as error:
            return jsonify(error=str(error)), 400
        requested = set(ids)
        connection = database()
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            current = [row[0] for row in connection.execute(f"SELECT id FROM timers ORDER BY {TIMER_ORDER}")]
            # Listed timers take the slots they occupy; timers another device added or a
            # stale client omitted keep theirs. Unknown (deleted) IDs are ignored.
            existing = set(current)
            moved = iter([timer_id for timer_id in ids if timer_id in existing])
            order = [next(moved) if timer_id in requested else timer_id for timer_id in current]
            connection.executemany("UPDATE timers SET position=? WHERE id=?",
                                   [(position, timer_id) for position, timer_id in enumerate(order)])
        return "", 204

    @app.post("/api/timers")
    @require_auth
    def create_timer():
        try:
            body = json_body()
            title = body.get("title", "")
            if not isinstance(title, str) or not 1 <= len(title.strip()) <= 120:
                raise ValueError("Give your timer a name between 1 and 120 characters.")
            timer_id = body.get("id")
            if "id" in body or "created_at" in body:
                # Offline clients replay the original start time, not the reconnect time.
                created_at = body.get("created_at")
                if not isinstance(timer_id, str) or not isinstance(created_at, str):
                    raise ValueError("Expected an offline timer ID and UTC start time.")
                try:
                    now = datetime.fromisoformat(created_at)
                    if (uuid.UUID(timer_id, version=4).hex != timer_id
                            or not created_at.endswith("Z") or now.tzinfo != timezone.utc):
                        raise ValueError
                except ValueError:
                    raise ValueError("Invalid offline timer ID or UTC start time.") from None
            else:
                timer_id = uuid.uuid4().hex
                now = datetime.now(timezone.utc)
            if "life" in body:
                life = life_calendar(body, now)
                end = life_deadline(life)
            else:
                values = {field: body.get(field, 0) for field in DURATION_FIELDS}
                if any(type(value) is not int or value < 0 or value > 9999 for value in values.values()):
                    raise ValueError("Duration fields must be whole numbers from 0 to 9999.")
                if not any(values.values()):
                    raise ValueError("Choose a duration of at least one minute.")
                try:
                    end = add_duration(now, values)
                except (ValueError, OverflowError):
                    raise ValueError("This duration goes beyond the supported calendar (year 9999).") from None
        except ValueError as error:
            return jsonify(error=str(error)), 400
        timer = dict(id=timer_id, title=title.strip(),
                     created_at=now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                     ends_at=end.isoformat(timespec="milliseconds").replace("+00:00", "Z"))
        if "life" in body:
            timer["life"] = life
        connection = database()
        with connection:
            if "id" in body:
                receipt = connection.execute("INSERT OR IGNORE INTO offline_receipts VALUES (?)", (timer_id,))
                if not receipt.rowcount:
                    existing = connection.execute(f"SELECT {TIMER_COLUMNS} FROM timers WHERE id=?",
                                                  (timer_id,)).fetchone()
                    if not existing:
                        return jsonify(error="Timer already deleted."), 410
                    if timer_record(existing) != timer:
                        return jsonify(error="This timer ID is already in use."), 409
                    return jsonify(timer=timer)
            # New timers go first, as on the client that created them.
            inserted = connection.execute(
                "INSERT INTO timers (id,title,created_at,ends_at,life,position) "
                "VALUES (?,?,?,?,?,(SELECT COALESCE(MIN(position), 0) - 1 FROM timers)) "
                "ON CONFLICT(id) DO NOTHING",
                (timer_id, timer["title"], timer["created_at"], timer["ends_at"],
                 json.dumps(timer["life"]) if "life" in timer else None)
            )
            if not inserted.rowcount:
                return jsonify(error="This timer ID is already in use."), 409
        return jsonify(timer=timer), 201

    @app.delete("/api/timers/<timer_id>")
    @require_auth
    def delete_timer(timer_id):
        connection = database()
        with connection:
            result = connection.execute("DELETE FROM timers WHERE id=?", (timer_id,))
        if not result.rowcount:
            return jsonify(error="Timer not found."), 404
        return "", 204

    return app


app = create_app()
