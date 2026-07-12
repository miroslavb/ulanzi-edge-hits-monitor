#!/usr/bin/env python3
"""edge-hits-agent — HTTP-hits-by-status endpoint for the Ulanzi Edge Hits Monitor.

Runs on the host whose reverse proxy / web server writes a **JSON access log**
(Caddy `format json`, or any JSON-lines log with a numeric status field). It
tails that log, keeps a rolling in-memory window of `(timestamp, status, ip)`
samples, and serves ONE JSON snapshot the Ulanzi plugin renders on a single
tile: request rate + a 2xx/3xx/4xx/5xx breakdown, over a caller-chosen window.

Stdlib only (no pip installs). Read-only on the log file.

Design notes
  * Follows the log across rotation/truncation (inode + size tracking), so a
    `roll` (Caddy) or logrotate doesn't wedge the tailer.
  * "From the internet" filter (on by default): drops requests whose client IP
    is loopback / RFC-1918 / CGNAT-or-tailscale (100.64.0.0/10) / link-local /
    ULA, so internal & tailnet health-checks don't pollute the numbers.
  * The window is a *query param* — one agent serves any window up to
    EHITS_MAX_WINDOW, so the plugin's window setting needs no agent restart.

Env (all optional — safe host-agnostic defaults):
  EHITS_PORT         listen port                 (default 9891)
  EHITS_BIND         bind address                (default 127.0.0.1; set your
                                                   tailnet/LAN IP to expose it)
  EHITS_TOKEN        shared secret               (?token=.. or Authorization: Bearer ..)
  EHITS_LOG          access-log path             (default /var/log/caddy/access.json)
  EHITS_MAX_WINDOW   max retained seconds        (default 3600)
  EHITS_DEFAULT_WINDOW  default window seconds   (default 300)
  EHITS_INTERNET_ONLY   1/0 drop private IPs     (default 1)
  EHITS_STATUS_KEY   dotted path to status       (default "status")
  EHITS_TS_KEY       dotted path to unix ts      (default "ts")
  EHITS_IP_KEYS      comma list of dotted paths to client IP
                     (default "request.client_ip,request.remote_ip,client_ip,remote_ip")
  EHITS_HOST_KEY     dotted path to vhost        (default "request.host")

Endpoints:
  GET /edge (or /)   -> snapshot JSON (accepts ?window=SECONDS)
  GET /healthz       -> "ok"
"""
import ipaddress
import json
import os
import socket
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

# ---- config ----------------------------------------------------------------
PORT = int(os.environ.get("EHITS_PORT", "9891"))
BIND = os.environ.get("EHITS_BIND", "127.0.0.1")
TOKEN = os.environ.get("EHITS_TOKEN", "")
LOG_PATH = os.environ.get("EHITS_LOG", "/var/log/caddy/access.json")
MAX_WINDOW = max(60, int(os.environ.get("EHITS_MAX_WINDOW", "3600")))
DEFAULT_WINDOW = max(5, int(os.environ.get("EHITS_DEFAULT_WINDOW", "300")))
INTERNET_ONLY = os.environ.get("EHITS_INTERNET_ONLY", "1") not in ("0", "false", "no", "")
STATUS_KEY = os.environ.get("EHITS_STATUS_KEY", "status")
TS_KEY = os.environ.get("EHITS_TS_KEY", "ts")
IP_KEYS = [k.strip() for k in os.environ.get(
    "EHITS_IP_KEYS",
    "request.client_ip,request.remote_ip,client_ip,remote_ip").split(",") if k.strip()]
HOST_KEY = os.environ.get("EHITS_HOST_KEY", "request.host")

AGENT_HOST = socket.gethostname()

# rolling window of (ts_seconds: float, status: int) — pruned to MAX_WINDOW.
_samples = deque()
_lock = threading.Lock()
_stats = {"lines": 0, "parsed": 0, "dropped_internal": 0, "newest_ts": 0.0, "started": time.time()}


# ---- helpers ---------------------------------------------------------------
def _dig(obj, dotted):
    """Fetch a nested value by 'a.b.c' path; None if missing."""
    cur = obj
    for part in dotted.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            return None
    return cur


def _is_internet(ip_str):
    """True when ip_str is a routable public address (i.e. a real internet client)."""
    if not ip_str:
        return False
    # strip :port if present (rare in these fields, but be safe for v4)
    if ip_str.count(":") == 1 and "." in ip_str:
        ip_str = ip_str.split(":", 1)[0]
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved:
        return False
    # 100.64.0.0/10 — CGNAT range, also used by Tailscale. Treat as internal.
    if ip.version == 4 and ipaddress.ip_address("100.64.0.0") <= ip <= ipaddress.ip_address("100.127.255.255"):
        return False
    return True


def _class_of(status):
    if 200 <= status < 300:
        return "2xx"
    if 300 <= status < 400:
        return "3xx"
    if 400 <= status < 500:
        return "4xx"
    if 500 <= status < 600:
        return "5xx"
    return "other"


