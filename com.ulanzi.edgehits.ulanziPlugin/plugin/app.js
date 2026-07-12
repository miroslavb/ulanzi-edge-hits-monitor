// Main service for the Edge Hits Monitor Ulanzi plugin.
//
// Two actions:
//   * "Edge Hits Tile"   — renders HTTP hits to your edge from the internet, by
//     status class (2xx/3xx/4xx/5xx), over a window. Tap the key to cycle the
//     window; hold to toggle the headline metric (req/min ⇄ hits-in-window).
//   * "Edge Host Switch" — one key holding a list of edge agents ({alias,url});
//     each press switches the DATA SOURCE that every tile reads from to the next
//     host (same model as the System Monitor's Host Switch).
//
// One EdgeSampler per host (lazy); only the ACTIVE source is polled. Keys render
// independently, keyed by the stable actionid (D200H-safe). The agent address /
// host list are persisted next to the code, because Ulanzi Studio does not
// reliably re-deliver stored key settings to the backend after a restart.

import path from 'path';
import { fileURLToPath } from 'url';
import { UlanziApi } from './common-node/index.js';
import EdgeSampler, { normalizeAgentUrl } from './monitor/EdgeSampler.js';
import { tileDataUri, switchTileDataUri, compact } from './monitor/render.js';
import { readTileSettings, readSwitchSettings, buildHostCycle, DEFAULT_MS, DEFAULT_WINDOW, DEFAULT_AGENT } from './monitor/settings.js';
import { loadAgentUrl, saveAgentUrl, loadState, saveState } from './monitor/persist.js';
import { MDI_LITE } from './monitor/mdi-lite.js';

const PLUGIN_UUID = 'com.ulanzi.ulanzistudio.edgehits';
const MIN_MS = 1000, MAX_MS = 60000;
const WINDOW_CYCLE = [60, 300, 900, 1800, 3600];
const HOLD_MS = 450;

const $UD = new UlanziApi();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PERSIST_FILE = path.join(HERE, 'monitor', '.agent-url.json');     // standalone tile url
const SWITCH_FILE = path.join(HERE, 'monitor', '.switch-state.json');   // host-switch state

// --- data sources (one sampler per host, lazy) -------------------------------
const sources = {};
function src(url) { return sources[url] || (sources[url] = new EdgeSampler(url)); }

const _st = loadState(SWITCH_FILE);
let currentHostUrl = normalizeAgentUrl((_st && _st.currentHostUrl) || loadAgentUrl(PERSIST_FILE) || DEFAULT_AGENT);
let switchConfigured = false;                 // a Host Switch with ≥1 host exists
function active() { return src(currentHostUrl); }

// --- instances ---------------------------------------------------------------
const tiles = {};       // actionid -> { id, context, active, theme, metric, window, refresh, agentUrl }
const switches = {};    // actionid -> { id, context, active, index, hosts, theme, metric, window, refresh }
let refreshMs = DEFAULT_MS;
let timer = null;

$UD.connect(PLUGIN_UUID);
$UD.onConnected(() => {
  $UD.logMessage('Edge Hits Monitor plugin connected', 'info');
  startTimer();
  active().sample(windows()).finally(paint);
});

function decode(ctx) {
  const dec = $UD.decodeContext(ctx);
  return { id: dec.actionid || ctx, key: dec.key, uuid: dec.uuid || '' };
}
function isSwitch(uuid) { return String(uuid).endsWith('.hostswitch'); }

function windows() {
  const ws = [
    ...Object.values(tiles).map((t) => t.window || DEFAULT_WINDOW),
    ...Object.values(switches).map((s) => s.window || DEFAULT_WINDOW),
  ];
  return ws.length ? ws : [DEFAULT_WINDOW];
}

