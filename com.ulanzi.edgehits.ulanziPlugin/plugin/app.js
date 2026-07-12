// Main service for the Edge Hits Monitor Ulanzi plugin.
//
// One action — "Edge Hits Tile" — renders HTTP hits to your edge from the
// internet, broken down by status class (2xx/3xx/4xx/5xx), over a window you set
// in the tile's settings. Data comes from a small edge-hits-agent that tails the
// edge's JSON access log and serves GET /edge?window=SECONDS.
//
// A single EdgeSampler polls the agent; each tile requests its own window and
// the sampler caches the last good snapshot per window. Keys render independently
// keyed by the stable actionid (D200H-safe).
//
// Studio-restart resilience: the agent address is persisted next to the code and
// used as the startup URL instead of the localhost default, because Ulanzi Studio
// does not reliably re-deliver stored key settings to the backend after a restart.

import path from 'path';
import { fileURLToPath } from 'url';
import { UlanziApi } from './common-node/index.js';
import EdgeSampler from './monitor/EdgeSampler.js';
import { tileDataUri } from './monitor/render.js';
import { readTileSettings, DEFAULT_MS, DEFAULT_WINDOW, DEFAULT_AGENT } from './monitor/settings.js';
import { loadAgentUrl, saveAgentUrl } from './monitor/persist.js';

const PLUGIN_UUID = 'com.ulanzi.ulanzistudio.edgehits';
const MIN_MS = 1000, MAX_MS = 60000;

const $UD = new UlanziApi();

const PERSIST_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'monitor', '.agent-url.json');
const sampler = new EdgeSampler(loadAgentUrl(PERSIST_FILE) || DEFAULT_AGENT);

const tiles = {};      // actionid -> { id, context, active, theme, agentUrl, window, refresh }
let refreshMs = DEFAULT_MS;
let timer = null;

$UD.connect(PLUGIN_UUID);
$UD.onConnected(() => {
  $UD.logMessage('Edge Hits Monitor plugin connected', 'info');
  startTimer();
  sampler.sample(windows()).finally(paint);   // prime so keys show data immediately
});

function decode(ctx) {
  const dec = $UD.decodeContext(ctx);
  return { id: dec.actionid || ctx, key: dec.key, uuid: dec.uuid || '' };
}

// The latest non-empty agent address wins; every applied change is persisted so
// the next plugin start survives a Studio restart that drops the stored settings.
function applyAgentUrl(url) {
  if (!url) return;
  const before = sampler.base;
  sampler.setUrl(url);
  if (sampler.base !== before) saveAgentUrl(PERSIST_FILE, url);
}

// Studio sometimes re-adds keys after a restart WITHOUT their stored params.
// Actively pull the saved settings once per actionid (reply → didReceiveSettings).
const settingsRequested = new Set();
function pullSettingsIfMissing(jsn, parsed) {
  if (parsed.agentUrl) return;
  const { id } = decode(jsn.context);
  if (settingsRequested.has(id)) return;
  settingsRequested.add(id);
  try { $UD.getSettings(jsn.context); } catch (e) { /* fail-open */ }
}

function windows() {
  const ws = Object.values(tiles).map((t) => t.window || DEFAULT_WINDOW);
  return ws.length ? ws : [DEFAULT_WINDOW];
}

function upsert(jsn) {
  const { id } = decode(jsn.context);
  if (!tiles[id]) tiles[id] = { id, context: jsn.context, active: true };
  tiles[id].context = jsn.context;
  Object.assign(tiles[id], readTileSettings(jsn.param));
  applyAgentUrl(tiles[id].agentUrl);
  pullSettingsIfMissing(jsn, tiles[id]);
  recomputeRefresh();
  // Fetch this tile's (possibly new) window now, then paint.
  sampler.sample(windows()).finally(() => paintTile(tiles[id]));
}

$UD.onAdd((jsn) => upsert(jsn));
$UD.onParamFromPlugin((jsn) => upsert(jsn));
$UD.onParamFromApp((jsn) => upsert(jsn));
$UD.onDidReceiveSettings((jsn) => {
  if (!jsn || !jsn.context) return;
  upsert({ context: jsn.context, param: jsn.param || jsn.settings || {} });
});

