// render.js — one Edge Hits tile as SVG (pure string templating, no deps).
//
// A single 100×100 key showing HTTP hits to your edge from the internet, over a
// caller-chosen window:
//   * header    — the window label (e.g. "5 MIN")
//   * headline  — request rate (req/min) in the middle
//   * stacked bar — 2xx/3xx/4xx/5xx proportions, coloured green/blue/amber/red
//   * legend    — per-class counts beneath the bar
//   * status dot — red = agent unreachable, amber = data stale
//
// D200H-safe: geometry is explicit rects/paths (no stroke-dasharray, no viewBox
// offset), the two things the deck's SVG renderer mis-handles.

export const CELL = 100;

export const THEMES = {
  dark:  { bg: '#1b1b1b', grid: '#333333', text: '#e8e8e8', sub: '#9aa0a6', track: '#3a3a3a' },
  light: { bg: '#f6f6f6', grid: '#d6d6d6', text: '#1b1b1b', sub: '#5f6368', track: '#d6d6d6' },
};

const ACCENT = '#17a2d6';
const BAD = '#e2504a', WARN = '#e0a23a';
// Class palette: 2xx green, 3xx blue, 4xx amber, 5xx red, other grey.
const CLASS_COLOR = { '2xx': '#3fb950', '3xx': '#17a2d6', '4xx': '#e0a23a', '5xx': '#e2504a', other: '#8a8f98' };
const CLASS_ORDER = ['2xx', '3xx', '4xx', '5xx'];
const FAM = "font-family=\"'Segoe UI','Source Han Sans SC',sans-serif\"";

function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

// Compact integer: 1500 -> "1.5k", 2_000_000 -> "2M".
export function compact(n) {
  n = Number(n);
  if (!isFinite(n)) return '–';
  const a = Math.abs(n);
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(a >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return String(Math.round(n));
}

// Human rate: keep one decimal under 10/min, else round.
function fmtRate(r) {
  r = Number(r) || 0;
  if (r > 0 && r < 10) return r.toFixed(1);
  return compact(Math.round(r));
}

// Turn a window in seconds into a short label: 90 -> "90 SEC", 300 -> "5 MIN", 3600 -> "1 HR".
export function windowLabel(sec) {
  sec = Number(sec) || 0;
  if (sec >= 3600 && sec % 3600 === 0) return (sec / 3600) + (sec === 3600 ? ' HR' : ' HRS');
  if (sec >= 60 && sec % 60 === 0) return (sec / 60) + ' MIN';
  return sec + ' SEC';
}

function svg(inner, C) {
  C = C || CELL;
  return 'data:image/svg+xml;base64,' + Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${C}" height="${C}" viewBox="0 0 ${C} ${C}">${inner}</svg>`
  ).toString('base64');
}

function header(label) {
  return `<text x="50" y="15" text-anchor="middle" ${FAM} font-size="11" font-weight="700" letter-spacing="1" fill="${ACCENT}">${esc(label)}</text>`;
}

// Horizontal stacked bar of the class counts. x0..x0+W at vertical y, height h.
// D200H-safe: no clip-path (the deck's renderer drops it). We draw a rounded
// empty track, then square-cornered coloured segments that fill it exactly when
// there's traffic — the square ends simply cover the rounded corners, so the
// filled bar reads as one solid block and the rounding only shows when idle.
function stackedBar(t, classes, total, x0, y, W, h) {
  const track = `<rect x="${x0}" y="${y}" width="${W}" height="${h}" rx="3" fill="${t.track}"/>`;
  if (!total) return track;
  const parts = [];
  let acc = 0;
  CLASS_ORDER.forEach((k) => {
    const c = classes[k] || 0;
    if (!c) { parts.push(0); return; }
    const w = Math.max(2, (c / total) * W);   // keep any non-zero class visible
    parts.push(w); acc += w;
  });
  const scale = acc > 0 ? W / acc : 1;         // normalise so segments sum to exactly W
  let segs = '', x = x0;
  CLASS_ORDER.forEach((k, i) => {
    const w = parts[i] * scale;
    if (w <= 0) return;
    segs += `<rect x="${x.toFixed(2)}" y="${y}" width="${w.toFixed(2)}" height="${h}" fill="${CLASS_COLOR[k]}"/>`;
    x += w;
  });
  return track + segs;
}

