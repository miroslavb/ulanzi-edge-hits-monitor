# Changelog

## 1.0.1

- **Headline metric toggle.** The big number can now show either the **rate**
  (req/min) or the **total hits in the window** — set it in the tile's *Show*
  setting. (Rate over a longer window averages a recent burst down, which read as
  a "bug"; Total is monotonic with window and matches the "hits" intuition.)
- **Key gestures.** **Tap** the key to cycle the window (1m → 5m → 15m → 30m → 1h);
  **hold** (≥ 450 ms) to toggle Rate ⇄ Total. Both are persisted back to Studio.
  Decks that emit only the single `run` event fall back to tap-cycles-window
  (auto-detected via keydown/keyup, so the two gestures never double-fire).

## 1.0.0

First release.

- **Agent** (`edge-hits-agent.py`, stdlib): tails a JSON access log, keeps a
  rolling window of `(ts, status, client-ip)`, filters to real internet clients
  (drops private / loopback / CGNAT-or-tailscale / link-local), and serves
  `GET /edge?window=SECONDS` with a counts-by-status-class snapshot. Follows the
  log across rotation/truncation; never blocks; optional bearer token.
- **Plugin** (one action, *Edge Hits Tile*): a single SVG key showing requests
  per minute + a 2xx/3xx/4xx/5xx stacked bar and per-class legend over a window
  chosen in settings (1 min … 1 hour). Dark/light themes; offline & stale dots.
- D200H-safe rendering: explicit rects (no `clip-path`, no `stroke-dasharray`,
  no viewBox offset — the deck's SVG renderer mishandles all three).
- Studio-restart resilience: the agent address is persisted next to the plugin
  code and used as the startup URL, so a Studio restart that drops key settings
  doesn't take the tile down.
- `pack.sh` builds the plugin + standalone agent zips; `test/preview.mjs` drives
  the real sampler + renderer against a live agent and writes a visual preview.
