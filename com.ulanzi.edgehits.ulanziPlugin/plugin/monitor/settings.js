// settings.js — normalise Property Inspector settings (pure).
//
// One action: the Edge Hits Tile. Each tile carries:
//   * agentUrl — where the edge-hits-agent is reachable
//   * window   — aggregation window in SECONDS (the agent computes over this)
//   * refresh  — poll interval in ms
//   * theme    — dark | light

export const DEFAULT_MS = 3000;
export const DEFAULT_AGENT = 'http://127.0.0.1:9891';
export const DEFAULT_WINDOW = 300;               // 5 minutes

function clampInt(v, lo, hi, def) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def;
}
function theme(v) { return v === 'light' ? 'light' : 'dark'; }
function agentUrl(v) { return (v && String(v).trim()) || ''; }

export function readTileSettings(param = {}) {
  return {
    theme: theme(param.theme),
    metric: param.metric === 'total' ? 'total' : 'rate',   // headline: req/min vs hits-in-window
    agentUrl: agentUrl(param.agentUrl),
    window: clampInt(param.window, 5, 3600, DEFAULT_WINDOW),
    refresh: clampInt(param.refresh, 1000, 60000, DEFAULT_MS),
  };
}