def _ingest(line):
    """Parse one JSON access-log line; append a sample if it's a real request."""
    _stats["lines"] += 1
    line = line.strip()
    if not line or line[0] != "{":
        return
    try:
        rec = json.loads(line)
    except ValueError:
        return
    status = _dig(rec, STATUS_KEY)
    if not isinstance(status, (int, float)):
        return  # not an access line (e.g. Caddy runtime/info log)
    status = int(status)
    if status <= 0:
        return
    ts = _dig(rec, TS_KEY)
    ts = float(ts) if isinstance(ts, (int, float)) else time.time()
    if INTERNET_ONLY:
        ip = None
        for k in IP_KEYS:
            ip = _dig(rec, k)
            if ip:
                break
        if not _is_internet(ip):
            _stats["dropped_internal"] += 1
            return
    with _lock:
        _samples.append((ts, status))
        _stats["parsed"] += 1
        if ts > _stats["newest_ts"]:
            _stats["newest_ts"] = ts
        # opportunistic prune from the left
        cutoff = time.time() - MAX_WINDOW
        while _samples and _samples[0][0] < cutoff:
            _samples.popleft()


# ---- tailer ----------------------------------------------------------------
def _tail_loop():
    """Follow LOG_PATH forever, surviving rotation/truncation. Seeds from the
    tail end (last MAX_WINDOW worth is unknown at start, so we read from EOF and
    let the window fill as new requests arrive)."""
    f = None
    cur_ino = None
    while True:
        try:
            if f is None:
                if not os.path.exists(LOG_PATH):
                    time.sleep(1.0)
                    continue
                f = open(LOG_PATH, "r", encoding="utf-8", errors="replace")
                st = os.fstat(f.fileno())
                cur_ino = st.st_ino
                f.seek(0, os.SEEK_END)  # start at end — only new hits count
            line = f.readline()
            if line:
                _ingest(line)
                continue
            # EOF: check for rotation (new inode) or truncation (size < pos)
            time.sleep(0.4)
            try:
                dstat = os.stat(LOG_PATH)
            except OSError:
                f.close()
                f = None
                continue
            if dstat.st_ino != cur_ino or dstat.st_size < f.tell():
                # rotated or truncated → reopen from the beginning of the new file
                f.close()
                f = open(LOG_PATH, "r", encoding="utf-8", errors="replace")
                st = os.fstat(f.fileno())
                cur_ino = st.st_ino
                f.seek(0, os.SEEK_SET)
        except Exception as e:  # never let the tailer die
            print(f"[edge-hits] tailer error: {e}", flush=True)
            try:
                if f:
                    f.close()
            except Exception:
                pass
            f = None
            time.sleep(1.0)


# ---- snapshot --------------------------------------------------------------
def snapshot(window_s):
    window_s = max(5, min(int(window_s), MAX_WINDOW))
    now = time.time()
    cutoff = now - window_s
    classes = {"2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0, "other": 0}
    codes = {}
    total = 0
    with _lock:
        newest = _stats["newest_ts"]
        for ts, status in reversed(_samples):
            if ts < cutoff:
                break
            total += 1
            classes[_class_of(status)] += 1
            codes[status] = codes.get(status, 0) + 1
    top = sorted(codes.items(), key=lambda kv: (-kv[1], kv[0]))[:5]
    errors = classes["4xx"] + classes["5xx"]
    return {
        "ok": True,
        "ts": int(now * 1000),
        "agent_host": AGENT_HOST,
        "source": os.path.basename(LOG_PATH),
        "window_s": window_s,
        "total": total,
        "rate_per_min": round(total / (window_s / 60.0), 2) if window_s else 0.0,
        "rate_per_s": round(total / window_s, 3) if window_s else 0.0,
        "classes": classes,
        "top_codes": [{"code": c, "count": n} for c, n in top],
        "error_pct": round(100.0 * errors / total, 1) if total else 0.0,
        "internet_only": INTERNET_ONLY,
        "newest_age_s": round(now - newest, 1) if newest else None,
        "max_window_s": MAX_WINDOW,
        "default_window_s": DEFAULT_WINDOW,
    }


# ---- http ------------------------------------------------------------------
_poll_seen = {}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _log_poller(self):
        ip = self.client_address[0]
        now = time.time()
        if now - _poll_seen.get(ip, 0) >= 600:
            _poll_seen[ip] = now
            print(f"[edge-hits] poll from {ip}", flush=True)

    def _send(self, code, body, ctype="application/json"):
        b = body.encode() if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        try:
            self.wfile.write(b)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _authed(self, q):
        if not TOKEN:
            return True
        if q.get("token", [None])[0] == TOKEN:
            return True
        return self.headers.get("Authorization", "") == "Bearer " + TOKEN

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/healthz":
            return self._send(200, "ok", "text/plain")
        if u.path in ("/edge", "/"):
            self._log_poller()
            q = parse_qs(u.query)
            if not self._authed(q):
                return self._send(401, json.dumps({"ok": False, "error": "unauthorized"}))
            try:
                window = int(q.get("window", [DEFAULT_WINDOW])[0])
            except (ValueError, TypeError):
                window = DEFAULT_WINDOW
            return self._send(200, json.dumps(snapshot(window)))
        self._send(404, json.dumps({"ok": False, "error": "not found"}))


def main():
    threading.Thread(target=_tail_loop, daemon=True).start()
    srv = ThreadingHTTPServer((BIND, PORT), Handler)
    print(f"[edge-hits] listening on {BIND}:{PORT} log={LOG_PATH} "
          f"max_window={MAX_WINDOW}s internet_only={INTERNET_ONLY}"
          + (" (token required)" if TOKEN else ""), flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
