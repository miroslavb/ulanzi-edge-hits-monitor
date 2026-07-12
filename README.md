# Ulanzi Edge Hits Monitor

A [Ulanzi Deck](https://www.ulanzi.com/) plugin that shows, on **one key**, the
HTTP hits reaching your edge (reverse proxy / web server) **from the internet** —
requests per minute plus a **2xx / 3xx / 4xx / 5xx** status breakdown, over a
window you choose (1 min … 1 hour).

![tile preview](test/montage.png)

It is a sibling of the Ulanzi *System Monitor* / *Inference Monitor* plugins and
reuses the same interface model: a small **agent** runs on the host that has the
data, and the plugin polls it and renders. Pure SVG tiles, no native deps.

## How it works

```
internet ──▶ your edge (Caddy/nginx, JSON access log)
                     │  tails the log, aggregates by status class
                     ▼
              edge-hits-agent  ──GET /edge?window=SECONDS──▶  Ulanzi plugin ──▶ deck key
```

* **`agent/edge-hits-agent.py`** — stdlib Python; tails a JSON access log, keeps
  a rolling window of `(timestamp, status, client-ip)`, filters to real internet
  clients, and serves one JSON snapshot. See [`agent/README.md`](agent/README.md).
* **`com.ulanzi.edgehits.ulanziPlugin/`** — the deck plugin. Two actions:
  * **Edge Hits Tile** — the metric key (window / refresh / theme / metric / agent).
  * **Edge Host Switch** — an optional cycler key: enter several agents (alias +
    address + icon) and press to switch the data source every tile reads from.

## The tile

* **Header** — the window (e.g. `5 MIN`).
* **Centre** — requests per minute over that window.
* **Bar** — a stacked bar of the status classes (2xx green · 3xx blue · 4xx amber
  · 5xx red), sized by share of traffic.
* **Legend** — the per-class counts, each coloured by its class.
* **Corner dot** — red when the agent is unreachable (`edge off`), amber when the
  newest sample is stale (> 90 s old).

### Multiple edges (Host Switch)

Add an **Edge Host Switch** key, list your agents (alias + `http://host:9891` +
an icon), and press it to cycle which edge the tiles show — the key displays the
current host's icon, alias and headline. Handy for one deck watching several
edges. A lone tile without a switch just uses its own Agent address.

![host switch preview](test/montage-switch.png)

## Quick start

1. **Enable a JSON access log** on your edge and **install the agent** — see
   [`agent/README.md`](agent/README.md). Bind it to a LAN/tailnet IP.
2. **Install the plugin**: `./pack.sh` → drag `dist/com.ulanzi.edgehits.ulanziPlugin-*.zip`
   into Ulanzi Studio (or copy the folder into the Studio plugins directory).
3. Add an **Edge Hits Tile** to a key, open its settings, set **Agent address**
   to `http://<agent-ip>:9891`, pick a **Window**, done.

## Build

```bash
./pack.sh          # → dist/com.ulanzi.edgehits.ulanziPlugin-<ver>.zip + edge-hits-agent-<ver>.zip
EDGE_URL=http://<agent-ip>:9891 node test/preview.mjs   # e2e check + test/preview.html
```

## License

MIT
