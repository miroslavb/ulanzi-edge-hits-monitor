// EdgeSampler.js — the data source: the edge-hits-agent over HTTP.
//
// The agent tails a JSON access log and serves GET /edge?window=SECONDS with a
// counts-by-status snapshot. One tile = one window; a user may place several
// tiles at different windows, so we cache the last good snapshot PER window and
// fetch each requested window on tick.
//
// The fetch is a guaranteed-to-settle pattern (absolute deadline + socket-error
// / mid-stream-abort / oversize all funnel through one idempotent finish(), and
// a wedged in-flight poll is force-reset after 4× the timeout) — a stalled agent
// can never permanently freeze the source; tiles freeze on the last value.

import http from 'http';
import https from 'https';

// Accept "100.x.y.z:9891", "host", "http://host:9891", "https://h/edge?token=..".
export function normalizeAgentUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  let u;
  try { u = new URL(s); } catch { return ''; }
  if (!u.port && u.protocol === 'http:') u.port = '9891';    // default agent port
  if (!u.pathname || u.pathname === '/') u.pathname = '/edge';
  return u.toString();
}

export default class EdgeSampler {
  constructor(url, timeoutMs = 4000) {
    this.base = normalizeAgentUrl(url);
    this.timeoutMs = timeoutMs;
    this.byWindow = {};      // window(seconds) -> last good snapshot
    this.ok = false;
    this.lastError = null;
    this._inflight = false;
    this._inflightSince = 0;
  }

  setUrl(url) {
    const n = normalizeAgentUrl(url);
    if (n && n !== this.base) { this.base = n; this.ok = false; }
  }

  _urlFor(windowSec) {
    const u = new URL(this.base);
    if (windowSec) u.searchParams.set('window', String(windowSec));
    return u;
  }

  _get(u) {
    const timeoutMs = this.timeoutMs;
    return new Promise((resolve, reject) => {
      let settled = false, req = null;
      const finish = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { if (req) req.destroy(); } catch (e) {}
        if (err) reject(err); else resolve(val);
      };
      const timer = setTimeout(() => finish(new Error('timeout')), timeoutMs);
      const lib = u.protocol === 'https:' ? https : http;
      req = lib.get(u, (res) => {
        if (res.statusCode !== 200) { res.resume(); return finish(new Error('HTTP ' + res.statusCode)); }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; if (body.length > 1e6) finish(new Error('too large')); });
        res.on('aborted', () => finish(new Error('response aborted')));
        res.on('error', (e) => finish(e));
        res.on('end', () => { try { finish(null, JSON.parse(body)); } catch (e) { finish(new Error('bad json')); } });
      });
      req.on('error', (e) => finish(e));
    });
  }

  // Never throws. Fetches every requested window; keeps the last good per window.
  async sample(windows) {
    const list = Array.from(new Set((windows && windows.length ? windows : [300]).map((w) => Math.max(5, w | 0))));
    if (!this.base) { this.ok = false; this.lastError = 'no agent url'; return; }
    if (this._inflight) {
      if (this._inflightSince && Date.now() - this._inflightSince > this.timeoutMs * 4) this._inflight = false;
      else return;
    }
    this._inflight = true;
    this._inflightSince = Date.now();
    let anyOk = false, lastErr = null;
    try {
      for (const w of list) {
        try {
          const d = await this._get(this._urlFor(w));
          if (d && d.classes) { this.byWindow[w] = d; anyOk = true; }
        } catch (e) { lastErr = e.message || String(e); }
      }
      this.ok = anyOk;
      this.lastError = anyOk ? null : (lastErr || 'unreachable');
    } finally {
      this._inflight = false;
    }
  }

  dataFor(windowSec) { return this.byWindow[Math.max(5, windowSec | 0)] || null; }
}
