// End-to-end check: drive the real EdgeSampler + render modules against a live
// edge-hits-agent, assert the tile contents, and write a visual preview.html.
//
// Usage: EDGE_URL=http://100.x.y.z:9891 node test/preview.mjs
import { writeFileSync } from 'fs';
import EdgeSampler, { normalizeAgentUrl } from '../com.ulanzi.edgehits.ulanziPlugin/plugin/monitor/EdgeSampler.js';
import { tileDataUri, switchTileDataUri, windowLabel, compact } from '../com.ulanzi.edgehits.ulanziPlugin/plugin/monitor/render.js';
import { readSwitchSettings, buildHostCycle } from '../com.ulanzi.edgehits.ulanziPlugin/plugin/monitor/settings.js';
import { MDI_LITE } from '../com.ulanzi.edgehits.ulanziPlugin/plugin/monitor/mdi-lite.js';

const AGENT_URL = process.env.EDGE_URL || 'http://127.0.0.1:9891';
const decode = (uri) => Buffer.from(uri.split(',')[1], 'base64').toString('utf8');

let failures = 0;
function check(cond, msg) { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) failures++; }

// --- pure helpers ------------------------------------------------------------
check(windowLabel(60) === '1 MIN', 'windowLabel 60 -> 1 MIN');
check(windowLabel(300) === '5 MIN', 'windowLabel 300 -> 5 MIN');
check(windowLabel(3600) === '1 HR', 'windowLabel 3600 -> 1 HR');
check(windowLabel(7200) === '2 HRS', 'windowLabel 7200 -> 2 HRS');
check(windowLabel(90) === '90 SEC', 'windowLabel 90 -> 90 SEC');
check(compact(1500) === '1.5k', 'compact 1500 -> 1.5k');
check(compact(2000000) === '2M', 'compact 2e6 -> 2M');
check(normalizeAgentUrl('100.1.2.3') === 'http://100.1.2.3:9891/edge', 'normalize bare host -> :9891/edge');
check(normalizeAgentUrl('http://h:9891/') === 'http://h:9891/edge', 'normalize trailing slash -> /edge');

// --- persist.js round-trip ---------------------------------------------------
{
  const { loadAgentUrl, saveAgentUrl } = await import('../com.ulanzi.edgehits.ulanziPlugin/plugin/monitor/persist.js');
  const { tmpdir } = await import('os');
  const { join } = await import('path');
  const { writeFileSync: wf, rmSync } = await import('fs');
  const f = join(tmpdir(), `edge-persist-test-${process.pid}.json`);
  rmSync(f, { force: true });
  check(loadAgentUrl(f) === '', 'persist: missing file -> empty');
  check(saveAgentUrl(f, 'http://10.0.0.9:9891') === true, 'persist: save ok');
  check(loadAgentUrl(f) === 'http://10.0.0.9:9891', 'persist: round-trip');
  wf(f, 'not json{{{');
  check(loadAgentUrl(f) === '', 'persist: corrupt file -> empty (fail-open)');
  rmSync(f, { force: true });
}

// --- offline / no-data tiles render without throwing -------------------------
{
  const off = tileDataUri({ data: null, theme: 'dark', window: 300, offline: true });
  check(decode(off).includes('edge off'), 'offline tile shows "edge off"');
  const conn = tileDataUri({ data: null, theme: 'dark', window: 300, offline: false });
  check(conn.startsWith('data:image/svg+xml;base64,'), 'connecting tile is an SVG data-uri');
  // synthetic data tile — deterministic content assertions
  const synth = tileDataUri({
    data: { total: 42, rate_per_min: 8.4, classes: { '2xx': 30, '3xx': 2, '4xx': 8, '5xx': 2, other: 0 }, newest_age_s: 1, window_s: 300 },
    theme: 'dark', window: 300, offline: false,
  });
  const sd = decode(synth);
  check(sd.includes('5 MIN'), 'synthetic tile shows window label');
  check(sd.includes('8.4') && sd.includes('req/min'), 'rate metric shows rate/min (decimal under 10)');
  check(sd.includes('#3fb950') && sd.includes('#e2504a'), 'synthetic tile draws 2xx + 5xx segments');
  // metric toggle: total shows hit count + "hits", not the rate
  const totalTile = decode(tileDataUri({
    data: { total: 4820, rate_per_min: 964, classes: { '2xx': 4200, '3xx': 120, '4xx': 400, '5xx': 100 }, newest_age_s: 2, window_s: 300 },
    theme: 'dark', window: 300, metric: 'total', offline: false,
  }));
  check(totalTile.includes('4.8k') && totalTile.includes('hits'), 'total metric shows compact hit count + "hits"');
  check(!totalTile.includes('req/min'), 'total metric hides req/min caption');
}