// Legend row: one count per class, the NUMBER itself coloured by class (no dots
// — they cost ~10px per cell and collide with 4-digit counts at 100px). A zero
// class is dimmed. Evenly spread across the width.
function legend(t, classes) {
  const cells = CLASS_ORDER.length;
  const pad = 4, cw = (CELL - pad * 2) / cells;
  let s = '';
  CLASS_ORDER.forEach((k, i) => {
    const c = classes[k] || 0;
    const cx = pad + cw * i + cw / 2;
    const dim = c === 0;
    s += `<text x="${cx.toFixed(1)}" y="90" text-anchor="middle" ${FAM} font-size="12" font-weight="700" ` +
         `fill="${dim ? t.sub : CLASS_COLOR[k]}" ${dim ? 'opacity="0.45"' : ''}>${esc(compact(c))}</text>`;
  });
  return s;
}

/**
 * Render the Edge Hits tile.
 * @param {object} o
 *   data     agent snapshot { total, rate_per_min, classes:{2xx..}, newest_age_s, window_s } | null
 *   theme    'dark' | 'light'
 *   offline  agent unreachable (red dot + "edge off")
 *   window   window seconds (for the header label)
 *   metric   'rate' (req/min, default) | 'total' (hits in window)
 */
export function tileDataUri(o) {
  const t = THEMES[o.theme] || THEMES.dark;
  const bg = `<rect x="0" y="0" width="${CELL}" height="${CELL}" fill="${t.bg}"/>`;
  const frame = `<rect x="0.5" y="0.5" width="${CELL - 1}" height="${CELL - 1}" rx="6" fill="none" stroke="${t.grid}" stroke-width="1"/>`;
  const d = o.data;
  const winLbl = windowLabel(o.window || (d && d.window_s) || 300);

  // Offline / connecting.
  if (o.offline || !d) {
    const msg = o.offline ? 'edge off' : '…';
    const dot = o.offline ? `<circle cx="${CELL - 12}" cy="12" r="5" fill="${BAD}"/>` : '';
    return svg(bg + header(winLbl) +
      `<text x="50" y="58" text-anchor="middle" ${FAM} font-size="15" fill="${t.sub}">${esc(msg)}</text>` +
      dot + frame);
  }

  const classes = d.classes || {};
  const total = Number(d.total) || 0;

  // Headline: request rate per minute, OR total hits in the window (metric toggle).
  const showTotal = o.metric === 'total';
  const big = showTotal ? compact(total) : fmtRate(d.rate_per_min);
  const caption = showTotal ? 'hits' : 'req/min';
  const bigFs = String(big).length > 5 ? 24 : 30;
  const head =
    `<text x="50" y="43" text-anchor="middle" ${FAM} font-size="${bigFs}" font-weight="800" fill="${t.text}">${esc(big)}</text>` +
    `<text x="50" y="56" text-anchor="middle" ${FAM} font-size="10" fill="${t.sub}">${caption}</text>`;

  const bar = stackedBar(t, classes, total, 10, 64, 80, 12);
  const leg = legend(t, classes);

  // Status dot: amber when the newest sample is stale (>90s old).
  let corner = '';
  if (typeof d.newest_age_s === 'number' && d.newest_age_s > 90) {
    corner = `<circle cx="${CELL - 12}" cy="12" r="5" fill="${WARN}"/>`;
  }

  return svg(bg + header(winLbl) + head + bar + leg + corner + frame);
}
