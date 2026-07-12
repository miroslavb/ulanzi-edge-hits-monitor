// settings.js — normalise Property Inspector settings (pure).
//
// One action: the Edge Hits Tile. Each tile carries:
//   * agentUrl — where the edge-hits-agent is reachable
//   * window   — aggregation window in SECONDS (the agent computes over this)
//   * refresh  — poll interval in ms
//   * theme    — dark | light

import { normalizeAgentUrl } from './EdgeSampler.js';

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

// --- Host Switch action ------------------------------------------------------
// A cycler key holding a list of edge agents ({alias, url}). Pressing it moves
// the active data source that every Edge Hits Tile reads from, to the next host.

export function readSwitchSettings(param = {}) {
  const hosts = Array.isArray(param.hosts)
    ? param.hosts
        .map((h) => ({
          alias: String((h && h.alias) || '').trim(),
          url: normalizeAgentUrl((h && h.url) || ''),   // canonical: dedup source keys
          icon: String((h && h.icon) || '').trim() || 'server',
        }))
        .filter((h) => h.url)
    : [];
  return {
    hosts,
    theme: theme(param.theme),
    metric: param.metric === 'total' ? 'total' : 'rate',
    window: clampInt(param.window, 5, 3600, DEFAULT_WINDOW),
    refresh: clampInt(param.refresh, 1000, 60000, DEFAULT_MS),
  };
}

// Ordered list of sources this switcher cycles through.
// Each entry: { id, alias, url, icon }.
export function buildHostCycle(s) {
  return (s.hosts || []).map((h) => ({ id: 'r:' + h.url, alias: h.alias || h.url, url: h.url, icon: h.icon || 'server' }));
}