// --- host switch (multi-source) ----------------------------------------------
{
  const s = readSwitchSettings({
    hosts: [
      { alias: 'edge', url: '100.1.2.3:9891', icon: 'server' },
      { alias: 'cdn', url: 'http://10.0.0.5:9891', icon: '' },   // icon defaults to 'server'
      { alias: '', url: '' },                                     // blank → dropped
    ],
    theme: 'dark', metric: 'total', window: 900,
  });
  check(s.hosts.length === 2, `switch keeps only valid hosts (${s.hosts.length})`);
  check(s.hosts[1].icon === 'server', 'switch host icon defaults to server');
  check(s.window === 900 && s.metric === 'total', 'switch carries window + metric');
  const cycle = buildHostCycle(s);
  check(cycle.length === 2 && cycle[0].url === 'http://100.1.2.3:9891/edge', 'buildHostCycle normalizes urls');
  const sw = decode(switchTileDataUri({ alias: 'edge', iconPath: MDI_LITE.server, headline: '278', theme: 'dark', index: 0, count: 2, offline: false }));
  check(sw.includes('edge') && sw.includes('1/2'), 'switch key shows alias + cycle index');
  const swOff = decode(switchTileDataUri({ alias: 'edge', iconPath: MDI_LITE.server, headline: '', theme: 'dark', index: 0, count: 2, offline: true }));
  check(swOff.includes('#e2504a'), 'switch key shows red dot when offline');
}

// --- live agent --------------------------------------------------------------
const s = new EdgeSampler(AGENT_URL);
const WINDOWS = [60, 300, 900, 3600];
await s.sample(WINDOWS);

check(s.ok, `sampler reachable (${AGENT_URL})`);
const d5 = s.dataFor(300);
check(!!d5 && !!d5.classes, 'snapshot has classes');
check(typeof d5.total === 'number', `total is a number (${d5 && d5.total})`);
check(d5 && d5.internet_only === true, 'agent is internet-only filtered');
// windows are monotonic: a longer window can only see >= hits than a shorter one
const t60 = (s.dataFor(60) || {}).total ?? 0, t3600 = (s.dataFor(3600) || {}).total ?? 0;
check(t3600 >= t60, `longer window >= shorter (3600:${t3600} >= 60:${t60})`);

// --- visual preview ----------------------------------------------------------
const cells = [];
for (const theme of ['dark', 'light']) {
  for (const w of WINDOWS) {
    const uri = tileDataUri({ data: s.dataFor(w), theme, window: w, offline: !s.ok });
    check(uri.startsWith('data:image/svg+xml;base64,'), `tile ${theme}/${w}s is an SVG data-uri`);
    cells.push(`<figure><img src="${uri}" width="100" height="100"><figcaption>${theme} · ${windowLabel(w)}</figcaption></figure>`);
  }
}
// plus offline + synthetic-busy examples
cells.push(`<figure><img src="${tileDataUri({ data: null, theme: 'dark', window: 300, offline: true })}" width="100" height="100"><figcaption>offline</figcaption></figure>`);
cells.push(`<figure><img src="${tileDataUri({ data: { total: 4820, rate_per_min: 964, classes: { '2xx': 4200, '3xx': 120, '4xx': 400, '5xx': 100 }, newest_age_s: 2, window_s: 300 }, theme: 'dark', window: 300, offline: false })}" width="100" height="100"><figcaption>busy (synthetic)</figcaption></figure>`);

writeFileSync(new URL('./preview.html', import.meta.url),
  `<!doctype html><meta charset=utf8><title>Edge Hits — preview</title>
<style>body{background:#0d0d0d;color:#ccc;font:13px system-ui;padding:20px}
.grid{display:flex;flex-wrap:wrap;gap:14px}figure{margin:0;text-align:center}
img{border-radius:8px;image-rendering:auto}figcaption{margin-top:6px;color:#9aa0a6;font-size:11px}</style>
<h1>Edge Hits Monitor — tile preview</h1><div class=grid>${cells.join('')}</div>`);

console.log(`\npreview.html written · ${failures ? failures + ' FAILURE(S)' : 'all checks passed'}`);
process.exit(failures ? 1 : 0);