// Standalone tile url only drives the source when no Host Switch is configured;
// with a switch present, the switch owns the active host.
function applyTileAgentUrl(url) {
  if (!url || switchConfigured) return;
  const n = normalizeAgentUrl(url);
  if (n && n !== currentHostUrl) { currentHostUrl = n; saveAgentUrl(PERSIST_FILE, n); }
}

// Studio may re-add keys after a restart WITHOUT their params → pull once.
const settingsRequested = new Set();
function pullSettingsIfMissing(jsn, hasParams) {
  if (hasParams) return;
  const { id } = decode(jsn.context);
  if (settingsRequested.has(id)) return;
  settingsRequested.add(id);
  try { $UD.getSettings(jsn.context); } catch (e) { /* fail-open */ }
}

function recomputeSwitchConfigured() {
  switchConfigured = Object.values(switches).some((s) => (s.hosts || []).length > 0);
}

function persistSwitch(s) {
  saveState(SWITCH_FILE, { hosts: s.hosts, index: s.index, currentHostUrl });
}

// --- add / update ------------------------------------------------------------
function upsert(jsn) {
  const { id, uuid } = decode(jsn.context);
  const hasParams = jsn.param && Object.keys(jsn.param).length > 0;
  if (isSwitch(uuid)) {
    if (!switches[id]) switches[id] = { id, context: jsn.context, active: true, index: 0 };
    switches[id].context = jsn.context;
    Object.assign(switches[id], readSwitchSettings(jsn.param));
    pullSettingsIfMissing(jsn, hasParams);
    recomputeSwitchConfigured();
    const cycle = buildHostCycle(switches[id]);
    if (cycle.length) {
      // keep selection valid; align to the currently-active url when possible
      const ci = cycle.findIndex((c) => c.url === currentHostUrl);
      if (ci >= 0) switches[id].index = ci;
      switches[id].index = ((switches[id].index % cycle.length) + cycle.length) % cycle.length;
      currentHostUrl = cycle[switches[id].index].url;
      persistSwitch(switches[id]);
    }
    recomputeRefresh();
    active().sample(windows()).finally(paint);
  } else {
    if (!tiles[id]) tiles[id] = { id, context: jsn.context, active: true };
    tiles[id].context = jsn.context;
    Object.assign(tiles[id], readTileSettings(jsn.param));
    applyTileAgentUrl(tiles[id].agentUrl);
    pullSettingsIfMissing(jsn, hasParams);
    recomputeRefresh();
    active().sample(windows()).finally(() => paintTile(tiles[id]));
  }
}

$UD.onAdd((jsn) => upsert(jsn));
$UD.onParamFromPlugin((jsn) => upsert(jsn));
$UD.onParamFromApp((jsn) => upsert(jsn));
$UD.onDidReceiveSettings((jsn) => {
  if (!jsn || !jsn.context) return;
  upsert({ context: jsn.context, param: jsn.param || jsn.settings || {} });
});

$UD.onSetActive((jsn) => {
  const { id, uuid } = decode(jsn.context);
  const inst = isSwitch(uuid) ? switches[id] : tiles[id];
  if (inst) inst.active = !!jsn.active;
});

$UD.onClear((jsn) => {
  if (!jsn.param) return;
  for (const item of jsn.param) {
    const { id, uuid } = decode(item.context);
    if (isSwitch(uuid)) delete switches[id]; else delete tiles[id];
  }
  recomputeSwitchConfigured();
});

// --- press interactions ------------------------------------------------------
// Tile:   tap → cycle window; hold (≥HOLD_MS) → toggle metric.
// Switch: press → cycle host.
// Built from keydown/keyup timing; decks that emit only `run` fall back to a tap.
let sawKeyEvents = false;
const downAt = {};

