# edge-hits-agent

A tiny (stdlib-only) HTTP endpoint that tails a **JSON access log** and reports
HTTP hits by status class over a rolling window. It runs on your edge host (the
reverse proxy / web server that faces the internet); the Ulanzi **Edge Hits
Monitor** plugin polls it and draws the result on one deck key.

## Requirements

* Python 3.8+ (no pip packages).
* A web server writing a **JSON-lines access log** with a numeric status field.
  For **Caddy**, add a `log` directive to the site(s) you want counted:

  ```caddy
  example.com {
      log {
          output file /var/log/caddy/access.json {
              roll_size 50MiB
              roll_keep 5
              roll_keep_for 168h
          }
          format json
      }
      # … your reverse_proxy / file_server …
  }
  ```

  Any JSON-lines log works — point `EHITS_STATUS_KEY` / `EHITS_TS_KEY` /
  `EHITS_IP_KEYS` at the right fields (defaults match Caddy's schema).

## Install

```bash
sudo mkdir -p /opt/edge-hits
sudo cp edge-hits-agent.py /opt/edge-hits/
sudo cp edge-hits-agent.service /etc/systemd/system/
# edit the unit: set EHITS_BIND to your LAN/tailnet IP and EHITS_LOG to your log
sudo systemctl daemon-reload
sudo systemctl enable --now edge-hits-agent
curl "http://<bind-ip>:9891/edge?window=300"
```

Expose it only on a trusted network (bind to a LAN/tailnet IP, or set
`EHITS_TOKEN`). The agent is read-only and never writes to the log.

## Endpoints

| Path | Description |
|------|-------------|
| `GET /edge?window=SECONDS` | snapshot for the last `window` seconds (clamped to `EHITS_MAX_WINDOW`) |
| `GET /healthz` | `ok` |

Example response:

```json
{
  "ok": true, "ts": 1783852535889, "agent_host": "edge", "source": "access.json",
  "window_s": 300, "total": 138, "rate_per_min": 27.6, "rate_per_s": 0.46,
  "classes": { "2xx": 135, "3xx": 1, "4xx": 2, "5xx": 0, "other": 0 },
  "top_codes": [ { "code": 200, "count": 133 }, { "code": 404, "count": 2 } ],
  "error_pct": 1.4, "internet_only": true, "newest_age_s": 3.4,
  "max_window_s": 3600, "default_window_s": 300
}
```

## Configuration (environment)

| Var | Default | Meaning |
|-----|---------|---------|
| `EHITS_PORT` | `9891` | listen port |
| `EHITS_BIND` | `127.0.0.1` | bind address (set your LAN/tailnet IP to expose it) |
| `EHITS_TOKEN` | – | shared secret (`?token=…` or `Authorization: Bearer …`) |
| `EHITS_LOG` | `/var/log/caddy/access.json` | access-log path |
| `EHITS_MAX_WINDOW` | `3600` | max retained seconds |
| `EHITS_DEFAULT_WINDOW` | `300` | window used when the caller omits `?window=` |
| `EHITS_INTERNET_ONLY` | `1` | drop private / loopback / CGNAT-or-tailscale (100.64/10) / link-local client IPs |
| `EHITS_STATUS_KEY` | `status` | dotted path to the status field |
| `EHITS_TS_KEY` | `ts` | dotted path to the unix timestamp |
| `EHITS_IP_KEYS` | `request.client_ip,request.remote_ip,client_ip,remote_ip` | client-IP fields to try, in order |
| `EHITS_HOST_KEY` | `request.host` | dotted path to the vhost (reserved for future use) |

## Notes

* The tailer starts at **end-of-file** and follows across rotation/truncation
  (inode + size tracking), so a log `roll` or logrotate never wedges it. Counts
  reflect hits **since the agent started** until the window fills.
* "From the internet" means the client IP is a routable public address. Internal
  and tailnet health-checks are excluded (turn off with `EHITS_INTERNET_ONLY=0`).

## Optional: ship the same log to Grafana Loki

`caddy-loki-shipper.py` is a small, independent companion (stdlib, read-only)
that tails the same JSON access log and batch-pushes it to a **Loki** instance,
so the raw access log and a status-class breakdown also show up in Grafana next
to the rest of your LGTM stack. It's optional and unrelated to the deck tile.

```bash
LOKI_URL=http://loki:3100/loki/api/v1/push \
SHIP_LOG=/var/log/caddy/access.json \
SHIP_LABELS=job=caddy-edge,host=edge \
python3 caddy-loki-shipper.py
```

Query in Grafana with e.g. `sum(count_over_time({job="caddy-edge"} | json | status=~"5.." [$__interval]))`.
