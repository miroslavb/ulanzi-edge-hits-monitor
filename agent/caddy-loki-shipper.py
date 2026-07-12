#!/usr/bin/env python3
"""caddy-loki-shipper — tail a JSON access log and push lines to Loki.

Infra glue (NOT part of the Ulanzi plugin): ships the edge's Caddy access log to
a Loki instance so it shows up in Grafana alongside the rest of the LGTM stack.
Stdlib only. Read-only on the log; follows it across rotation/truncation.

Env:
  LOKI_URL     Loki push endpoint   (default http://127.0.0.1:3100/loki/api/v1/push)
  SHIP_LOG     access-log path      (default /var/log/caddy/access.json)
  SHIP_LABELS  extra static labels  (comma k=v; default "job=caddy-edge,host=edge")
  SHIP_BATCH   max lines per push   (default 200)
  SHIP_FLUSH   flush interval sec   (default 2)
"""
import json
import os
import time
import urllib.request
import urllib.error

LOKI_URL = os.environ.get("LOKI_URL", "http://127.0.0.1:3100/loki/api/v1/push")
LOG_PATH = os.environ.get("SHIP_LOG", "/var/log/caddy/access.json")
BATCH = int(os.environ.get("SHIP_BATCH", "200"))
FLUSH = float(os.environ.get("SHIP_FLUSH", "2"))
LABELS = {}
for kv in os.environ.get("SHIP_LABELS", "job=caddy-edge,host=edge").split(","):
    if "=" in kv:
        k, v = kv.split("=", 1)
        LABELS[k.strip()] = v.strip()

_buf = []   # list of (ns_str, line)


def _push():
    global _buf
    if not _buf:
        return
    batch, _buf = _buf, []
    batch.sort(key=lambda e: e[0])   # Loki wants ascending ts per stream
    body = json.dumps({"streams": [{"stream": LABELS, "values": [[ns, ln] for ns, ln in batch]}]}).encode()
    req = urllib.request.Request(LOKI_URL, data=body, method="POST",
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            r.read()
    except urllib.error.HTTPError as e:
        # 4xx (e.g. out-of-order/too-old) — drop the batch, log once, keep going.
        print(f"[loki-shipper] push HTTP {e.code}: {e.read()[:200]!r}", flush=True)
    except Exception as e:
        # transient (network/Loki restart) — requeue to retry on next flush.
        _buf[:0] = batch
        print(f"[loki-shipper] push failed, requeued {len(batch)}: {e}", flush=True)


def _ns(rec):
    ts = rec.get("ts")
    if isinstance(ts, (int, float)):
        return str(int(ts * 1e9))
    return str(time.time_ns())


def _ingest(line):
    line = line.strip()
    if not line or line[0] != "{":
        return
    try:
        rec = json.loads(line)
    except ValueError:
        return
    # only ship access lines (they carry a numeric status), not Caddy runtime logs
    if not isinstance(rec.get("status"), (int, float)):
        return
    _buf.append((_ns(rec), line))


def main():
    print(f"[loki-shipper] {LOG_PATH} -> {LOKI_URL} labels={LABELS}", flush=True)
    f = None
    cur_ino = None
    last_flush = time.time()
    while True:
        try:
            if f is None:
                if not os.path.exists(LOG_PATH):
                    time.sleep(1.0)
                    continue
                f = open(LOG_PATH, "r", encoding="utf-8", errors="replace")
                cur_ino = os.fstat(f.fileno()).st_ino
                f.seek(0, os.SEEK_END)
            line = f.readline()
            if line:
                _ingest(line)
                if len(_buf) >= BATCH:
                    _push(); last_flush = time.time()
                continue
            # EOF
            if time.time() - last_flush >= FLUSH:
                _push(); last_flush = time.time()
            time.sleep(0.3)
            try:
                dstat = os.stat(LOG_PATH)
            except OSError:
                f.close(); f = None; continue
            if dstat.st_ino != cur_ino or dstat.st_size < f.tell():
                f.close()
                f = open(LOG_PATH, "r", encoding="utf-8", errors="replace")
                cur_ino = os.fstat(f.fileno()).st_ino
                f.seek(0, os.SEEK_SET)
        except Exception as e:
            print(f"[loki-shipper] loop error: {e}", flush=True)
            try:
                if f:
                    f.close()
            except Exception:
                pass
            f = None
            time.sleep(1.0)


if __name__ == "__main__":
    main()