function persistTile(inst) {
  try {
    $UD.setSettings({
      theme: inst.theme, metric: inst.metric, agentUrl: inst.agentUrl,
      window: inst.window, refresh: inst.refresh,
    }, inst.context);
  } catch (e) { /* fail-open */ }
}
function cycleWindow(inst) {
  const i = WINDOW_CYCLE.indexOf(inst.window || DEFAULT_WINDOW);
  inst.window = WINDOW_CYCLE[(i + 1) % WINDOW_CYCLE.length];
  persistTile(inst);
  active().sample(windows()).finally(() => paintTile(inst));
}
function toggleMetric(inst) {
  inst.metric = inst.metric === 'total' ? 'rate' : 'total';
  persistTile(inst);
  paintTile(inst);
}
function cycleHost(s) {
  const cycle = buildHostCycle(s);
  if (!cycle.length) return;
  s.index = (s.index + 1) % cycle.length;
  currentHostUrl = cycle[s.index].url;
  persistSwitch(s);
  $UD.logMessage(`edge host -> ${cycle[s.index].alias}`, 'info');
  active().sample(windows()).finally(paint);
}

$UD.onKeyDown((jsn) => { if (jsn && jsn.context) { sawKeyEvents = true; downAt[decode(jsn.context).id] = Date.now(); } });

$UD.onKeyUp((jsn) => {
  if (!jsn || !jsn.context) return;
  sawKeyEvents = true;
  const { id, uuid } = decode(jsn.context);
  const held = Date.now() - (downAt[id] || Date.now());
  delete downAt[id];
  if (isSwitch(uuid)) { if (switches[id]) cycleHost(switches[id]); return; }
  const inst = tiles[id];
  if (!inst) return;
  if (held >= HOLD_MS) toggleMetric(inst); else cycleWindow(inst);
});

$UD.onRun((jsn) => {
  if (sawKeyEvents) return;                    // keydown/keyup model in use
  if (!jsn || !jsn.context) return;
  const { id, uuid } = decode(jsn.context);
  if (isSwitch(uuid)) { if (switches[id]) cycleHost(switches[id]); return; }
  if (tiles[id]) cycleWindow(tiles[id]);
});

// --- sampling + painting -----------------------------------------------------
function recomputeRefresh() {
  const wanted = [...Object.values(tiles), ...Object.values(switches)].map((i) => i.refresh || DEFAULT_MS);
  const next = Math.max(MIN_MS, Math.min(MAX_MS, wanted.length ? Math.min(...wanted) : DEFAULT_MS));
  if (next !== refreshMs) { refreshMs = next; startTimer(); }
}
function startTimer() {
  if (timer) clearInterval(timer);
  timer = setInterval(tick, refreshMs);
}
async function tick() {
  try { await active().sample(windows()); } catch (e) { /* never throws, but be safe */ }
  paint();
}
function paint() {
  for (const inst of Object.values(tiles)) paintTile(inst);
  for (const s of Object.values(switches)) paintSwitch(s);
}

function paintTile(inst) {
  if (!inst || inst.active === false) return;
  const win = inst.window || DEFAULT_WINDOW;
  $UD.setBaseDataIcon(inst.context, tileDataUri({
    data: active().dataFor(win),
    theme: inst.theme,
    metric: inst.metric,
    window: win,
    offline: !active().ok,
  }), '');
}

function paintSwitch(s) {
  if (!s || s.active === false) return;
  const cycle = buildHostCycle(s);
  const sel = cycle.length ? cycle[((s.index % cycle.length) + cycle.length) % cycle.length] : null;
  const d = sel ? active().dataFor(s.window || DEFAULT_WINDOW) : null;
  let headline = '';
  if (d) headline = s.metric === 'total' ? compact(d.total) : (Math.round(d.rate_per_min) + '/m');
  $UD.setBaseDataIcon(s.context, switchTileDataUri({
    alias: sel ? sel.alias : '',
    iconPath: sel ? (MDI_LITE[sel.icon] || MDI_LITE.server || '') : '',
    headline,
    theme: s.theme,
    index: s.index,
    count: cycle.length,
    offline: sel ? !active().ok : true,
  }), '');
}

function shutdown() { if (timer) clearInterval(timer); process.exit(0); }
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