$UD.onSetActive((jsn) => {
  const { id } = decode(jsn.context);
  if (tiles[id]) tiles[id].active = !!jsn.active;
});

$UD.onClear((jsn) => {
  if (!jsn.param) return;
  for (const item of jsn.param) delete tiles[decode(item.context).id];
});

// --- press interactions ------------------------------------------------------
// Two gestures on the key:
//   * tap  (short press)      → cycle the WINDOW (1m → 5m → 15m → 30m → 1h → …)
//   * hold (press ≥ HOLD_MS)  → toggle the headline METRIC (req/min ⇄ hits)
// Implemented from keydown/keyup timing. Decks that only emit the single `run`
// event still work: `run` then cycles the window (tap behaviour). We auto-detect
// which model the deck uses so the two never double-fire.
const WINDOW_CYCLE = [60, 300, 900, 1800, 3600];
const HOLD_MS = 450;
let sawKeyEvents = false;      // deck delivers keydown/keyup → ignore `run`
const downAt = {};             // actionid -> keydown timestamp

function persistTile(inst) {
  try {
    $UD.setSettings({
      theme: inst.theme, metric: inst.metric, agentUrl: inst.agentUrl,
      window: inst.window, refresh: inst.refresh,
    }, inst.context);
  } catch (e) { /* fail-open: the runtime change already took effect */ }
}

function cycleWindow(inst) {
  const i = WINDOW_CYCLE.indexOf(inst.window || DEFAULT_WINDOW);
  inst.window = WINDOW_CYCLE[(i + 1) % WINDOW_CYCLE.length];
  persistTile(inst);
  sampler.sample(windows()).finally(() => paintTile(inst));   // fetch new window, then repaint
}

function toggleMetric(inst) {
  inst.metric = inst.metric === 'total' ? 'rate' : 'total';
  persistTile(inst);
  paintTile(inst);
}

$UD.onKeyDown((jsn) => {
  if (!jsn || !jsn.context) return;
  sawKeyEvents = true;
  downAt[decode(jsn.context).id] = Date.now();
});

$UD.onKeyUp((jsn) => {
  if (!jsn || !jsn.context) return;
  sawKeyEvents = true;
  const { id } = decode(jsn.context);
  const inst = tiles[id];
  const held = Date.now() - (downAt[id] || Date.now());
  delete downAt[id];
  if (!inst) return;
  if (held >= HOLD_MS) toggleMetric(inst); else cycleWindow(inst);
});

$UD.onRun((jsn) => {
  if (sawKeyEvents) return;              // keydown/keyup model in use → handled there
  if (!jsn || !jsn.context) return;
  const inst = tiles[decode(jsn.context).id];
  if (inst) cycleWindow(inst);           // fallback: tap cycles the window
});

function recomputeRefresh() {
  const wanted = Object.values(tiles).map((i) => i.refresh || DEFAULT_MS);
  const next = Math.max(MIN_MS, Math.min(MAX_MS, wanted.length ? Math.min(...wanted) : DEFAULT_MS));
  if (next !== refreshMs) { refreshMs = next; startTimer(); }
}

function startTimer() {
  if (timer) clearInterval(timer);
  timer = setInterval(tick, refreshMs);
}

async function tick() {
  try { await sampler.sample(windows()); } catch (e) { /* never throws, but be safe */ }
  paint();
}

function paint() {
  for (const inst of Object.values(tiles)) paintTile(inst);
}

function paintTile(inst) {
  if (!inst || inst.active === false) return;
  const win = inst.window || DEFAULT_WINDOW;
  $UD.setBaseDataIcon(inst.context, tileDataUri({
    data: sampler.dataFor(win),
    theme: inst.theme,
    metric: inst.metric,
    window: win,
    offline: !sampler.ok,
  }), '');
}

function shutdown() { if (timer) clearInterval(timer); process.exit(0); }
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
