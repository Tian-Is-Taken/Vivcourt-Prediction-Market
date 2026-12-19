'use strict';
// TVP (Tian's Vivcourt Prediction market): one-page app. State arrives over /api/stream (SSE); actions go to /api/cmd.

const S = {
  me: null, series: [], markets: [], byId: {}, details: {}, lb: [], tr: {}, offset: 0, adminLogin: false,
  settings: {}, // the host's switches: { botsOn, paused }
  hostEdit: localStorage.qt_host !== 'off', // the admin's controls on the Markets page
  cat: 'all', q: '', ticket: { mid: 0, side: 'BUY', type: 'limit', price: '', qty: '10', exp: 'gtc', custom: '', ao: false },
};
// API: '' when this server serves the page; the server's URL when the page is on GitHub Pages (config.js).
const API = String(window.QT_API || '').replace(/\/$/, '');
let tok = localStorage.getItem('qt_tok') || '';
const setTok = t => { tok = t || ''; if (tok) localStorage.setItem('qt_tok', tok); else localStorage.removeItem('qt_tok'); };
const withTok = u => API + u + (tok ? (u.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(tok) : '');
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const now = () => Date.now() + S.offset;
const STATUS = { PROPOSED: 'Proposed', PENDING: 'Upcoming', AUCTION: 'Auction', OPEN: 'Live', CLOSED: 'Closed', SETTLED: 'Settled', REJECTED: 'Rejected' };
const ORDER = { OPEN: 0, AUCTION: 1, PENDING: 2, CLOSED: 3, SETTLED: 4, PROPOSED: 5, REJECTED: 6 };

// ---------------------------------------------------------------- formatting
const num = v => String(Number(v.toFixed(2)));
const fp = (m, c) => c == null ? '—' : m.kind === 'BINARY' ? `${c}¢` : num(c / 100);
const money = c => (c < 0 ? '-' : '') + '$' + Math.abs(c / 100).toFixed(2);
const signed = c => `<span class="${c > 0.5 ? 'pos' : c < -0.5 ? 'neg' : ''}">${c > 0.5 ? '+' : ''}${money(c)}</span>`;
const kfmt = n => n >= 1000 ? num(n / 1000) + 'k' : String(n);
const seriesName = id => (S.series.find(s => s.id === id) || {}).name || '';
const sydney = (t, o) => new Date(t).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', ...o });
const startsOf = m => (S.series.find(s => s.id === m.seriesId) || {}).starts;
const RESOLVE_AFTER = 90 * 60e3; // markets resolve 1h30 after the session goes live
const startLabel = (m, long) => {
  const t = startsOf(m); if (!t) return '';
  const hm = { hour: 'numeric', minute: '2-digit' };
  return ' · Live ' + sydney(t, long ? { weekday: 'short', day: 'numeric', month: 'short', ...hm } : { weekday: 'short', ...hm })
    + ' · Resolves at the end (expected ' + sydney(new Date(new Date(t).getTime() + RESOLVE_AFTER), hm) + ')';
};
const gtoOK = m => { const t = startsOf(m); return !!t && new Date(t).getTime() > now(); };
const clock = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function left(ends) {
  const s = Math.max(0, Math.round((new Date(ends).getTime() - now()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
const tickTxt = m => `tick $${fp(m, m.tick)}`;
const kindDesc = m => m.kind === 'BINARY' ? 'Pays $1 if YES'
  : m.kind === 'CALL' ? `Call, strike ${fp(m, m.strike)} · pays max(result − ${fp(m, m.strike)}, 0) · ${tickTxt(m)}`
  : m.kind === 'PUT' ? `Put, strike ${fp(m, m.strike)} · pays max(${fp(m, m.strike)} − result, 0) · ${tickTxt(m)}`
  : m.kind === 'STRADDLE' ? `Straddle, strike ${fp(m, m.strike)} · pays |result − ${fp(m, m.strike)}| · ${tickTxt(m)}`
  : `Pays the result · ${tickTxt(m)}`;
const kindShort = m => m.word ? 'Word' : m.kind === 'BINARY' ? 'Yes/No' : m.kind === 'CALL' ? `Call ${fp(m, m.strike)}` : m.kind === 'PUT' ? `Put ${fp(m, m.strike)}` : m.kind === 'STRADDLE' ? `Straddle ${fp(m, m.strike)}` : 'Number';
const isOpt = m => m.kind === 'CALL' || m.kind === 'PUT' || m.kind === 'STRADDLE';
const isBin = m => m.kind === 'BINARY';
// A settled market's result in words.
const settledText = m => isBin(m) ? (m.settle ? 'YES' : 'NO') : fp(m, m.settle);
// Position plus open orders on a side stay within this, per market (the server's rule).
const POS_LIMIT = 15; // the default; a market's own limit is m.maxPos
// A close time from a datetime-local box (the device's time zone) to an ISO
// time, and back. Empty: none.
const closeFromInput = v => { if (!v) return null; const d = new Date(v); return isNaN(d) ? undefined : d.toISOString(); };
const closeToInput = t => { if (!t) return ''; const d = new Date(t), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const closesText = m => m.closeAt && ['OPEN', 'AUCTION', 'PENDING'].includes(m.status) ? `Closes ${sydney(new Date(m.closeAt), { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : '';
const pill = m => `<span class="pill ${m.status}">${STATUS[m.status]}${m.status === 'AUCTION' && m.auctionEnds ? ` · <span data-ends="${m.auctionEnds}">${left(m.auctionEnds)}</span>` : ''}</span>`;

// The value a market "shows": settlement, auction indicative, mid, last.
function headline(m) {
  if (m.settle != null) return m.settle;
  if (m.status === 'AUCTION') return m.indPrice ?? m.last ?? null;
  if (m.bid != null && m.ask != null) return Math.round((m.bid + m.ask) / 2 / m.tick) * m.tick;
  return m.last ?? m.bid ?? m.ask ?? null;
}
function mark(m) {
  if (m.settle != null) return m.settle;
  if (m.status !== 'AUCTION' && m.bid != null && m.ask != null) return (m.bid + m.ask) / 2;
  if (m.last != null) return m.last;
  return m.kind === 'BINARY' ? 50 : 0;
}
function bigValue(m) {
  const h = headline(m);
  if (m.status === 'SETTLED') return m.kind === 'BINARY' ? (m.settle ? 'YES' : 'NO') + '<small>resolved</small>' : `${fp(m, m.settle)}<small>settled</small>`;
  if (h == null) return `—<small>no trades</small>`;
  if (m.kind === 'BINARY') return `${h}%<small>${m.status === 'AUCTION' ? 'indicative' : 'chance'}</small>`;
  return `${fp(m, h)}<small>${m.status === 'AUCTION' ? 'indicative' : m.bid != null && m.ask != null ? 'mid' : 'last'}</small>`;
}
function pnlOf(p) { const m = S.byId[p.marketId]; return m?.status === 'REJECTED' ? 0 : m ? p.cash + p.qty * mark(m) : p.pnl; }

// ---------------------------------------------------------------- network
async function post(url, body) {
  const headers = { 'Content-Type': 'application/json', 'X-TVP-Client': 'web' };
  if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(API + url, { method: 'POST', headers, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({ ok: false, error: 'Server error.' }));
  if (!j.ok) throw new Error(j.error || 'Something went wrong.');
  return j.data;
}
async function cmd(op, body) {
  if (!S.me) { openLogin(); throw new Error('Log in first.'); }
  return post('/api/cmd', { op, ...body });
}
async function act(op, body, okMsg) {
  try { const d = await cmd(op, body); if (okMsg) toast(typeof okMsg === 'function' ? okMsg(d) : okMsg); return d; }
  catch (e) { if (S.me) toast(e.message, true); return undefined; }
}

let es;
function connect() {
  if (es) es.close();
  es = new EventSource(withTok('/api/stream'));
  // A down server (e.g. 502 from the proxy) closes the stream for good; retry.
  es.onerror = () => { downSoon(); if (es.readyState === EventSource.CLOSED) { clearTimeout(connect.t); connect.t = setTimeout(connect, 700); } };
  es.onopen = () => setDown(false);
  if (!S.build) downSoon(5000);
  const on = (ev, fn) => es.addEventListener(ev, e => { fn(JSON.parse(e.data)); render(); });
  on('snapshot', d => {
    setDown(false);
    // A restart that shipped new web files: reload to pick them up.
    if (S.build && d.build && d.build !== S.build) { location.reload(); return; }
    S.build = d.build;
    S.offset = d.serverTime - Date.now();
    S.me = d.me; S.series = d.series; S.lb = d.leaderboard; S.adminLogin = d.adminLogin; S.settings = d.settings || {};
    S.removed = d.removed || []; S.log = d.log || []; // host only
    // A server started with HALTED=1: show the banner and grey the site out.
    $('#halted').hidden = !d.halted; document.documentElement.classList.toggle('halted', !!d.halted);
    setMarkets(d.markets);
    S.details = {}; for (const x of d.details) S.details[x.id] = x;
    S.chat = d.chat || [];
    checkPings(); checkRFQs(); if (S.me && !S.pushOn) enablePush(false);
  });
  on('markets', d => {
    S.series = d.series; S.settings = d.settings || S.settings; setMarkets(d.markets);
    if (S.me?.admin) { S.removed = d.removed || []; S.log = d.log || S.log || []; } // host only
    for (const id in S.details) if (!S.byId[id]) delete S.details[id]; // removed by the host
  });
  on('detail', d => { S.details[d.id] = d; });
  on('chat', d => { S.chat = d; checkPings(); });
  on('me', d => { S.me = d; checkRFQs(); });
  on('leaderboard', d => {
    // Someone went anonymous (or back): cached trader pages may show old names.
    if (d.map(r => r.id).join() !== S.lb.map(r => r.id).join()) S.tr = {};
    S.lb = d;
  });
}
// Server unreachable: show a banner, after a grace period so a quick restart doesn't flash it.
let downT = 0;
function setDown(v) { clearTimeout(downT); downT = 0; $('#offline').hidden = !v; }
function downSoon(ms = 3000) {
  if (downT || !$('#offline').hidden) return;
  downT = setTimeout(() => { downT = 0; if (es?.readyState !== EventSource.OPEN) setDown(true); }, ms);
}
function setMarkets(ms) { S.markets = ms; S.byId = {}; for (const m of ms) S.byId[m.id] = m; }

// ---------------------------------------------------------------- render helpers
// Live updates must not replace a button between mousedown and mouseup, or the
// click is lost; hold DOM writes while pressed and re-render after the click.
let pressing = false, held = false;
function setHTML(el, html) { if (!el || el._h === html) return; if (pressing) { held = true; return; } el.innerHTML = html; el._h = html; }
document.addEventListener('pointerdown', () => { pressing = true; }, true);
const release = () => { pressing = false; if (held) { held = false; setTimeout(render, 0); } };
document.addEventListener('pointerup', release, true);
document.addEventListener('pointercancel', release, true);
function toast(msg, bad) {
  const t = document.createElement('div');
  t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = msg;
  $('#toasts').append(t); setTimeout(() => t.remove(), 3200);
}
// Charts leave out outliers (a stray 0.01 bid, a fat-finger trade): prices far
// outside the bulk, by 3× the interquartile range (at least a few ticks).
function inliers(vals, m) {
  if (vals.length < 4) return () => true;
  const s = [...vals].sort((a, b) => a - b), q = f => s[Math.round(f * (s.length - 1))];
  const q1 = q(.25), q3 = q(.75), iqr = Math.max(q3 - q1, m.kind === 'BINARY' ? 5 : m.tick * 3);
  return v => v >= q1 - 3 * iqr && v <= q3 + 3 * iqr;
}
// Home card chart: best bid/ask (green/red step lines, band filled) and
// trades (blue step line) so far. The SVG stretches to its box, so the axis
// labels (price on the right, time below) are HTML around it.
function mini(m, w = 280, h = 56) {
  const d = S.details[m.id] || {}, qs = d.quotes || [];
  let tr = d.chart || [], ax = '';
  const R = b => `<div class="mini"><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${b}</svg>${ax}</div>`;
  const all = [...tr.map(p => p[1]), ...qs.flatMap(q => [q.b, q.a]).filter(v => v != null)], ok = inliers(all, m);
  const vals = all.filter(ok);
  if (!vals.length) return R(`<line x1="0" x2="${w}" y1="${h / 2}" y2="${h / 2}" stroke="var(--grid)" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>`);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (m.kind === 'BINARY') { lo = Math.max(0, lo - 5); hi = Math.min(100, hi + 5); }
  else { const pad = hi === lo ? m.tick * 3 : (hi - lo) * 0.1; lo -= pad; hi += pad; }
  if (hi === lo) hi = lo + m.tick;
  const live = m.status === 'OPEN';
  const t0 = Math.min(tr[0]?.[0] ?? Infinity, qs[0]?.t ?? Infinity), t1 = Math.max(now(), t0 + 1000);
  const x = t => ((t - t0) / (t1 - t0) * w).toFixed(1), y = v => (3 + (1 - (v - lo) / (hi - lo)) * (h - 6)).toFixed(1);
  const steps = k => {
    let path = '', prev = null;
    qs.forEach((q, i) => {
      const v = q[k] != null && ok(q[k]) ? q[k] : null, tNext = i + 1 < qs.length ? qs[i + 1].t : (live ? t1 : q.t);
      if (v == null) { prev = null; return; }
      path += prev == null ? `M${x(q.t)},${y(v)}` : `V${y(v)}`;
      path += `H${x(tNext)}`; prev = v;
    });
    return path;
  };
  // Band between bid and ask wherever both sides were quoted.
  const band = qs.map((q, i) => { if (q.b == null || q.a == null || !ok(q.b) || !ok(q.a)) return '';
    const tNext = i + 1 < qs.length ? qs[i + 1].t : (live ? t1 : q.t), x0 = +x(q.t), x1 = +x(tNext);
    return x1 > x0 ? `<rect x="${x0}" y="${y(q.a)}" width="${(x1 - x0).toFixed(1)}" height="${(y(q.b) - y(q.a)).toFixed(1)}"/>` : ''; }).join('');
  let tp = '';
  tr = tr.filter(p => ok(p[1]));
  if (tr.length) { tp = `M${x(tr[0][0])},${y(tr[0][1])}`; for (let i = 1; i < tr.length; i++) tp += `H${x(tr[i][0])}V${y(tr[i][1])}`; tp += `H${x(live ? t1 : tr[tr.length - 1][0])}`; }
  const ln = (dd, c, sw) => dd ? `<path d="${dd}" fill="none" stroke="${c}" stroke-width="${sw}" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>` : '';
  const lab = v => m.kind === 'BINARY' ? Math.round(v) + '¢' : num(v / 100), hm = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  ax = `<div class="ax-y"><span>${lab(hi)}</span><span>${lab((lo + hi) / 2)}</span><span>${lab(lo)}</span></div><div class="ax-x"><span>${hm(t0)}</span><span>${live ? 'now' : hm(t1)}</span></div>`;
  const gl = [0, .5, 1].map(f => `<line x1="0" x2="${w}" y1="${y(lo + f * (hi - lo))}" y2="${y(lo + f * (hi - lo))}" stroke="var(--grid)" vector-effect="non-scaling-stroke"/>`).join('');
  return R(`${gl}<g fill="var(--blue)" fill-opacity=".06">${band}</g>${ln(steps('b'), 'var(--green)', 1.5)}${ln(steps('a'), 'var(--red)', 1.5)}${ln(tp, 'var(--blue)', 2)}`);
}
// Market chart: best bid and best ask as step lines over time, trades as dots
// sized by quantity.
function chart(m) {
  const d = S.details[m.id] || {}, tr = d.chart || [], qs = d.quotes || [];
  const W = phone() ? 400 : 760, H = phone() ? 230 : 240, P = { l: 8, r: 46, t: 10, b: 22 };
  if (!tr.length && !qs.length) return `<svg class="chart" viewBox="0 0 ${W} ${H}"><text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="#9aa3af" font-size="13">No orders or trades yet</text></svg>`;
  const live = m.status === 'OPEN';
  const all = [...tr.map(p => p[1]), ...qs.flatMap(q => [q.b, q.a]).filter(v => v != null)], ok = inliers(all, m);
  const vals = all.filter(ok);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (m.kind === 'BINARY') { lo = Math.max(0, lo - 10); hi = Math.min(100, hi + 10); }
  else { const pad = hi === lo ? m.tick * 5 : (hi - lo) * 0.12; lo -= pad; hi += pad; }
  if (hi === lo) hi = lo + m.tick;
  const t0 = Math.min(tr[0]?.[0] ?? Infinity, qs[0]?.t ?? Infinity), t1 = Math.max(now(), t0 + 1000);
  const x = t => (P.l + (t - t0) / (t1 - t0) * (W - P.l - P.r)).toFixed(1), y = v => (P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b)).toFixed(1);
  // One step path per side, with a gap wherever that side of the book was empty.
  const steps = k => {
    let path = '', prev = null;
    qs.forEach((q, i) => {
      const v = q[k] != null && ok(q[k]) ? q[k] : null, tNext = i + 1 < qs.length ? qs[i + 1].t : (live ? t1 : q.t);
      if (v == null) { prev = null; return; }
      path += prev == null ? `M${x(q.t)},${y(v)}` : `V${y(v)}`;
      path += `H${x(tNext)}`; prev = v;
    });
    return path;
  };
  const grid = [0, .25, .5, .75, 1].map(f => { const v = lo + f * (hi - lo), yy = y(v);
    return `<line x1="${P.l}" x2="${W - P.r}" y1="${yy}" y2="${yy}" stroke="var(--grid)"/><text x="${W - P.r + 6}" y="${+yy + 4}" font-size="11" fill="#9aa3af">${m.kind === 'BINARY' ? Math.round(v) + '¢' : num(v / 100)}</text>`; }).join('');
  const maxQ = Math.max(1, ...tr.filter(p => ok(p[1])).map(p => p[2] || 1));
  const dots = tr.filter(p => ok(p[1])).map(p => `<circle cx="${x(p[0])}" cy="${y(p[1])}" r="${(3 + 3 * Math.sqrt((p[2] || 1) / maxQ)).toFixed(1)}" fill="var(--blue)" fill-opacity=".8" stroke="var(--card)" stroke-width="1"><title>${p[2] || 1} @ ${fp(m, p[1])} · ${clock(p[0])}</title></circle>`).join('');
  const key = (c, t, dot) => `<span><i style="background:${c}${dot ? ';border-radius:50%;height:8px' : ''}"></i>${t}</span>`;
  return `<div class="chart-key">${key('var(--green)', 'Best bid')}${key('var(--red)', 'Best ask')}${key('var(--blue)', 'Trades', 1)}</div>
    <svg class="chart" viewBox="0 0 ${W} ${H}">${grid}
    <path d="${steps('b')}" fill="none" stroke="var(--green)" stroke-width="2" stroke-linejoin="round"/>
    <path d="${steps('a')}" fill="none" stroke="var(--red)" stroke-width="2" stroke-linejoin="round"/>
    ${dots}
    <text x="${P.l}" y="${H - 5}" font-size="11" fill="#9aa3af">${clock(t0)}</text><text x="${W - P.r}" y="${H - 5}" font-size="11" fill="#9aa3af" text-anchor="end">now</text></svg>`;
}

const phone = () => matchMedia('(max-width: 700px)').matches;

// The market page's chart, Polymarket style: the price over time as one line
// (trades; the mid-quote before any trade), shaded below, for a chosen range.
const RANGES = [['1h', 'Hour', 3600e3], ['6h', '6H', 6 * 3600e3], ['1d', 'Day', 864e5], ['1w', 'Week', 7 * 864e5], ['all', 'All', 0]];
function series(m) {
  const d = S.details[m.id] || {}, tr = d.chart || [], qs = d.quotes || [];
  if (tr.length) return tr.map(p => [p[0], p[1]]);
  return qs.filter(q => q.b != null && q.a != null).map(q => [q.t, (q.b + q.a) / 2]);
}
function lineChart(m) {
  const W = phone() ? 400 : 760, H = phone() ? 220 : 260, P = { l: 4, r: 44, t: 12, b: 24 };
  const span = (RANGES.find(r => r[0] === S.range) || RANGES[4])[2], live = m.status === 'OPEN' || m.status === 'AUCTION';
  let pts = series(m);
  const tEnd = live || !pts.length ? now() : Math.max(pts[pts.length - 1][0], now() - 1);
  if (span && pts.length) { // keep the range, starting from the value it had when the range begins
    const t0 = tEnd - span, before = pts.filter(p => p[0] < t0).pop();
    pts = pts.filter(p => p[0] >= t0);
    if (before) pts.unshift([t0, before[1]]);
  }
  if (!pts.length) return { svg: `<svg class="chart" viewBox="0 0 ${W} ${H}"><text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="var(--c3)" font-size="13">No trades ${span ? 'in this range' : 'yet'}</text></svg>`, change: null };
  const ok = inliers(pts.map(p => p[1]), m), vals = pts.map(p => p[1]).filter(ok);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (isBin(m)) { lo = Math.max(0, lo - 8); hi = Math.min(100, hi + 8); }
  else { const pad = hi === lo ? m.tick * 4 : (hi - lo) * 0.15; lo -= pad; hi += pad; }
  if (hi === lo) hi = lo + m.tick;
  const t0 = Math.min(pts[0][0], tEnd - 1000), t1 = tEnd;
  const x = t => (P.l + (t - t0) / (t1 - t0) * (W - P.l - P.r)), y = v => (P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b));
  let path = '';
  pts.filter(p => ok(p[1])).forEach((p, i) => { path += i ? `H${x(p[0]).toFixed(1)}V${y(p[1]).toFixed(1)}` : `M${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`; });
  path += `H${x(t1).toFixed(1)}`;
  const area = `${path}V${H - P.b}H${x(pts[0][0]).toFixed(1)}Z`;
  const lab = v => isBin(m) ? Math.round(v) + '%' : num(v / 100);
  const grid = [0, .25, .5, .75, 1].map(f => { const v = lo + f * (hi - lo), yy = y(v).toFixed(1);
    return `<line x1="${P.l}" x2="${W - P.r}" y1="${yy}" y2="${yy}" stroke="var(--grid)" stroke-dasharray="2 4"/><text x="${W - P.r + 8}" y="${+yy + 4}" font-size="11" fill="var(--c3)">${lab(v)}</text>`; }).join('');
  const day = t1 - t0 > 864e5, tl = t => new Date(t).toLocaleString([], day ? { day: 'numeric', month: 'short' } : { hour: 'numeric', minute: '2-digit' });
  const xs = [0, .5, 1].map((f, i) => `<text x="${(P.l + f * (W - P.l - P.r)).toFixed(1)}" y="${H - 6}" font-size="11" fill="var(--c3)" text-anchor="${['start', 'middle', 'end'][i]}">${f === 1 && live ? 'now' : tl(t0 + f * (t1 - t0))}</text>`).join('');
  const lastPt = pts[pts.length - 1], first = pts[0][1];
  return { change: lastPt[1] - first, svg: `<svg class="chart" viewBox="0 0 ${W} ${H}"><defs><linearGradient id="lc-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--blue)" stop-opacity=".18"/><stop offset="1" stop-color="var(--blue)" stop-opacity="0"/></linearGradient></defs>
    ${grid}<path d="${area}" fill="url(#lc-fill)"/><path d="${path}" fill="none" stroke="var(--blue)" stroke-width="2.2" stroke-linejoin="round"/>
    <circle cx="${x(t1).toFixed(1)}" cy="${y(lastPt[1]).toFixed(1)}" r="4" fill="var(--blue)"/>${xs}</svg>` };
}

// ---------------------------------------------------------------- routing
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const [page, id] = h.split('/');
  return { page: page || 'home', id: +id || 0 };
}
let lastRoute = '';
function render() {
  const r = route(), key = r.page + r.id;
  if (key !== lastRoute) { lastRoute = key; $('#view').innerHTML = ''; $('#view')._h = null; window.scrollTo(0, 0); }
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === r.page));
  $('#nav-admin').hidden = !S.me?.admin; $('#btn-propose').hidden = !S.me?.admin;
  $('#nav-bots').hidden = !botsVisible();
  renderUser();
  const acked = S.acked || (S.acked = {}), nt = S.me?.notices?.find(n => !acked[n.id]), dn = $('#dlg-notice');
  if (nt && !dn.open) {
    dn.dataset.id = nt.id; dn.dataset.mid = nt.marketId || '';
    $('#notice-title').textContent = nt.marketId ? 'New market launched' : 'Message from the admin';
    $('#notice-view').hidden = !nt.marketId; $('#notice-ok').textContent = nt.marketId ? 'Dismiss' : 'Understood';
    $('#notice-text').textContent = nt.text; $('#notice-time').textContent = sydney(nt.time, { weekday: 'short', hour: 'numeric', minute: '2-digit' }); dn.showModal(); }
  maybeAskPush();
  const nIn = (S.me?.rfqs || []).filter(q => q.to === S.me.id && q.status === 'OPEN').length;
  setHTML($('#rfq-badge'), nIn ? `<span class="badge">${nIn}</span>` : '');
  if (r.page === 'm') renderMarket(r.id);
  else if (r.page === 'settled') renderHome();
  else if (r.page === 'portfolio') renderPortfolio();
  else if (r.page === 'leaderboard') renderLeaderboard();
  else if (r.page === 'u') renderTrader(r.id);
  else if (r.page === 'trades') renderTape();
  else if (r.page === 'rfq') renderRFQ();
  else if (r.page === 'bots' && botsVisible()) renderBots();
  else if (r.page === 'desk') renderDesk(r.id);
  else if (r.page === 'admin') renderAdmin();
  else renderHome();
}
function renderUser() {
  if (!S.me) return setHTML($('#userbox'), `<button class="btn" id="btn-login">Log in</button>`);
  const pnl = S.me.positions.reduce((a, p) => a + pnlOf(p), 0);
  setHTML($('#userbox'), `<a class="user-chip" href="#/portfolio"><b>${esc(S.me.realName || S.me.name)}${S.me.anon ? ' <span class="muted" title="Anonymous: others see ' + esc(S.me.name) + '">🕶</span>' : ''}</b><span class="num">${signed(pnl)}</span></a>
    <button class="link-btn" id="btn-logout" title="Log out">Log out</button>`);
}

// ---------------------------------------------------------------- home
// Settled Exotics drop off the home page (still reachable by link).
const settledExotic = m => m.status === 'SETTLED' && /exotic/i.test(seriesName(m.seriesId));
// The Markets page lists everything not yet settled; settled markets have their own page (#/settled).
const onSettledPage = () => route().page === 'settled';
const pageHas = m => onSettledPage() ? m.status === 'SETTLED' : m.status !== 'SETTLED';
function visible() {
  const q = S.q.trim().toLowerCase();
  return S.markets.filter(m => {
    if (m.status === 'REJECTED' || !pageHas(m)) return false;
    if (q && !(m.question.toLowerCase().includes(q) || seriesName(m.seriesId).toLowerCase().includes(q))) return false;
    if (S.cat === 'proposed') return m.status === 'PROPOSED';
    if (m.status === 'PROPOSED') return false;
    if (S.cat === 'all') return true;
    if (S.cat === 'other') return m.seriesId === 0;
    return m.seriesId === +S.cat;
  }).sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.volume - a.volume || a.id - b.id);
}
// Home groups markets by category: one block per category, one row per market.
function seriesWhen(s) {
  if (!s.starts) return '';
  const t = new Date(s.starts), hm = { hour: 'numeric', minute: '2-digit' };
  return `Live ${sydney(t, { weekday: 'short', day: 'numeric', month: 'short', ...hm })} · Resolves at the end (expected ${sydney(new Date(t.getTime() + RESOLVE_AFTER), hm)})`;
}
function valText(m) {
  if (m.status === 'SETTLED') return settledText(m);
  const h = headline(m);
  return h == null ? '—' : m.kind === 'BINARY' ? h + '%' : fp(m, h);
}
// The live counter a market settles from (its own, or its base count market's).
const counterOf = m => { const c = m.counted ? m : S.byId[m.of]; return c?.counted && !['SETTLED', 'REJECTED'].includes(c.status) ? c : null; };
// A half-ring showing a Yes/No market's chance, as on Polymarket's cards.
function gauge(pct) {
  const r = 22, c = Math.PI * r, f = pct == null ? 0 : Math.max(0, Math.min(100, pct)) / 100;
  const col = pct == null ? 'var(--c4)' : pct >= 50 ? 'var(--green)' : 'var(--red)';
  return `<div class="gauge"><svg viewBox="0 0 56 32" aria-hidden="true"><path d="M6 28a22 22 0 0 1 44 0" fill="none" stroke="var(--line)" stroke-width="5" stroke-linecap="round"/>
    <path d="M6 28a22 22 0 0 1 44 0" fill="none" stroke="${col}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}"/></svg>
    <b>${pct == null ? '—' : Math.round(pct) + '%'}</b><span>chance</span></div>`;
}
// A market card on the Markets page: badge, question, chance (or value), Yes/No
// (or Buy/Sell) buttons, volume. The whole card links to the market.
function srow(m) {
  const cnt = counterOf(m), bin = isBin(m), h = headline(m);
  const top = m.status === 'SETTLED' ? `<div class="mc-res ${bin ? (m.settle ? 'yes' : 'no') : ''}">${bin ? (m.settle ? 'Yes' : 'No') : fp(m, m.settle)}<span>${bin ? 'resolved' : 'settled'}</span></div>`
    : bin ? gauge(h) : `<div class="mc-val"><b>${h == null ? '—' : fp(m, h)}</b><span>${m.status === 'AUCTION' ? 'indicative' : m.bid != null && m.ask != null ? 'mid' : 'last'}</span></div>`;
  const btn = (cls, side, out, label, p) => `<button class="mcb ${cls}" data-trade="${m.id}" data-side="${side}"${out ? ` data-out="${out}"` : ''}>${label}${p != null ? ` <b>${p}</b>` : ''}</button>`;
  const btns = m.status !== 'OPEN' ? `<div class="mc-state">${pill(m)}</div>`
    : bin ? btn('yes', 'BUY', 'YES', 'Yes', outQuote(m, 'YES') != null ? outQuote(m, 'YES') + '¢' : null) + btn('no', 'BUY', 'NO', 'No', outQuote(m, 'NO') != null ? outQuote(m, 'NO') + '¢' : null)
    : btn('yes', 'BUY', '', 'Buy', m.ask != null ? fp(m, m.ask) : null) + btn('no', 'SELL', '', 'Sell', m.bid != null ? fp(m, m.bid) : null);
  const foot = [cnt ? `<span class="live-count">● ${cnt.count} so far</span>` : '', `${kfmt(m.volume)} traded`, closesText(m), bin ? '' : kindShort(m)].filter(Boolean).join(' · ');
  const host = hosting() ? hostStrip(m) : '';
  return `<a class="mcard${host ? ' host' : ''}" href="#/m/${m.id}"><div class="mc-top">${icon(m)}<div class="mc-q">${m.word ? `“${esc(m.word)}”` : esc(m.question)}</div>${top}</div>
    ${m.status === 'SETTLED' && m.settleNote ? `<div class="snote" title="${esc(m.settleNote)}">${esc(m.settleNote)}</div>` : ''}
    ${m.status === 'SETTLED' ? '' : `<div class="mc-btns">${btns}</div>`}<div class="mc-foot">${foot}</div>${host}</a>`;
}
function seriesBlock(s, ms) {
  const st = ms.reduce((a, m) => ORDER[m.status] < ORDER[a] ? m.status : a, 'REJECTED');
  const vol = ms.reduce((a, m) => a + m.volume, 0);
  const newestFirst = /exotic/i.test(s.name); // Exotics: most recently proposed on top
  return `<section class="series"><div class="series-h"><div><h2>${esc(s.name)}</h2><div class="when">${seriesWhen(s) || `${ms.length} market${ms.length === 1 ? '' : 's'}`}</div>${hosting() && !onSettledPage() ? hostSeriesTools(s, ms) : ''}</div>
    ${ms.length ? `<div class="meta"><span>${kfmt(vol)} traded</span><span class="pill ${st}">${STATUS[st]}</span></div>` : ''}</div>
    <div class="mgrid">${ms.filter(m => !m.word).sort((a, b) => ORDER[a.status] - ORDER[b.status] || (newestFirst ? b.id - a.id : a.id - b.id)).map(srow).join('')}</div>
</section>`;
}

// ---- host controls on the Markets page (admin only, switched with S.hostEdit)
const hosting = () => !!S.me?.admin && S.hostEdit;
const hbtn = (attrs, label, cls = '') => `<button class="hbtn ${cls}" ${attrs}>${label}</button>`;
// The strip under a market card. A market linked to an underlying has no
// Settle: it settles when its underlying does.
function hostStrip(m) {
  const st = m.status, b = (action, label) => hbtn(`data-mact="${action}" data-mid="${m.id}"`, label);
  return `<div class="srow-host">${[
    st === 'OPEN' ? b('close', 'Close') : st === 'AUCTION' ? b('open', 'Uncross') : st === 'SETTLED' ? '' : b('open', 'Open'),
    ['OPEN', 'PENDING', 'CLOSED'].includes(st) ? b('auction', 'Auction') : '',
    m.of ? '' : b('settle-ask', st === 'SETTLED' ? 'Re-settle' : 'Settle'),
    b('edit', 'Edit'),
    hbtn(`data-mact="remove" data-mid="${m.id}"`, 'Remove', 'danger'),
  ].join('')}</div>`;
}
// The buttons under a category heading. "Other" (id 0) is not a real category,
// so it can only take a new market.
function hostSeriesTools(s, ms) {
  const i = S.series.indexOf(s), sid = `data-sid="${s.id}"`;
  return `<div class="series-host">${hbtn(`data-propose ${sid}`, '+ Market')}${s.id ? [
    ms.length ? hbtn(`data-sact="open" ${sid}`, 'Open all') + hbtn(`data-sact="close" ${sid}`, 'Close all') : '',
    hbtn(`data-srename="${s.id}"`, 'Rename'),
    hbtn(`data-smove="-1" ${sid} title="Move up" ${i ? '' : 'disabled'}`, '↑') + hbtn(`data-smove="1" ${sid} title="Move down" ${i < S.series.length - 1 ? '' : 'disabled'}`, '↓'),
    ms.length ? '' : hbtn(`data-sdel="${s.id}"`, 'Delete'),
  ].join('') : ''}</div>`;
}
// The bar above the category tabs: the exchange switches and the "new" buttons.
function renderHostBar() {
  if (!S.me?.admin) return setHTML($('#host-bar'), '');
  const chip = sw => { const on = !!S.settings[sw.key]; return hbtn(`data-setting="${sw.key}" title="${esc(on ? sw.on : sw.off)}"`, sw.chip(on), sw.tone(on)); };
  setHTML($('#host-bar'), `<div class="host-bar"><b>Host</b>${SWITCHES.map(chip).join('')}<span class="sep"></span>
    ${hbtn('data-propose', '+ Market')}${hbtn('data-snew', '+ Category')}<a class="hbtn" href="#/admin">Options chain &amp; more</a><span class="sp"></span>
    ${hbtn('data-hostedit title="Show or hide the host buttons on the cards below"', `Card controls: ${S.hostEdit ? 'on' : 'off'}`, S.hostEdit ? 'good' : '')}</div>`);
}
function renderHome() {
  const v = $('#view'), settled = onSettledPage(), page = settled ? 'settled' : 'home';
  if (v._h !== page) v.innerHTML = (settled ? `<div class="page-h"><h1>Settled</h1><span class="muted">Markets that have finished, with their results</span></div>`
    : `<div class="mock-bar"><b>Mock money today</b> — all $ amounts are mock (tick $1, mock). Nothing is paid out.</div>`) + `<div id="home-login"></div><div id="host-bar"></div><div class="tabs" id="tabs"></div><div id="groups"></div>`, v._h = page;
  setHTML($('#home-login'), S.me ? '' : `<div class="login-bar">Log in to trade and see your positions.<button class="btn btn-dark btn-sm" data-login>Log in</button></div>`);
  const count = f => S.markets.filter(m => m.status !== 'REJECTED' && pageHas(m) && f(m)).length;
  const tabs = [['all', 'All', count(m => m.status !== 'PROPOSED')],
    ...S.series.map(s => [String(s.id), s.name, count(m => m.seriesId === s.id && m.status !== 'PROPOSED')]),
    ['other', 'Other', count(m => m.seriesId === 0 && m.status !== 'PROPOSED')]];
  setHTML($('#tabs'), tabs.filter(([k, , c]) => k !== 'other' || c).map(([k, n, c]) => `<button class="tab ${S.cat === k ? 'on' : ''}" data-cat="${k}">${esc(n)}<span class="c">${c}</span></button>`).join(''));
  if (settled) setHTML($('#host-bar'), ''); else renderHostBar();
  const list = visible();
  // The host also sees empty categories, so there is somewhere to add the first market.
  const showEmpty = s => !settled && hosting() && s.id && !S.q.trim() && (S.cat === 'all' || +S.cat === s.id);
  const groups = [...S.series, { id: 0, name: 'Other' }].map(s => ({ s, ms: list.filter(m => m.seriesId === s.id) })).filter(g => g.ms.length || showEmpty(g.s));
  const rank = g => Math.min(...g.ms.map(m => ORDER[m.status])); // an empty category ranks last (Infinity)
  groups.sort((a, b) => rank(a) - rank(b)); // settled last, otherwise the admin's category order (stable sort)
  setHTML($('#groups'), groups.length ? groups.map(g => seriesBlock(g.s, g.ms)).join('')
    : `<div class="empty">${settled ? 'Nothing settled yet. When the host settles a market, it moves here.' : S.cat === 'proposed' ? 'No proposals waiting.' : 'No markets here yet.'}</div>`);
}

// ---------------------------------------------------------------- market page
function renderMarket(id) {
  const v = $('#view'), m = S.byId[id];
  if (!m) return setHTML(v, `<div class="empty">Market not found. <a href="#/" class="qlink">Back to markets</a></div>`);
  if (v._h !== 'mk') {
    v._h = 'mk';
    v.innerHTML = `<div id="mk-head"></div><div class="layout"><div>
      <div class="panel" id="mk-top"><div id="mk-stats"></div><div id="mk-chart"></div></div>
      <div id="mk-banner"></div><div class="panel" id="mk-chain"></div><div class="panel" id="mk-count"></div><div class="panel" id="mk-res"></div>
      <div class="cols2"><div class="panel" id="mk-bookp"><h3 id="mk-book-h">Order book</h3><div id="mk-book"></div></div>
      <div class="panel" id="mk-tradesp"><h3>Recent trades</h3><div id="mk-trades"></div></div></div>
      <div class="panel" id="mk-chatp"><h3 class="chat-h">Chat <span class="muted chat-all">· all markets</span><span id="mk-notif"></span></h3><div class="chat" id="mk-chat"></div>
        <form id="chat-form" class="chat-form" autocomplete="off"><div class="mention-box" id="chat-sug" hidden></div><input id="chat-in" maxlength="300" placeholder="Say something… (@ to mention)"><button class="btn btn-dark btn-sm">Send</button></form></div></div>
      <div class="side"><div class="panel ticket" id="mk-ticket"></div><div class="panel" id="mk-rfq"></div><div class="panel" id="mk-mine"></div><div class="panel" id="mk-hold"></div><div class="panel" id="mk-sib"></div><div class="panel admin-box" id="mk-admin" hidden></div></div></div><div class="dock" id="mk-dock"></div>`;
  }
  const ser = seriesName(m.seriesId);
  setHTML($('#mk-head'), `<div class="crumbs"><a href="#/" data-cat="all">Markets</a> › <a href="#/" data-cat="${m.seriesId || 'other'}">${esc(ser || 'Other')}</a>${startLabel(m, true)}</div>
    <div class="mk-head">${icon(m)}<div><h1>${esc(m.question)}</h1>
    <div class="mk-sub">${pill(m)}<span>${kindDesc(m)}</span>${closesText(m) ? `<span class="closes">· ${closesText(m)}</span>` : ''}${m.proposer ? `<span>· Proposed by <b>${esc(m.proposer)}</b></span>` : ''}</div>
    ${m.description ? `<div class="mk-desc">${esc(m.description)}</div>` : ''}
    ${m.status === 'SETTLED' && m.settleNote ? `<div class="settle-why"><b>Settled ${settledText(m).replace(/<small>.*<\/small>/, '')}:</b> ${esc(m.settleNote)}</div>` : ''}</div></div>`);
  const d = S.details[id] || { bids: [], asks: [], trades: [], chart: [] };
  const lc = lineChart(m), h = m.status === 'SETTLED' ? m.settle : headline(m), ch = lc.change;
  const chg = ch == null || Math.abs(ch) < 0.5 ? '' : `<span class="chg ${ch > 0 ? 'pos' : 'neg'}">${ch > 0 ? '▲' : '▼'} ${isBin(m) ? Math.round(Math.abs(ch)) + '%' : num(Math.abs(ch) / 100)}</span>`;
  setHTML($('#mk-stats'), `<div class="bigline">${m.status === 'SETTLED' ? `<b class="${isBin(m) ? (m.settle ? 'pos' : 'neg') : ''}">${isBin(m) ? (m.settle ? 'Yes' : 'No') : fp(m, m.settle)}</b><span>${isBin(m) ? 'resolved' : 'settled'}</span>`
      : `<b>${h == null ? '—' : isBin(m) ? h + '%' : fp(m, h)}</b><span>${isBin(m) ? 'chance' : m.status === 'AUCTION' ? 'indicative' : m.bid != null && m.ask != null ? 'mid' : 'last'}</span>${chg}`}</div>
    <div class="minor">${[isBin(m) ? '' : `Bid <b class="pos">${fp(m, m.bid)}</b>`, isBin(m) ? '' : `Ask <b class="neg">${fp(m, m.ask)}</b>`, `Last <b>${fp(m, m.last)}</b>`, `<b>${m.volume}</b> traded`].filter(Boolean).join('<i>·</i>')}</div>`);
  setHTML($('#mk-chart'), lc.svg + `<div class="ranges">${RANGES.map(([k, l]) => `<button class="${(S.range || 'all') === k ? 'on' : ''}" data-range="${k}">${l}</button>`).join('')}</div>`);

  setHTML($('#mk-banner'), m.status === 'AUCTION' ? `<div class="banner">🔔 <b>Opening auction.</b> Orders collect without trading, then everything that crosses fills at one price when the market opens${m.auctionEnds ? ` in <b data-ends="${m.auctionEnds}">${left(m.auctionEnds)}</b>` : ''}.
      Indicative open: <b>${m.indPrice != null ? fp(m, m.indPrice) : '—'}</b> · <b>${m.indVol || 0}</b> would match.</div>`
    : m.status === 'PENDING' ? `<div class="banner done">This market hasn't opened yet.</div>`
    : m.status === 'PROPOSED' ? `<div class="banner done">Proposed — waiting for the admin to approve it.</div>` : '');
  setHTML($('#mk-book-h'), (m.status === 'AUCTION' ? 'Auction book' : 'Order book') + (isBin(m) ? `<span class="bk-tabs"><button class="${S.bookOut !== 'NO' ? 'on' : ''}" data-bookout="YES">Trade Yes</button><button class="${S.bookOut === 'NO' ? 'on' : ''}" data-bookout="NO">Trade No</button></span>` : ''));
  setHTML($('#mk-book'), book(m, d));
  const tm = !phone(); // phones drop the time column so names fit
  setHTML($('#mk-trades'), d.trades.length ? `<table class="trades"><colgroup>${tm ? '<col class="c-t">' : ''}<col class="c-p"><col class="c-q"><col><col></colgroup><tr>${tm ? '<th>Time</th>' : ''}<th class="r">Price</th><th class="r">Qty</th><th>Buyer</th><th>Seller</th></tr>${mergeFills(d.trades).slice(0, 10).map(t =>
    `<tr class="${S.me && (t.buyer === S.me.name || t.seller === S.me.name) ? 'my' : ''}">${tm ? `<td class="muted">${clock(t.time)}</td>` : ''}<td class="r ${t.aggressor === 'BUY' ? 'pos' : t.aggressor === 'SELL' ? 'neg' : ''}">${fp(m, t.price)}${t.aggressor ? '' : ' <span class="muted" style="font-size:11px">auction</span>'}</td><td class="r">${t.qty}</td><td class="who">${who(t.buyer)}</td><td class="who">${who(t.seller)}</td></tr>`).join('')}</table>`
    : `<div class="book-empty">No trades yet</div>`);
  fitNames();
  renderChat();
  setHTML($('#mk-notif'), S.me && window.Notification?.permission === 'default' ? `<button class="link-btn" data-notif="1">🔔 Alert me when I'm @mentioned</button>` : '');
  renderChain(m);
  renderCounter(m);
  renderResolution(m);
  renderTicket(m);
  renderMine(m);
  const rq = $('#mk-rfq'); rq.hidden = m.status !== 'OPEN';
  setHTML(rq, rq.hidden ? '' : `<div class="rfq-cta"><div><b>Request a quote</b><div class="muted">Ask one trader for a price, your size and tick.</div></div><button class="btn btn-sm" data-rfqmk="${m.id}">RFQ</button></div>`);
  renderDock(m);
  renderHolders(m, d.holders || []);
  renderSiblings(m);
  renderMarketAdmin(m);
}
// Keeps the view pinned to the newest message unless you've scrolled up to read.
// One chat for everyone, shown on every market page; a message sent from
// another market is tagged with a link to it.
function renderChat() {
  const el = $('#mk-chat'), cs = S.chat || [], here = route().id, atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  const from = c => { const m = c.marketId !== here && S.byId[c.marketId]; return m ? ` <a class="msg-from" href="#/m/${m.id}">${esc(m.word ? `“${m.word}”` : m.question)}</a>` : ''; };
  setHTML(el, cs.length ? cs.map(c => `<div class="msg${c.name === S.me?.name ? ' me' : ''}${pings(c.text) ? ' ping' : ''}"><span class="msg-h"><b>${who(c.name)}</b> <span class="muted">${clock(c.time)}</span>${from(c)}<button class="react-add" data-rpick="${c.id}" title="React">+🙂</button></span><span class="msg-t">${mentions(c.text)}</span>${reacts(c)}</div>`).join('')
    : `<div class="book-empty">No messages yet. Say hi.</div>`);
  if (atEnd || !el._seen) el.scrollTop = el.scrollHeight;
  el._seen = true;
  $('#chat-in').placeholder = S.me ? 'Say something… (@ to mention)' : 'Log in to chat';
}
// Emoji reactions: chips under a message (click to toggle yours); the + in
// its header opens the picker.
const EMOJIS = ['👍', '👎', '😂', '🔥', '🚀', '💀', '👀', '❤️'];
function reacts(c) {
  const rs = c.reacts || [], open = S.rpick === c.id;
  if (!rs.length && !open) return '';
  return `<div class="reacts">${rs.map(r => `<button class="react${r.names.includes(S.me?.name) ? ' on' : ''}" data-react="${r.emoji}" data-cid="${c.id}" title="${esc(r.names.join(', '))}">${r.emoji} <span>${r.names.length}</span></button>`).join('')}${open ? `<div class="react-pick">${EMOJIS.map(em => `<button data-react="${em}" data-cid="${c.id}">${em}</button>`).join('')}</div>` : ''}</div>`;
}
// @mentions: names are 1–4 words joined by _ (letters, - and ' inside a word), or admin.
const MENTION = /@([a-z][a-z'-]*(?:_[a-z][a-z'-]*){0,3})\b/gi;
const pings = t => !!S.me && [...t.matchAll(MENTION)].some(x => x[1].toLowerCase() === S.me.name);
const mentions = t => esc(t).replace(/@([a-z][a-z-]*(?:&#39;[a-z-]*)*(?:_[a-z][a-z-]*(?:&#39;[a-z-]*)*){0,3})\b/gi,
  (all, n) => `<span class="mention${n.replace(/&#39;/g, "'").toLowerCase() === S.me?.name ? ' me' : ''}">${all}</span>`);
// Ping alerts: a toast (click to open the market), a system notification
// while the tab is in the background, and an unread count in the tab title.
// The last chat id handled is kept per user, so pings missed while away show
// once on the next visit and old ones never replay.
const baseTitle = document.title;
let unread = 0;
function askNotify() { if (window.Notification?.permission === 'default') Notification.requestPermission().then(() => render()); }
function checkPings() {
  if (!S.me) return;
  const key = 'qt_ping_' + S.me.name, saved = localStorage.getItem(key);
  const msgs = (S.chat || []).map(c => ({ c, mid: c.marketId }));
  const top = msgs.reduce((a, x) => Math.max(a, x.c.id), +saved || 0);
  if (saved === null) return localStorage.setItem(key, top); // new device: start from now
  const fresh = msgs.filter(x => x.c.id > +saved && x.c.name !== S.me.name && pings(x.c.text)).sort((a, b) => a.c.id - b.c.id);
  localStorage.setItem(key, top);
  if (!fresh.length) return;
  const r = route(), hidden = document.hidden;
  const seen = fresh.filter(x => hidden || r.page !== 'm'); // market pages show the chat
  if (!seen.length) return;
  if (hidden) { unread += seen.length; document.title = `(${unread}) ${baseTitle}`; }
  for (const { c, mid } of seen.slice(-3)) {
    const m = S.byId[mid] || S.markets.find(x => x.status === 'OPEN') || S.markets[0];
    const go = m ? `#/m/${m.id}` : '#/';
    const t = document.createElement('div');
    t.className = 'toast ping'; t.textContent = `💬 ${c.name} mentioned you in chat: ${c.text}`;
    t.onclick = () => { location.hash = go; t.remove(); };
    $('#toasts').append(t); setTimeout(() => t.remove(), 10000);
    if (hidden && window.Notification?.permission === 'granted') {
      const n = new Notification(`${c.name} mentioned you`, { body: c.text, tag: 'ping' + c.id });
      n.onclick = () => { window.focus(); location.hash = go; n.close(); };
    }
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && unread) { unread = 0; document.title = baseTitle; } });
// Everyone we know of, for the @ suggestions: chat, this market's holders and
// trades first, then the leaderboard.
function mentionNames() {
  const d = S.details[route().id] || {}, seen = new Set();
  for (const n of [...(S.chat || []).map(c => c.name).reverse(), ...(d.holders || []).map(h => h.name),
    ...(d.trades || []).flatMap(t => [t.buyer, t.seller]), ...(S.lb || []).map(r => r.name)]) if (n) seen.add(n);
  seen.delete(S.me?.name);
  return [...seen];
}
const sug = { list: [], i: 0 };
function suggest() {
  const inp = $('#chat-in'), box = $('#chat-sug');
  if (!inp || !box) return;
  const m = inp.value.slice(0, inp.selectionStart).match(/(?:^|\s)@([a-z'_-]*)$/i);
  const q = m ? m[1].toLowerCase() : null;
  sug.list = q === null ? [] : mentionNames().filter(n => n.startsWith(q) || n.split('_').some(p => p.startsWith(q))).slice(0, 6);
  sug.i = Math.min(sug.i, Math.max(sug.list.length - 1, 0));
  box.hidden = !sug.list.length;
  box.innerHTML = sug.list.map((n, i) => `<div class="mention-opt${i === sug.i ? ' on' : ''}" data-mention="${esc(n)}">@${esc(n)}</div>`).join('');
}
function pickMention(n) {
  const inp = $('#chat-in'), pos = inp.selectionStart;
  const before = inp.value.slice(0, pos).replace(/@[a-z'_-]*$/i, '@' + n + ' ');
  inp.value = before + inp.value.slice(pos).replace(/^\S*\s?/, '');
  inp.setSelectionRange(before.length, before.length);
  inp.focus(); sug.i = 0; suggest();
}
document.addEventListener('keydown', e => {
  if (e.target.id !== 'chat-in' || !sug.list.length || $('#chat-sug').hidden) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { sug.i = (sug.i + (e.key === 'ArrowDown' ? 1 : sug.list.length - 1)) % sug.list.length; suggest(); }
  else if (e.key === 'Tab' || e.key === 'Enter') pickMention(sug.list[sug.i]);
  else if (e.key === 'Escape') $('#chat-sug').hidden = true;
  else return;
  e.preventDefault();
});
document.addEventListener('mousedown', e => {
  const o = e.target.closest('[data-mention]');
  if (o) { e.preventDefault(); pickMention(o.dataset.mention); }
});
document.addEventListener('focusout', e => { if (e.target.id === 'chat-in') setTimeout(() => { const b = $('#chat-sug'); if (b) b.hidden = true; }, 0); });
// Shrink each buyer/seller name until it fits its column on one line (13px
// down to 10px); only a name too long even at 10px wraps.
function fitNames() {
  document.querySelectorAll('.trades .who').forEach(td => {
    td.style.fontSize = ''; td.style.whiteSpace = 'nowrap';
    for (let f = 13; td.scrollWidth > td.clientWidth && f > 10; f -= 0.5) td.style.fontSize = f - 0.5 + 'px';
    if (td.scrollWidth > td.clientWidth) td.style.whiteSpace = '';
  });
}
addEventListener('resize', () => requestAnimationFrame(fitNames));
// Back-to-back fills in one market between the same two traders at the same
// price (nothing else traded in between) show as one row with the total qty.
// Expects one market's trades, newest first.
function mergeFills(ts) {
  const out = [];
  for (const t of ts) {
    const p = out[out.length - 1];
    if (p && p.m === t.m && p.price === t.price && p.buyer === t.buyer && p.seller === t.seller && p.aggressor === t.aggressor) p.qty += t.qty;
    else out.push({ ...t });
  }
  return out;
}
const who = n => n === S.me?.name ? '<b>You</b>' : esc(n);
// The order book. Yes/No markets can show it as Yes or as No (S.bookOut): the No
// book is the Yes book turned round, a No price being 100 − the Yes price.
function book(m, d) {
  if (!d.bids.length && !d.asks.length) return `<div class="book-empty">${m.status === 'OPEN' || m.status === 'AUCTION' ? 'No orders yet — be the first.' : 'Book is empty.'}</div>`;
  const no = isBin(m) && S.bookOut === 'NO', out = isBin(m) ? (no ? 'NO' : 'YES') : '';
  // Levels in the shown outcome's prices; e is the Yes book's price, es its side there.
  const asks = (no ? d.bids.map(l => ({ price: 100 - l.price, qty: l.qty, e: l.price, es: 'BUY' })) : d.asks.map(l => ({ ...l, e: l.price, es: 'SELL' }))).slice(0, 8);
  const bids = (no ? d.asks.map(l => ({ price: 100 - l.price, qty: l.qty, e: l.price, es: 'SELL' })) : d.bids.map(l => ({ ...l, e: l.price, es: 'BUY' }))).slice(0, 8);
  const maxQ = Math.max(1, ...asks.map(l => l.qty), ...bids.map(l => l.qty));
  const mine = (side, price) => S.me ? S.me.orders.filter(o => o.marketId === m.id && o.side === side && o.price === price).reduce((a, o) => a + o.remaining, 0) : 0;
  const row = (l, cls, side) => { const q = mine(l.es, l.e);
    return `<tr class="${cls}${q ? ' my' : ''}" data-price="${l.price}" data-side="${side}"${out ? ` data-out="${out}"` : ''} title="Click to ${side === 'BUY' ? 'buy' : 'sell'}${out ? (no ? ' No' : ' Yes') : ''} at ${fp(m, l.price)}"><td class="p">${fp(m, l.price)}</td><td class="r">${l.qty}<span class="bar" style="width:${l.qty / maxQ * 100}%"></span></td>
      <td class="r muted">${money(l.price * l.qty)}</td><td class="r you">${q ? `${q} <button class="x-btn" title="Cancel your orders at ${fp(m, l.price)}" data-cxside="${l.es}" data-cxprice="${l.e}">✕</button>` : ''}</td></tr>`; };
  const last = m.last == null ? null : no ? 100 - m.last : m.last;
  const spread = m.status === 'AUCTION' ? 'Bids ▼ · Asks ▲ (may cross until the open)'
    : [last != null ? `Last ${fp(m, last)}` : '', asks.length && bids.length ? `Spread ${fp(m, asks[0].price - bids[0].price)}` : ''].filter(Boolean).join(' · ');
  return `<table class="book"><tr><th>Price${out ? (no ? ' (No)' : ' (Yes)') : ''}</th><th class="r">Shares</th><th class="r">Total</th><th class="r">You</th></tr>
    ${asks.slice().reverse().map(l => row(l, 'ask', 'BUY')).join('')}
    <tr class="mid"><td colspan="4">${spread || '&nbsp;'}</td></tr>
    ${bids.map(l => row(l, 'bid', 'SELL')).join('')}</table>`;
}

// The ticket: Buy (a bid) or Sell (an ask), Limit or Market, on the market's one
// book. On a Yes/No market you trade Yes: buy it if you think YES, sell it (go
// short) if you think NO.
// A market order walks the book: how much fills now, the worst price it needs and the average.
function sweep(m, side, qty) {
  const d = S.details[m.id], lv = !d ? [] : side === 'BUY' ? d.asks : d.bids, other = side === 'BUY' ? 'SELL' : 'BUY';
  // Your own orders don't count: you can't trade with yourself.
  const mine = p => S.me ? S.me.orders.filter(o => o.marketId === m.id && o.side === other && o.price === p).reduce((a, o) => a + o.remaining, 0) : 0;
  let left = qty, cost = 0, worst = null;
  for (const l of lv) { if (left <= 0) break; const q = Math.min(left, l.qty - mine(l.price)); if (q <= 0) continue; cost += q * l.price; left -= q; worst = l.price; }
  const filled = qty - left;
  return { filled, worst, avg: filled ? cost / filled : null };
}
// How many more you can trade on a side before hitting the position limit (the server's room()).
function maxQty(m, side) {
  if (!S.me) return m.maxPos || POS_LIMIT;
  const p = S.me.positions.find(p => p.marketId === m.id), q = p ? p.qty : 0;
  const open = S.me.orders.filter(o => o.marketId === m.id && o.side === side).reduce((a, o) => a + o.remaining, 0);
  return Math.max(0, (m.maxPos || POS_LIMIT) - (side === 'BUY' ? Math.max(q, 0) : Math.max(-q, 0)) - open);
}
// The ticket is rebuilt only when the market or its status changes, so typing isn't interrupted.
function renderTicket(m) {
  const el = $('#mk-ticket'), T = S.ticket, gto = gtoOK(m), key = m.id + m.status + (S.me ? 1 : 0) + gto;
  if (T.mid !== m.id) Object.assign(T, { mid: m.id, price: '', ao: false, exp: 'gtc', type: 'limit', out: 'YES' });
  if (!T.out) T.out = 'YES';
  if (T.price === '' && isBin(m) && m.status === 'OPEN') { const p = outQuote(m, T.out, T.side); if (p != null) T.price = priceInput(m, p); } // start at the outcome's price
  if (T.exp === 'gto' && !gto) T.exp = 'gtc';
  if (m.status === 'AUCTION') T.type = 'limit';
  if (el._k === key) return updateTicket(m);
  el._k = key;
  if (m.status !== 'OPEN' && m.status !== 'AUCTION') {
    el.innerHTML = `<div class="closed-note">${m.status === 'SETTLED' ? `Settled at <b>${settledText(m)}</b>.` : 'Trading has stopped.'}</div>`;
    return;
  }
  const bin = isBin(m);
  el.innerHTML = `<div class="seg"><button class="buy" data-tside="BUY">Buy</button><button class="sell" data-tside="SELL">Sell</button>
      ${m.status === 'OPEN' ? `<select id="t-type" class="tk-type" aria-label="Order type"><option value="limit">Limit</option><option value="market">Market</option></select>` : `<span class="tk-type tk-auc">Auction</span>`}</div>
    <form id="ticket-form" autocomplete="off">
      <div class="tk-best" id="t-best"></div>
      <label id="t-price-row">Limit price${bin ? ' <span class="muted">(¢)</span>' : ''}<div class="stepper"><button type="button" data-step="-1">−</button><input id="t-price" inputmode="decimal" placeholder="${bin ? '1 – 99' : 'price'}"><button type="button" data-step="1">+</button></div></label>
      <label>Shares<div class="stepper"><button type="button" data-qstep="-1">−</button><input id="t-qty" inputmode="numeric" placeholder="0"><button type="button" data-qstep="1">+</button></div></label>
      <div class="qty-chips"><button type="button" data-qset="1">1</button><button type="button" data-qset="5">5</button><button type="button" data-qset="10">10</button><button type="button" data-qset="max">Max</button></div>
      <details class="tk-exp" id="t-exp-box"><summary><span>Expiration</span><b id="t-exp-txt"></b></summary>
        <label>Expires<select id="t-exp">${gto ? `<option value="gto">Good till live (${sydney(startsOf(m), { hour: 'numeric', minute: '2-digit' })})</option>` : ''}<option value="gtc">Good till cancelled</option><option value="60">In 1 minute</option><option value="300">In 5 minutes</option>
          <option value="900">In 15 minutes</option><option value="3600">In 1 hour</option><option value="custom">At a time…</option></select></label>
        <label id="t-custom-row" hidden>Expiry time<input id="t-custom" type="datetime-local" step="1"></label></details>
      ${m.status === 'AUCTION' ? `<label class="check" id="t-ao-row"><input type="checkbox" id="t-ao"> <span>Auction only<br><span class="muted">Cancelled if it doesn't fill at the open.</span></span></label>` : ''}
      <div class="summary" id="t-sum"></div>
      <button class="btn submit" id="t-submit" type="submit"></button>
    </form>`;
  $('#t-price').value = T.price; $('#t-qty').value = T.qty; $('#t-exp').value = T.exp; $('#t-custom').value = T.custom;
  if ($('#t-ao')) $('#t-ao').checked = T.ao;
  updateTicket(m);
}
// A price as typed into a price box, and back (parsePrice): whole cents on Yes/No, the value otherwise.
const priceInput = (m, p) => isBin(m) ? String(p) : num(p / 100);
function parsePrice(m, s) {
  if (String(s).trim() === '') return null;
  const v = Number(s);
  if (!isFinite(v)) return null;
  return m.kind === 'BINARY' ? Math.round(v) : Math.round(v * 100);
}
function updateTicket(m) {
  const T = S.ticket, f = $('#ticket-form');
  if (!f) return;
  const bin = isBin(m), mkt = T.type === 'market' && m.status === 'OPEN', buy = T.side === 'BUY', q = Math.floor(+T.qty) || 0;
  const out = bin ? T.out : null, eside = outSide(m, out, T.side), oname = out === 'NO' ? 'No' : 'Yes';
  document.querySelectorAll('#mk-ticket [data-tside]').forEach(b => b.classList.toggle('on', b.dataset.tside === T.side));
  if ($('#t-type')) $('#t-type').value = T.type;
  // Yes/No: the two outcome buttons, priced to buy (or sell) now; click one to trade it.
  // Number markets: the best bid and ask; click one to use it as your limit price.
  const ob = o => { const p = outQuote(m, o, T.side); return `<button type="button" class="ob ${o === 'YES' ? 'yes' : 'no'}${out === o ? ' on' : ''}" data-tout="${o}"><span>${o === 'YES' ? 'Yes' : 'No'}</span><b>${p == null || m.status === 'AUCTION' ? '—' : p + '¢'}</b></button>`; };
  setHTML($('#t-best'), bin ? `<div class="outcomes">${ob('YES')}${ob('NO')}</div>` : m.status === 'AUCTION' ? '' : `<button type="button" class="bid" data-fill="bid" ${m.bid == null ? 'disabled' : ''}><span>Best bid</span><b>${fp(m, m.bid)}</b></button>
    <button type="button" class="ask" data-fill="ask" ${m.ask == null ? 'disabled' : ''}><span>Best ask</span><b>${fp(m, m.ask)}</b></button>`);
  $('#t-price-row').hidden = mkt;
  $('#t-custom-row').hidden = T.exp !== 'custom';
  $('#t-exp-box').hidden = mkt;
  $('#t-exp-txt').textContent = $('#t-exp').selectedOptions[0]?.textContent || '';
  const sub = $('#t-submit');
  sub.className = 'btn submit ' + (bin ? (out === 'NO' ? 'btn-red' : 'btn-green') : buy ? 'btn-green' : 'btn-red');
  const row = (k, v, cls = '') => `<div><span>${k}</span><b class="${cls}">${v}</b></div>`;
  // What n shares at x mean: on Yes/No, a share pays $1 if YES, so a buyer risks x to make 100 − x and a seller the reverse.
  // On Yes/No, x is the outcome's price: a share of it pays $1 if it happens.
  const lines = (x, n) => !bin ? row(buy ? 'Cost' : "You'll receive", money(x * n)) + row('P&amp;L per point', `$${n.toLocaleString()}`)
    : buy ? row('Cost', money(x * n)) + row(`To win if ${oname.toUpperCase()}`, money(100 * n), 'pos') + row('Profit', money((100 - x) * n), 'pos')
    : row("You'll receive", money(x * n)) + row(`Pays out if ${oname.toUpperCase()}`, money(100 * n), 'neg');
  let sum = '';
  if (mkt) {
    const sw = q ? sweep(m, eside, q) : null;
    if (sw && !sw.filled) sum = `<div class="tk-warn">Nobody is ${buy ? 'selling' : 'buying'} ${bin ? oname : ''} right now: use a limit order to wait for a price.</div>`;
    else if (sw) {
      const avg = outPx(m, out, sw.avg);
      sum = row('Avg price', bin ? `${Math.round(avg * 10) / 10}¢` : num(avg / 100)) + lines(avg, sw.filled);
      if (sw.filled < q) sum += row('Fills now', `${sw.filled} of ${q}`);
    }
    sub.textContent = !S.me ? 'Log in to trade' : `${buy ? 'Buy' : 'Sell'}${bin ? ' ' + oname : ''}${q ? ` · ${q}` : ''} at market`;
  } else {
    const price = parsePrice(m, T.price);
    if (price != null && q) {
      const ep = outPx(m, out, price), ebuy = eside === 'BUY';
      const crosses = m.status === 'OPEN' && (ebuy ? m.ask != null && ep >= m.ask : m.bid != null && ep <= m.bid);
      sum = lines(price, q) + row(m.status === 'AUCTION' ? 'Joins the auction' : crosses ? 'Trades now' : 'Waits in the book', bin ? (crosses ? '' : 'until matched') : (buy ? 'as a bid' : 'as an ask'));
      const own = ownCrossing(m, eside, ep).length;
      if (own) sum += `<div class="tk-warn">Cancels ${own === 1 ? 'your order' : `${own} of your orders`} on the other side first (you can't trade with yourself).</div>`;
    }
    sub.textContent = !S.me ? 'Log in to trade' : `${buy ? 'Buy' : 'Sell'}${bin ? ' ' + oname : ''}${q ? ` · ${q}` : ''}${price != null ? ` @ ${fp(m, price)}` : ''}${m.status === 'AUCTION' ? ' (auction)' : ''}`;
  }
  const exp = !mkt && expiryDate();
  if (exp) sum += row('Expires', clock(exp.getTime() - S.offset));
  setHTML($('#t-sum'), sum);
}
function expiryDate() {
  const T = S.ticket;
  if (T.exp === 'gtc') return null;
  if (T.exp === 'gto') { const t = startsOf(S.byId[T.mid]); return t ? new Date(t) : null; }
  if (T.exp === 'custom') { const d = T.custom ? new Date(T.custom) : null; return d && !isNaN(d) ? new Date(d.getTime() + S.offset) : null; }
  return new Date(now() + +T.exp * 1000);
}
// Your own resting orders a new order at price p would trade with. The exchange
// refuses self-trades, so the ticket cancels these first (continuous trading only).
function ownCrossing(m, side, p) {
  if (!S.me || m.status !== 'OPEN') return [];
  return S.me.orders.filter(o => o.marketId === m.id && o.side !== side && (side === 'BUY' ? o.price <= p : o.price >= p));
}
async function clearCrossing(m, side, p) {
  const os = ownCrossing(m, side, p);
  for (const o of os) await cmd('cancel', { orderId: o.id });
  if (os.length) toast(`Cancelled your ${os.length === 1 ? 'order' : `${os.length} orders`} that would have traded with this one`);
}
// A market order: take what the book shows now, up to qty, and cancel the rest
// (an immediate-or-cancel limit at the worst price the sweep needs).
async function marketOrder(m, side, qty, label) {
  const sw = sweep(m, side, qty);
  if (!sw.filled) return toast(`No ${side === 'BUY' ? 'sellers' : 'buyers'} to trade with right now.`, true);
  try { await clearCrossing(m, side, sw.worst); } catch (e) { return toast(e.message, true); }
  const r = await act('order', { marketId: m.id, side, price: sw.worst, qty, tif: 'IOC' });
  if (r) toast(r.filled ? `${label || (side === 'BUY' ? 'Bought' : 'Sold')} ${r.filled}${r.filled < qty ? ` of ${qty}` : ''}` : 'Nothing filled: the price moved.');
}
async function submitTicket() {
  const m = S.byId[S.ticket.mid], T = S.ticket;
  if (!S.me) return openLogin();
  const out = isBin(m) ? T.out : null, side = outSide(m, out, T.side);
  const qty = Math.floor(+T.qty), what = (T.side === 'BUY' ? 'Bought' : 'Sold') + (out ? (out === 'NO' ? ' No' : ' Yes') + ' ×' : '');
  if (!qty) return toast('Enter how many shares.', true);
  if (T.type === 'market' && m.status === 'OPEN') return marketOrder(m, side, qty, what);
  const shown = parsePrice(m, T.price);
  if (shown == null) return toast('Enter a limit price.', true);
  if (isBin(m) && (shown < 1 || shown > 99)) return toast('Yes/No prices are 1–99¢.', true);
  if (T.exp === 'custom' && !expiryDate()) return toast('Pick an expiry time.', true);
  const price = outPx(m, out, shown);
  try { await clearCrossing(m, side, price); } catch (e) { return toast(e.message, true); }
  const r = await act('order', { marketId: m.id, side, price, qty, auctionOnly: m.status === 'AUCTION' && T.ao, expires: expiryDate() });
  if (r) toast(r.filled ? `${what} ${r.filled}${r.remaining ? `, ${r.remaining} waiting in the book` : ''}` : `Order placed: ${r.remaining} waiting in the book`);
}
// Phone only (hidden by CSS on wider screens): a bar pinned to the bottom with
// your position and one-tap 1-lot buy/sell, plus a jump to the full ticket.
function renderDock(m) {
  const el = $('#mk-dock'), open = m.status === 'OPEN' || m.status === 'AUCTION';
  el.hidden = !open;
  if (!open) return;
  if (!S.me) return setHTML(el, `<button class="btn btn-dark dock-login" data-login>Log in to trade</button>`);
  const p = S.me.positions.find(p => p.marketId === m.id), n = S.me.orders.filter(o => o.marketId === m.id).length;
  const pos = p && p.qty ? `${posText(m, p)} · ${signed(pnlOf(p))}` : 'No position';
  setHTML(el, `<div class="dock-info"><span>${pos}</span>${n ? `<span class="muted">${n} order${n === 1 ? '' : 's'}</span>` : ''}</div>
    <div class="dock-btns">${m.status === 'OPEN' ? (isBin(m) ? `<button class="qbtn buy" data-quick="BUY" ${m.ask == null ? 'disabled' : ''}>Yes<b>${m.ask == null ? '—' : m.ask + '¢'}</b></button>
    <button class="qbtn sell" data-quick="SELL" ${m.bid == null ? 'disabled' : ''}>No<b>${m.bid == null ? '—' : 100 - m.bid + '¢'}</b></button>`
    : `<button class="qbtn sell" data-quick="SELL" ${m.bid == null ? 'disabled' : ''}>Sell 1<b>${fp(m, m.bid)}</b></button>
    <button class="qbtn buy" data-quick="BUY" ${m.ask == null ? 'disabled' : ''}>Buy 1<b>${fp(m, m.ask)}</b></button>`) : ''}<button class="btn dock-more" data-toticket>Order</button></div>`);
}
// A position in words: long or short, at its average price.
function posText(m, p) {
  if (!p.qty) return 'Flat';
  const n = `<b>${Math.abs(p.qty)}</b>`, avg = Math.round(p.avg);
  if (isBin(m)) return p.qty > 0 ? `${n} Yes @ ${avg}¢` : `${n} No @ ${100 - avg}¢`;
  return `${p.qty > 0 ? 'Long' : 'Short'} ${n} @ ${fp(m, avg)}`;
}
// Yes/No markets trade as two outcomes on the one Yes book, as on Polymarket and
// Kalshi: buying No at q is selling Yes at 100 − q, and selling No is buying Yes
// back. A short Yes position is shown as that many No. outSide/outPx turn the
// ticket's outcome terms into the order the exchange gets.
// An order or trade on a Yes/No market, worded as the outcome it backs: buying
// Yes at p is "Yes @ p", selling Yes at p is "No @ 100 − p" (the same bet).
const sideTxt = (m, side, past) => m && isBin(m) ? (side === 'BUY' ? 'Yes' : 'No') : past ? (side === 'BUY' ? 'Bought' : 'Sold') : (side === 'BUY' ? 'Buy' : 'Sell');
const sidePx = (m, side, p) => m && isBin(m) && side === 'SELL' ? 100 - p : p;
const outSide = (m, out, side) => isBin(m) && out === 'NO' ? (side === 'BUY' ? 'SELL' : 'BUY') : side;
const outPx = (m, out, p) => isBin(m) && out === 'NO' && p != null ? 100 - p : p;
// What an outcome costs to buy (or fetches if sold) right now.
const outQuote = (m, out, side = 'BUY') => {
  const y = outSide(m, out, side) === 'BUY' ? m.ask : m.bid;
  return y == null ? null : outPx(m, out, y);
};
// A small coloured badge with a market's initials (Polymarket shows a picture there).
const icon = m => { const w = (m.word ? m.word : m.question).replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).filter(x => x && !/^(will|the|a|an|how|many|what|who|is|be|by|on|in|of|to)$/i.test(x));
  return `<span class="mic" style="--h:${(m.seriesId * 67 + m.id * 23) % 360}">${esc((w[0]?.[0] || '?') + (w[1]?.[0] || '')).toUpperCase()}</span>`; };
function renderMine(m) {
  const el = $('#mk-mine');
  if (!S.me) return setHTML(el, `<h3>Your position</h3><div class="muted" style="margin-bottom:10px">Log in to trade.</div><button class="btn btn-dark btn-sm" data-login>Log in</button>`);
  const p = S.me.positions.find(p => p.marketId === m.id);
  const os = S.me.orders.filter(o => o.marketId === m.id);
  // Same rule as the server: position plus open orders on a side must stay within the limit,
  // and open orders on a side never total more than the limit.
  const lim = m.maxPos || POS_LIMIT, q = p ? p.qty : 0, side = s => os.filter(o => o.side === s).reduce((a, o) => a + o.remaining, 0);
  const full = Math.max(q, 0) + side('BUY') >= lim || Math.max(-q, 0) + side('SELL') >= lim, live = m.status === 'OPEN' || m.status === 'AUCTION';
  setHTML(el, `<h3>Your position <span class="muted" style="font-size:13px;font-weight:480">limit ±${lim}</span></h3>
    ${full && live ? `<div class="limit-note">You're at your limit (±${lim}).</div>` : ''}
    ${p ? `<div class="mine-row"><span>${posText(m, p)}</span><span class="num">${signed(pnlOf(p))}</span></div>` : `<div class="muted" style="font-size:13px">No position.</div>`}
    ${os.length ? `<h3 style="margin-top:14px">Open orders <button class="link-btn" data-cancelall="${m.id}">Cancel all</button></h3>
      ${os.map(o => `<div class="mine-row"><span><span class="${o.side === 'BUY' ? 'side-b' : 'side-s'}">${isBin(m) ? sideTxt(m, o.side) : o.side === 'BUY' ? 'Bid' : 'Ask'}</span> ${o.remaining}${o.remaining !== o.qty ? `/${o.qty}` : ''} @ ${fp(m, sidePx(m, o.side, o.price))}
        ${o.auctionOnly ? '<span class="pill">auction</span>' : ''}${o.expires ? ` <span class="muted">until ${clock(o.expires)}</span>` : ''}</span>
        <button class="link-btn" data-cancel="${o.id}">Cancel</button></div>`).join('')}` : ''}`);
}

// Everyone's net position in this market and its P&L at the current mark.
function renderHolders(m, hs) {
  const mk = mark(m);
  setHTML($('#mk-hold'), `<h3>Top holders</h3>${hs.length ? `<table class="holders"><tr><th>Trader</th><th class="r">${isBin(m) ? 'Holding' : 'Net'}</th><th class="r">P&amp;L</th></tr>${hs.slice(0, 15).map(h =>
    `<tr class="${h.name === S.me?.name ? 'my' : ''}"><td class="who">${who(h.name)}</td><td class="r ${h.qty > 0 ? 'pos' : h.qty < 0 ? 'neg' : 'muted'}">${!h.qty ? 'flat' : isBin(m) ? `${Math.abs(h.qty)} ${h.qty > 0 ? 'Yes' : 'No'}` : (h.qty > 0 ? '+' : '') + h.qty}</td><td class="r">${signed(h.cash + h.qty * mk)}</td></tr>`).join('')}</table>`
    : `<div class="muted" style="font-size:13px">No trades yet.</div>`}`);
}

// Live tally (questions, slides, …) that anyone can bump.
function renderCounter(m) {
  const el = $('#mk-count'), c = counterOf(m);
  el.hidden = !c;
  if (!c) return setHTML(el, '');
  const n = c.count, v = n * 100;
  const now = m === c ? '' : m.kind === 'BINARY' ? `So far: <b>${v > m.over ? 'YES' : 'NO'}</b>${v > m.over ? '' : ` · YES at ${m.over / 100 + 1}`}`
    : m.kind === 'CALL' ? `Pays <b>${fp(m, Math.max(0, v - m.strike))}</b> so far` : m.kind === 'PUT' ? `Would pay <b>${fp(m, Math.max(0, m.strike - v))}</b> now`
    : m.kind === 'STRADDLE' ? `Would pay <b>${fp(m, Math.abs(v - m.strike))}</b> now` : '';
  const log = (c.countLog || []).map(h => `${who(h.name)} <span class="${h.delta > 0 ? 'pos' : 'neg'}">${h.delta > 0 ? '+1' : '−1'}</span> <span class="muted">${clock(h.time)}</span>`).join(' · ');
  setHTML(el, `<h3>Live count <span class="muted">· anyone can update</span></h3>
    <div class="counter"><button class="btn cbtn" data-count="-1" data-mid="${c.id}">−</button><div class="cnum">${n}</div><button class="btn btn-dark cbtn" data-count="1" data-mid="${c.id}">+</button>
    <div class="cinfo">${m === c ? esc(c.question) : `<a class="qlink" href="#/m/${c.id}">${esc(c.question)}</a>`}${now ? `<div>${now}</div>` : ''}</div></div>
    ${log ? `<div class="muted res-note">Recent: ${log}</div>` : ''}<div class="muted res-note">Tap + when it happens. Check the recent list before tapping so it isn't counted twice. The count doesn't settle the market; the host does.</div>`);
}

// How the market resolves: the host settles it (or it settles from the market it's linked to).
function renderResolution(m) {
  const el = $('#mk-res'), unsettled = ['OPEN', 'CLOSED', 'AUCTION', 'PENDING'].includes(m.status), base = S.byId[m.of];
  const deps = S.markets.filter(d => d.of === m.id && d.status !== 'REJECTED' && d.status !== 'PROPOSED');
  el.hidden = !unsettled;
  if (el.hidden) return setHTML(el, '');
  let h = `<h3>Resolution</h3>`;
  h += base ? `<div class="muted res-note">Settles automatically when <a class="qlink" href="#/m/${base.id}">${esc(base.question)}</a> resolves.</div>`
    : `<div class="muted res-note">The host settles this market when the result is known${m.kind === 'BINARY' ? ': a share pays $1 if YES, nothing if NO' : ''}.</div>`;
  h += `<div class="muted res-note">${closesText(m) ? `${closesText(m)} (trading stops then; it settles after).` : m.of ? '' : 'Trading continues until it settles.'}</div>`;
  if (deps.length) h += `<div class="muted res-note">Settling this also settles ${deps.length > 6 ? `its ${deps.length} options (see the options chain)` : deps.map(d => `<a class="qlink" href="#/m/${d.id}">${esc(d.question)}</a>`).join(', ')}.</div>`;
  setHTML(el, h);
}

function renderSiblings(m) {
  const el = $('#mk-sib'), sib = S.markets.filter(x => x.seriesId === m.seriesId && x.id !== m.id && x.status !== 'REJECTED' && x.status !== 'PROPOSED');
  el.hidden = !m.seriesId || !sib.length;
  setHTML(el, el.hidden ? '' : `<h3>More in ${esc(seriesName(m.seriesId))}</h3>${sib.sort((a, b) => a.id - b.id).map(x =>
    `<a class="sib" href="#/m/${x.id}"><span>${esc(x.question)}</span><b>${valText(x)}</b></a>`).join('')}`);
}

// ---------------------------------------------------------------- admin (market)
function renderMarketAdmin(m) {
  const el = $('#mk-admin');
  el.hidden = !S.me?.admin;
  if (!S.me?.admin) return;
  const key = m.id + m.status + S.series.length;
  if (el._k === key) return;
  el._k = key;
  const st = m.status, b = (a, label, cls = '') => `<button class="btn btn-sm ${cls}" data-mact="${a}">${label}</button>`;
  let h = `<h3>Admin</h3><div class="btns">`;
  if (st === 'PROPOSED') h += b('approve', 'Approve', 'btn-dark') + b('reject', 'Reject');
  if (st === 'PENDING' || st === 'CLOSED') h += b('open', 'Open', 'btn-dark');
  if (st === 'AUCTION') h += b('open', 'Uncross & open', 'btn-dark') + b('close', 'Close');
  if (st === 'OPEN') h += b('close', 'Close');
  if (st === 'OPEN' || st === 'PENDING' || st === 'CLOSED') h += b('auction', 'Start auction');
  if (st !== 'PROPOSED' && st !== 'REJECTED') h += b('void', 'Force reject (void)', 'btn-red');
  h += b('edit', 'Edit…') + b('remove', 'Remove market', 'btn-red') + `</div>`;
  if (st !== 'PROPOSED' && st !== 'REJECTED') {
    h += m.of ? '' : `<div class="btns">${b('settle-ask', st === 'SETTLED' ? 'Re-settle…' : 'Settle…', 'btn-dark')}</div>`;
  }
  el.innerHTML = h;
}
const seriesOptions = () => `<option value="0">Other (no category)</option>` + S.series.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
// One host action on one market, from a card, the market page or the Admin page.
async function marketAction(m, a) {
  if (a === 'edit') return openEdit(m);
  if (a === 'settle-ask') return openSettle(m);
  let value = 0, action = a;
  if (a === 'remove') {
    const linked = S.markets.filter(d => d.of === m.id).length;
    if (!confirm(`Remove "${m.question}"?\n\nIt disappears for everyone, you included: open orders are cancelled and its trades and positions no longer count toward anyone's P&L.${linked ? `\n\nThe ${linked} market${linked === 1 ? '' : 's'} linked to it (options, over/unders) ${linked === 1 ? 'is' : 'are'} removed too.` : ''}\n\nThis can't be undone from the website.`)) return;
    $('#dlg-edit').open && $('#dlg-edit').close();
    if (await act('market.action', { marketId: m.id, action: 'remove' }, 'Market removed') !== undefined && route().page === 'm') location.hash = '#/';
    return;
  }
  if (a === 'void') { if (!confirm(`Void "${m.question}"? Open orders are cancelled, every position on it counts as $0 and it's hidden from everyone but admins.`)) return; action = 'reject'; $('#dlg-edit').close(); } // void is also a button in the edit dialog
  if (a === 'settle-yes') { action = 'settle'; value = 100; }
  if (a === 'settle-no') { action = 'settle'; value = 0; }
  if (a === 'settle') { // the market page's own box
    value = parsePrice(m, $('#a-settle').value);
    if (value == null) return toast('Enter the settlement value.', true);
  }
  if (action === 'settle' && !confirm(`Settle "${m.question}" ${isOpt(m) ? 'with result' : 'at'} ${m.kind === 'BINARY' ? (value ? 'YES' : 'NO') : fp(m, value)}?`)) return;
  await act('market.action', { marketId: m.id, action, value }, 'Done');
}
// The edit dialog: question, resolution criteria, category and tick.
function openEdit(m) {
  const d = $('#dlg-edit');
  d.dataset.mid = $('#e-void').dataset.mid = m.id;
  $('#e-q').value = m.question; $('#e-d').value = m.description || '';
  $('#e-series').innerHTML = seriesOptions(); $('#e-series').value = m.seriesId;
  $('#e-tick-row').hidden = isBin(m); $('#e-tick').value = num(m.tick / 100);
  $('#e-void').hidden = m.status === 'REJECTED' || m.status === 'PROPOSED';
  $('#e-close').value = closeToInput(m.closeAt); $('#e-maxpos').value = m.maxPos && m.maxPos !== POS_LIMIT ? m.maxPos : '';
  $('#edit-err').textContent = '';
  d.showModal(); $('#e-q').focus();
}
// The settle dialog: YES / NO for a Yes/No market, otherwise the result. Its
// buttons are the confirmation, so there is no second "are you sure".
function openSettle(m) {
  const d = $('#dlg-settle'), linked = S.markets.filter(o => o.of === m.id && o.status !== 'REJECTED').length;
  d.dataset.mid = m.id;
  $('#settle-q').textContent = m.question;
  $('#settle-value-row').hidden = isBin(m); $('#settle-value').value = ''; $('#settle-why').value = m.settleNote || '';
  $('#settle-note').textContent = [
    m.status === 'SETTLED' ? `Already settled (${settledText(m)}). This settles it again.` : '',
    isOpt(m) ? 'Enter the result the option pays off against, not the payoff.' : '',
    linked ? `This also settles the ${linked} market${linked === 1 ? '' : 's'} linked to it.` : '',
  ].filter(Boolean).join(' ');
  $('#settle-err').textContent = '';
  $('#settle-btns').innerHTML = `<button type="button" class="btn" data-close>Cancel</button>` + (isBin(m)
    ? `<button class="btn btn-red" value="no">Settle NO</button><button class="btn btn-green" value="yes">Settle YES</button>`
    : `<button class="btn btn-dark" value="value">Settle</button>`);
  d.showModal(); if (!isBin(m)) $('#settle-value').focus();
}

// ---------------------------------------------------------------- RFQ
// Ask one trader for a two-sided price on a market (or your own question), or
// send them your price; at your size and tick, open as long as you choose.
// They get a push notification; the other side can trade on the price. RFQ
// trades have their own positions, and their P&L is private, shown per person.
const rfqById = id => (S.me?.rfqs || []).find(q => q.id === id);
const rfqLabel = q => q.marketId ? (S.byId[q.marketId] ? esc(S.byId[q.marketId].question) : 'a market') : esc(q.question);
const rfqLink = q => { const id = q.tradeMarket || q.marketId; return id && S.byId[id] ? `<a class="qlink" href="#/m/${id}">${rfqLabel(q)}</a>` : rfqLabel(q); };
const RFQ_ST = { OPEN: 'Waiting for a price', QUOTED: 'Priced', DONE: 'Traded', EXPIRED: 'Expired', CANCELED: 'Cancelled', DECLINED: 'Passed' };
const quoterOf = q => q.offer ? q.from : q.to, takerOf = q => q.offer ? q.to : q.from;
function renderRFQ() {
  const v = $('#view');
  if (!S.me) return setHTML(v, `<div class="empty">Log in to request quotes.<br><br><button class="btn btn-dark" data-login>Log in</button></div>`);
  if (v._h !== 'rfq') {
    v._h = 'rfq';
    v.innerHTML = `<div class="page-h"><h1>RFQ</h1><span class="muted">Ask one trader for a price, or send them yours · separate, private P&amp;L</span></div>
      <div id="push-bar"></div>
      <div class="panel"><div class="tabs" style="margin:0 0 12px"><button class="tab" data-rfqmode="ask">Request a price</button><button class="tab" data-rfqmode="offer">Send a price</button></div>
        <form id="rfq-form" autocomplete="off">
        <div class="row2"><label><span id="q-to-l">Ask</span><span class="pick-wrap"><input id="q-to" placeholder="Search traders…" autocomplete="off"><div class="pick-list" hidden></div></span></label><label>Market<select id="q-mk"></select></label></div>
        <div class="row2" id="q-custom"><label>Your question<input id="q-q" maxlength="200" placeholder="e.g. Goals in the final"></label>
          <label>Type<select id="q-kind"><option value="NUMERIC">Number</option><option value="BINARY">Yes / No</option></select></label></div>
        <div class="row3"><label>Size<input id="q-qty" type="number" min="1" max="15" step="1" value="1"></label><label><span id="q-tick-l">Tick</span><input id="q-tick" inputmode="decimal"></label>
          <label>Open for<select id="q-mins"><option value="2">2 minutes</option><option value="5">5 minutes</option><option value="15">15 minutes</option><option value="60">1 hour</option><option value="240">4 hours</option><option value="1440">1 day</option></select></label></div>
        <div class="row2" id="q-prices"><label>Your bid<input id="q-bid" inputmode="decimal"></label><label>Your ask<input id="q-ask" inputmode="decimal"></label></div>
        <label>Message <span class="muted">(optional)</span><input id="q-msg" maxlength="200" placeholder="e.g. need a price before it starts"></label>
        <button class="btn btn-dark" type="submit" id="q-send">Send request</button></form></div>
      <div class="panel"><h3>Incoming</h3><div id="rfq-in"></div></div>
      <div class="panel"><h3>Sent</h3><div id="rfq-out"></div></div>`;
    syncRFQForm(true);
  }
  setHTML($('#push-bar'), pushBar());
  const offer = S.rfqMode === 'offer';
  document.querySelectorAll('[data-rfqmode]').forEach(b => b.classList.toggle('on', b.dataset.rfqmode === (offer ? 'offer' : 'ask')));
  $('#q-prices').hidden = !offer; $('#q-to-l').textContent = offer ? 'Send to' : 'Ask';
  $('#q-send').textContent = offer ? 'Send price' : 'Send request';
  const open = S.markets.filter(m => m.status === 'OPEN'), mk = $('#q-mk'), mkk = open.map(m => m.id).join();
  if (mk._k !== mkk) {
    const cur = S.rfqMid != null ? String(S.rfqMid) : mk.value;
    mk.innerHTML = `<option value="0">Your own question…</option>` + open.map(m => `<option value="${m.id}">${esc((seriesName(m.seriesId) ? seriesName(m.seriesId) + ' · ' : '') + m.question)}</option>`).join('');
    mk.value = open.some(m => String(m.id) === cur) ? cur : '0'; mk._k = mkk;
    if (S.rfqMid != null) { S.rfqMid = null; syncRFQForm(true); }
  }
  const qs = S.me.rfqs || [];
  keepInputs('#rfq-in', () => setHTML($('#rfq-in'), rfqList(qs.filter(q => q.to === S.me.id), true)));
  keepInputs('#rfq-out', () => setHTML($('#rfq-out'), rfqList(qs.filter(q => q.from === S.me.id), false)));
}
function syncRFQForm(reset) {
  const m = S.byId[+$('#q-mk').value], kind = m ? m.kind : $('#q-kind').value, u = kind === 'BINARY' ? ' (¢)' : '';
  $('#q-custom').hidden = !!m;
  $('#q-tick-l').textContent = kind === 'BINARY' ? 'Tick (¢)' : 'Tick ($)';
  $('#q-bid').placeholder = 'bid' + u; $('#q-ask').placeholder = 'ask' + u;
  if (reset || !$('#q-tick').value) $('#q-tick').value = m ? (m.kind === 'BINARY' ? m.tick : num(m.tick / 100)) : 1;
}
// Rebuilding a list would wipe half-typed prices; carry them over.
function keepInputs(sel, fn) {
  const vals = {}; document.querySelectorAll(sel + ' input[id]').forEach(i => { vals[i.id] = i.value; });
  const f = document.activeElement?.id; fn();
  for (const [id, val] of Object.entries(vals)) { const i = document.getElementById(id); if (i) i.value = val; }
  if (f && document.getElementById(f) && document.activeElement?.id !== f) document.getElementById(f).focus();
}
function rfqList(qs, incoming) {
  if (!qs.length) return `<div class="muted">${incoming ? 'Nothing yet.' : 'You haven\'t sent anything.'}</div>`;
  const me = S.me.id;
  return qs.map(q => {
    const live = q.status === 'OPEN' || q.status === 'QUOTED', unit = q.kind === 'BINARY' ? ' ¢' : '';
    const other = incoming ? esc(q.fromName) : esc(q.toName);
    const what = q.offer ? (incoming ? `<b>${other}</b> sent you a price` : `You sent <b>${other}</b> a price`) : (incoming ? `<b>${other}</b> asks you for a price` : `You asked <b>${other}</b>`);
    const head = `<div>${what} · ${rfqLink(q)} · size <b>${q.qty}</b> · tick ${fp(q, q.tick)}
      ${live ? ` · <span class="muted">⏱ <span data-ends="${q.expires}"></span></span>` : ` · <span class="muted">${RFQ_ST[q.status]}</span>`}</div>
      ${q.text ? `<div class="rfq-msg">“${esc(q.text)}”</div>` : ''}`;
    let body = '';
    if (q.status === 'DONE') {
      const iTook = takerOf(q) === me, iBought = (q.side === 'BUY') === iTook;
      body = `<div>${iBought ? 'You bought' : 'You sold'} ${q.qty} @ <b>${fp(q, q.price)}</b></div>`;
    } else if (live && quoterOf(q) === me) {
      body = `<div class="inline rfq-quote"><input id="rb-${q.id}" inputmode="decimal" placeholder="bid${unit}"><input id="ra-${q.id}" inputmode="decimal" placeholder="ask${unit}">
        <button class="btn btn-sm btn-dark" data-rfqquote="${q.id}">${q.status === 'QUOTED' ? 'Update price' : 'Send price'}</button>
        ${incoming ? `<button class="btn btn-sm" data-rfqpass="${q.id}">Pass</button>` : `<button class="btn btn-sm" data-rfqcancel="${q.id}">Cancel</button>`}</div>
        ${q.status === 'QUOTED' ? `<div class="muted">Your price: ${fp(q, q.bid)} / ${fp(q, q.ask)}. They can trade on it until it expires.</div>` : ''}`;
    } else if (live && q.status === 'QUOTED') {
      body = `<div class="inline"><button class="btn btn-sm btn-red" data-rfqtrade="${q.id}" data-side="SELL">Sell ${q.qty} @ ${fp(q, q.bid)}</button>
        <button class="btn btn-sm btn-green" data-rfqtrade="${q.id}" data-side="BUY">Buy ${q.qty} @ ${fp(q, q.ask)}</button>
        ${incoming ? `<button class="btn btn-sm" data-rfqpass="${q.id}">Pass</button>` : `<button class="btn btn-sm" data-rfqcancel="${q.id}">Cancel</button>`}</div>`;
    } else if (live) body = `<div class="inline"><span class="muted">Waiting for ${other}…</span><button class="btn btn-sm" data-rfqcancel="${q.id}">Cancel</button></div>`;
    return `<div class="rfq ${live ? 'live' : ''}">${head}${body}</div>`;
  }).join('');
}
// In-page alerts while TVP is open (push covers when it's closed): a toast,
// and the RFQ count in the nav.
function checkRFQs() {
  if (!S.me) return;
  const seen = S.rfqSeen || (S.rfqSeen = {}), first = !S.rfqInit, me = S.me.id; S.rfqInit = true;
  for (const q of S.me.rfqs || []) {
    const key = q.id + q.status + (q.bid ?? '') + '/' + (q.ask ?? '');
    if (seen[q.id] === key) continue;
    seen[q.id] = key;
    if (first && !(q.to === me && (q.status === 'OPEN' || q.status === 'QUOTED'))) continue;
    const other = q.from === me ? q.toName : q.fromName, what = q.marketId ? S.byId[q.marketId]?.question || 'a market' : q.question;
    let msg = '';
    if (q.to === me && q.status === 'OPEN') msg = `📨 ${q.fromName} wants a price: ${what} (size ${q.qty})`;
    else if (takerOf(q) === me && q.status === 'QUOTED') msg = `💬 ${other} ${q.offer ? 'sent you a price' : 'quotes'} ${fp(q, q.bid)} / ${fp(q, q.ask)} on ${what}`;
    else if (q.from === me && q.status === 'DECLINED') msg = `${q.toName} passed on ${what}`;
    else if (quoterOf(q) === me && q.status === 'DONE') msg = `✅ ${other} ${q.side === 'BUY' ? 'bought' : 'sold'} ${q.qty} @ ${fp(q, q.price)} on your price`;
    if (!msg) continue;
    const t = document.createElement('div');
    t.className = 'toast ping'; t.textContent = msg;
    t.onclick = () => { location.hash = '#/rfq'; t.remove(); };
    $('#toasts').append(t); setTimeout(() => t.remove(), 10000);
    if (!S.pushOn && document.hidden && window.Notification?.permission === 'granted') {
      const n = new Notification('TVP', { body: msg, tag: 'rfq' + q.id });
      n.onclick = () => { window.focus(); location.hash = '#/rfq'; n.close(); };
    }
  }
}
// Web Push: the service worker shows RFQ notifications even when TVP is closed.
// On iPhone it only works from the home-screen app (Share → Add to Home Screen).
const pushOK = () => 'serviceWorker' in navigator && 'PushManager' in window && window.Notification;
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent), standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
function pushBar() {
  if (S.pushOn) return '';
  if (!pushOK()) return ios && !standalone ? `<div class="mock-bar">📲 <b>Get RFQ notifications on iPhone:</b> tap Share → <b>Add to Home Screen</b>, open TVP from there, then turn notifications on here.</div>`
    : `<div class="mock-bar">This browser can't show notifications; keep TVP open to see RFQs.</div>`;
  if (Notification.permission === 'denied') return `<div class="mock-bar">Notifications are blocked for this site. Allow them in your browser's site settings to get RFQs when TVP is closed.</div>`;
  return `<div class="login-bar">🔔 Turn on notifications so you hear about new markets and RFQs even when TVP is closed.<button class="btn btn-dark btn-sm" data-pushon>Turn on</button></div>`;
}
// Once logged in, explain notifications and offer to turn them on (again 12h after "Not now").
function maybeAskPush() {
  if (!S.me || S.me.admin || S.pushOn || S.pushAsked || document.querySelector('dialog[open]')) return;
  const iosTip = ios && !standalone;
  if (!iosTip && (!pushOK() || Notification.permission !== 'default')) return;
  if (Date.now() - (+localStorage.pushLater || 0) < 12 * 3600e3) return;
  S.pushAsked = true;
  $('#push-ios').hidden = !iosTip; $('#push-yes').textContent = iosTip ? 'OK' : 'Turn on';
  $('#dlg-push').showModal();
}
async function enablePush(ask) {
  if (!S.me || !pushOK() || S.pushBusy) return;
  if (!ask && Notification.permission !== 'granted') return;
  S.pushBusy = true;
  try {
    if (ask && (await Notification.requestPermission()) !== 'granted') throw new Error('Notifications weren\'t allowed.');
    const reg = await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const r = await fetch(API + '/api/push/key').then(r => r.json());
      if (!r.ok) throw new Error(r.error);
      const raw = atob(r.data.replace(/-/g, '+').replace(/_/g, '/')), key = Uint8Array.from(raw, c => c.charCodeAt(0));
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    }
    const j = sub.toJSON();
    await cmd('push.sub', { sub: { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth } });
    S.pushOn = true;
    if (ask) toast('Notifications on');
  } catch (e) { if (ask) toast(e.message || 'Could not turn on notifications.', true); }
  S.pushBusy = false; render();
}
// Your RFQ P&L against each person you've traded with (private: only you see it).
function rfqPeople() {
  const by = {};
  for (const t of S.me?.rfqTrades || []) {
    const m = S.byId[t.marketId], r = by[t.with] || (by[t.with] = { name: t.with, n: 0, pnl: 0, ts: [] });
    const pnl = !m || m.status === 'REJECTED' ? 0 : t.qty * (t.side === 'BUY' ? mark(m) - t.price : t.price - mark(m));
    r.n++; r.pnl += pnl; r.ts.push({ ...t, m, pnl });
  }
  return Object.values(by).sort((a, b) => b.pnl - a.pnl);
}
function rfqPanel() {
  const ps = rfqPeople();
  if (!ps.length) return '';
  const total = ps.reduce((a, p) => a + p.pnl, 0);
  return `<div class="panel"><h3>RFQ P&amp;L by person <span class="muted" style="font-size:13px;font-weight:480">private · ${signed(total)} total · not in your main P&amp;L</span></h3>
    ${ps.map(p => `<details class="rfq-person"><summary><span>${who(p.name)} <span class="muted">· ${p.n} trade${p.n === 1 ? '' : 's'}</span></span><b>${signed(p.pnl)}</b></summary>
      <table class="trades">${p.ts.map(t => `<tr><td class="muted">${clock(t.time)}</td><td>${t.m ? `<a class="qlink" href="#/m/${t.m.id}">${tapeLabel(t.m)}</a>` : '?'}</td>
        <td class="${t.side === 'BUY' ? 'side-b' : 'side-s'}">${sideTxt(t.m, t.side, true)}</td><td class="r">${t.m ? fp(t.m, sidePx(t.m, t.side, t.price)) : t.price}</td><td class="r">${t.qty}</td><td class="r">${signed(t.pnl)}</td></tr>`).join('')}</table></details>`).join('')}</div>`;
}

// ---------------------------------------------------------------- portfolio & leaderboard
function renderPortfolio() {
  const v = $('#view');
  if (!S.me) return setHTML(v, `<div class="empty">Log in to see your portfolio.<br><br><button class="btn btn-dark" data-login>Log in</button></div>`);
  const ps = S.me.positions, total = ps.reduce((a, p) => a + pnlOf(p), 0);
  const open = ps.filter(p => p.qty !== 0);
  const rank = S.lb.find(r => r.name === S.me.name);
  setHTML(v, `<div class="page-h"><h1>Portfolio</h1></div>
    <div class="kpis"><div class="kpi"><div class="k">Total P&amp;L</div><div class="v">${signed(total)}</div></div>
      <div class="kpi"><div class="k">Open positions</div><div class="v">${open.length}</div></div>
      <div class="kpi"><div class="k">Open orders</div><div class="v">${S.me.orders.length}</div></div>
      <div class="kpi"><div class="k">Rank</div><div class="v">${rank?.rank ? '#' + rank.rank : '—'}</div></div></div>
    ${S.me.admin ? '' : `<div class="panel"><h3>Privacy</h3><label style="display:inline-flex;gap:8px;align-items:center;cursor:pointer"><input type="checkbox" data-anon ${S.me.anon ? 'checked' : ''}> <b>Anonymous</b></label>
      <div class="muted" style="margin-top:6px">${S.me.anon ? `Others see you as <b>${esc(S.me.name)}</b> in trades, holders and chat. You're on the leaderboard under that alias, and your portfolio page is hidden. Untick to show your name again.`
        : `Hide your name everywhere (trades, holders, chat) behind a random alias. The leaderboard shows the alias too. You can switch back any time.`}</div></div>`}
    <div class="panel"><h3>Positions</h3>${ps.length ? positionsTable(ps) : `<div class="muted">No trades yet. <a class="qlink" href="#/">Find a market</a></div>`}</div>
    ${rfqPanel()}
    ${payoffs()}
    <div class="panel"><h3>Open orders ${S.me.orders.length ? `<button class="link-btn" data-cancelall="0">Cancel all</button>` : ''}</h3>${S.me.orders.length ? `<table><tr><th>Market</th><th>Side</th><th class="r">Price</th><th class="r">Left</th><th>Expires</th><th></th></tr>
      ${S.me.orders.map(o => { const m = S.byId[o.marketId]; if (!m) return ''; return `<tr><td><a class="qlink" href="#/m/${m.id}">${esc(m.question)}</a></td>
        <td class="${o.side === 'BUY' ? 'side-b' : 'side-s'}">${isBin(m) ? 'Buy ' + sideTxt(m, o.side) : sideTxt(m, o.side)}${o.auctionOnly ? ' <span class="pill">auction</span>' : ''}</td><td class="r">${fp(m, sidePx(m, o.side, o.price))}</td>
        <td class="r">${o.remaining}/${o.qty}</td><td class="muted">${o.expires ? clock(o.expires) : 'GTC'}</td><td class="r"><button class="link-btn" data-cancel="${o.id}">Cancel</button></td></tr>`; }).join('')}</table>`
      : `<div class="muted">None.</div>`}</div>
    ${S.me.admin ? '' : tradesPanel(S.me.id)}`);
}
// Positions, Polymarket style: on Yes/No markets a long position is Yes shares
// and a short one No shares, priced in that outcome's terms.
function positionsTable(ps) {
  const rows = ps.map(p => { const m = S.byId[p.marketId]; if (!m) return '';
    const bin = isBin(m), no = bin && p.qty < 0, n = bin ? Math.abs(p.qty) : p.qty, mk = mark(m);
    const avg = !p.qty ? null : no ? 100 - p.avg : p.avg, cur = no ? 100 - mk : mk;
    const chip = !p.qty ? '<span class="oc flat">Closed</span>' : bin ? `<span class="oc ${no ? 'no' : 'yes'}">${no ? 'No' : 'Yes'} ${n}</span>` : `<span class="oc ${p.qty > 0 ? 'yes' : 'no'}">${p.qty > 0 ? 'Long' : 'Short'} ${Math.abs(p.qty)}</span>`;
    return `<tr><td><a class="pos-m" href="#/m/${m.id}">${icon(m)}<span><b>${tapeLabel(m)}</b><span class="muted">${STATUS[m.status]}${m.status === 'SETTLED' ? ' · ' + (bin ? (m.settle ? 'Yes' : 'No') : fp(m, m.settle)) : ''}</span></span></a></td>
      <td>${chip}</td><td class="r">${avg == null ? '—' : fp(m, Math.round(avg))}</td><td class="r">${fp(m, Math.round(cur))}</td>
      <td class="r">${p.qty ? money(n * cur) : '—'}</td><td class="r"><b>${signed(pnlOf(p))}</b></td></tr>`; }).join('');
  return `<table class="pos-t"><tr><th>Market</th><th>Holding</th><th class="r">Avg</th><th class="r">Now</th><th class="r">Value</th><th class="r">P&amp;L</th></tr>${rows}</table>`;
}
// A trader's fills come from GET /api/trader/:id, refetched whenever their
// trade count on the leaderboard changes.
async function loadTrader(id) {
  const c = S.tr[id] || (S.tr[id] = {});
  const n = S.lb.find(r => r.id === id)?.trades;
  if (c.busy || (c.d && c.n === n)) return c.d;
  c.busy = true;
  try {
    const r = await fetch(API + '/api/trader/' + id, { headers: tok ? { Authorization: 'Bearer ' + tok } : {} });
    const j = await r.json();
    c.d = j.ok ? j.data : null; c.err = j.ok ? '' : j.error; c.n = n;
  } catch { c.err = 'Could not load.'; c.n = n; }
  c.busy = false; render();
  return c.d;
}
function tradesPanel(id) {
  loadTrader(id);
  const c = S.tr[id] || {}, ts = c.d?.trades;
  const tm = !phone();
  return `<div class="panel"><h3>Trades${ts?.length ? ` <span class="muted" style="font-size:13px;font-weight:480">${ts.length}</span>` : ''}</h3>${!ts ? `<div class="muted">${c.err ? esc(c.err) : 'Loading…'}</div>` : ts.length ? `<table class="trades">
      <tr>${tm ? '<th>Time</th>' : ''}<th>Market</th><th>Side</th><th class="r">Price</th><th class="r">Qty</th><th>With</th></tr>
      ${ts.map(t => { const m = S.byId[t.marketId]; if (!m) return ''; return `<tr>${tm ? `<td class="muted">${clock(t.time)}</td>` : ''}<td><a class="qlink" href="#/m/${m.id}">${tapeLabel(m)}</a></td>
        <td class="${t.side === 'BUY' ? 'side-b' : 'side-s'}">${isBin(m) ? 'Bought ' + sideTxt(m, t.side) : sideTxt(m, t.side, true)}</td><td class="r">${fp(m, sidePx(m, t.side, t.price))}</td><td class="r">${t.qty}</td>
        <td class="who">${who(t.with)}${t.rfq ? ' <span class="pill">RFQ</span>' : t.taker ? '' : ' <span class="muted" title="Their order was resting; the other side crossed">· passive</span>'}</td></tr>`; }).join('')}</table>`
      : `<div class="muted">No trades yet.</div>`}</div>`;
}
function renderTrader(id) {
  const v = $('#view');
  if (S.me && id === S.me.id) { location.hash = '#/portfolio'; return; }
  const row = S.lb.find(r => r.id === id), d = (loadTrader(id), S.tr[id]?.d);
  if (!row && !d) return setHTML(v, `<div class="empty">${S.tr[id]?.err ? esc(S.tr[id].err) : 'Loading…'}</div>`);
  const name = row?.name || d.name, ps = (d?.positions || []).filter(p => S.byId[p.marketId]);
  setHTML(v, `<div class="page-h"><h1>${esc(name)}</h1><a class="muted" href="#/leaderboard">← Leaderboard</a></div>
    <div class="kpis"><div class="kpi"><div class="k">Total P&amp;L</div><div class="v">${signed(row ? row.pnl : ps.reduce((a, p) => a + pnlOf(p), 0))}</div></div>
      <div class="kpi"><div class="k">Rank</div><div class="v">${row ? '#' + row.rank : '—'}</div></div>
      <div class="kpi"><div class="k">Trades</div><div class="v">${row ? row.trades : '—'}</div></div>
      <div class="kpi"><div class="k">Volume</div><div class="v">${row ? row.volume || 0 : '—'}</div></div></div>
    <div class="panel"><h3>Positions</h3>${!d ? '<div class="muted">Loading…</div>' : ps.length ? positionsTable(ps) : '<div class="muted">None.</div>'}</div>
    ${tradesPanel(id)}`);
}
// Payoff diagrams: for each unsettled count market (e.g. Number of questions), your
// P&L at settlement as a function of the count, summed over it and every market
// linked to it (over/under, call, put). Positions only, not open orders.
function payoffAt(m, v) {
  if (m.kind === 'BINARY') return v > (m.over || 0) ? 100 : 0;
  if (m.kind === 'CALL') return Math.max(v - m.strike, 0);
  if (m.kind === 'PUT') return Math.max(m.strike - v, 0);
  if (m.kind === 'STRADDLE') return Math.abs(v - m.strike);
  return v;
}
function payoffs() {
  const ps = S.me.positions, out = [];
  for (const b of S.markets) {
    if (b.kind !== 'NUMERIC' || b.settle != null || b.status === 'PROPOSED' || b.status === 'REJECTED') continue;
    const ms = [b, ...S.markets.filter(d => d.of === b.id)], ids = new Set(ms.map(m => m.id));
    const mine = ps.filter(p => ids.has(p.marketId) && (p.qty || p.cash));
    if (!mine.some(p => p.qty)) continue;
    out.push(payoffChart(b, ms, mine));
  }
  return out.join('');
}
function payoffChart(b, ms, mine) {
  const by = Object.fromEntries(ms.map(m => [m.id, m])), unit = 100; // a count of n settles at n·100
  const pnl = n => mine.reduce((a, p) => a + p.cash + p.qty * payoffAt(by[p.marketId], n * unit), 0);
  const marks = ms.flatMap(m => [m.strike, m.kind === 'BINARY' ? m.over : 0]).filter(Boolean).map(v => v / unit);
  // Counts start at 0; an options chain (say an exam average) zooms in on its strikes.
  let n0 = 0, nMax = Math.max(20, Math.ceil(Math.max(...marks, mark(b) / unit, 0) * 1.5 / 10) * 10);
  if (b.chain && marks.length) {
    const a = Math.min(...marks), z = Math.max(...marks), sp = Math.max(10, z - a);
    n0 = Math.max(0, Math.floor((a - sp) / 5) * 5); nMax = Math.ceil((z + sp) / 5) * 5;
  }
  const span = nMax - n0, ns = Array.from({ length: span + 1 }, (_, i) => n0 + i), vs = ns.map(pnl);
  let lo = Math.min(0, ...vs), hi = Math.max(0, ...vs);
  const pad = (hi - lo || 100) * 0.1; lo -= pad; hi += pad;
  const W = phone() ? 400 : 760, H = phone() ? 220 : 240, P = { l: 8, r: 58, t: 10, b: 22 };
  const x = n => P.l + (n - n0) / span * (W - P.l - P.r), y = v => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  // Steps: the count is a whole number, so P&L only changes at each integer.
  let d = '';
  ns.forEach((n, i) => { d += i ? `H${x(n).toFixed(1)}V${y(vs[i]).toFixed(1)}` : `M${x(n).toFixed(1)},${y(vs[i]).toFixed(1)}`; });
  d += `H${x(nMax).toFixed(1)}`;
  const y0 = y(0).toFixed(1), area = `${d}V${y0}H${x(n0).toFixed(1)}Z`, id = 'pf' + b.id;
  const fmt = v => (Math.round(v) > 0 ? "+" : "") + money(Math.round(v));
  const grid = [lo + pad, 0, hi - pad].filter((v, i, a) => a.findIndex(w => Math.abs(w - v) < (hi - lo) * 0.08) === i).map(v =>
    `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="${v === 0 ? 'var(--grid-zero)' : 'var(--grid)'}"/><text x="${W - P.r + 6}" y="${(y(v) + 4).toFixed(1)}" font-size="11" fill="#9aa3af">${fmt(v)}</text>`).join('');
  const step = span <= 40 ? 5 : 10;
  const xt = ns.filter(n => n % step === 0).map(n => `<text x="${x(n).toFixed(1)}" y="${H - 5}" font-size="11" fill="#9aa3af" text-anchor="middle">${n}</text>`).join('');
  const now = mark(b) / unit, nowL = b.bid != null || b.last != null
    ? `<line x1="${x(now).toFixed(1)}" x2="${x(now).toFixed(1)}" y1="${P.t}" y2="${H - P.b}" stroke="#9aa3af" stroke-dasharray="3 3"/><text x="${(x(now) + 4).toFixed(1)}" y="${P.t + 10}" font-size="11" fill="#6b7280">market ${num(now)}</text>` : '';
  const hits = ns.map((n, i) => `<rect x="${(x(n) - (W - P.l - P.r) / span / 2).toFixed(1)}" y="${P.t}" width="${((W - P.l - P.r) / span).toFixed(1)}" height="${H - P.t - P.b}" fill="transparent"><title>${n}: ${fmt(vs[i])}</title></rect>`).join('');
  const lead = esc(b.question.replace(/^Number of /i, '')).toLowerCase();
  const title = b.chain ? esc(b.question) : esc(seriesName(b.seriesId) || b.question), byWhat = b.chain ? 'the result' : `${lead} count`;
  return `<div class="panel"><h3>Payoff · ${title} <span class="muted" style="font-size:13px;font-weight:480">P&amp;L at settlement by ${byWhat}</span></h3>
    <svg class="chart" viewBox="0 0 ${W} ${H}"><defs><clipPath id="${id}u"><rect x="0" y="0" width="${W}" height="${y0}"/></clipPath><clipPath id="${id}d"><rect x="0" y="${y0}" width="${W}" height="${H}"/></clipPath></defs>
    ${grid}<path d="${area}" fill="var(--green)" fill-opacity=".1" clip-path="url(#${id}u)"/><path d="${area}" fill="var(--red)" fill-opacity=".1" clip-path="url(#${id}d)"/>
    <path d="${d}" fill="none" stroke="var(--blue)" stroke-width="2" stroke-linejoin="round"/>${nowL}${xt}${hits}</svg>
    <div class="muted" style="font-size:12px;margin-top:4px">Counts ${b.chain ? `your positions in this result and its ${ms.length - 1} options` : ms.map(m => `<a class="qlink" href="#/m/${m.id}">${esc(m.question)}</a>`).join(', ')}. Your positions only, not open orders. Hover for exact values.</div></div>`;
}
// Global tape: every market's recent trades merged, newest first.
function tapeLabel(m) {
  const ser = seriesName(m.seriesId);
  return (ser ? `<span class="muted">${esc(ser)} · </span>` : '') + (m.word ? `Says “${esc(m.word)}”` : esc(m.question));
}
// Tape stats come from each market's chart data (its last 500 trades), so
// they stay right even when one market has more trades than the tape keeps.
function tapeStats() {
  const t = now(), win = ms => {
    let vol = 0, n = 0, val = 0; const by = {};
    for (const d of Object.values(S.details)) if (S.byId[d.id]) for (const [at, p, q] of d.chart || []) if (at > t - ms) { vol += q; n++; val += p * q; by[d.id] = (by[d.id] || 0) + q; }
    const top = Object.entries(by).sort((a, b) => b[1] - a[1])[0];
    return { vol, n, val, top: top && S.byId[top[0]] };
  };
  const m10 = win(10 * 60e3), h1 = win(60 * 60e3);
  const ppl = new Set(Object.values(S.details).flatMap(d => (d.trades || []).filter(x => new Date(x.time) > t - 60 * 60e3).flatMap(x => [x.buyer, x.seller])));
  const total = S.markets.reduce((a, m) => a + (m.status === 'REJECTED' ? 0 : m.volume), 0);
  const st = (k, v) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div></div>`;
  return `<div class="stats">${st('Volume · 10 min', `${m10.vol} <small class="muted">${m10.n} trade${m10.n === 1 ? '' : 's'}</small>`)}
    ${st('Volume · 1 hour', `${h1.vol} <small class="muted">${h1.n} trade${h1.n === 1 ? '' : 's'}</small>`)}
    ${st('Value · 1 hour', money(h1.val))}${st('Traders · 1 hour', ppl.size)}${st('Volume · all time', kfmt(total))}
    ${st('Most active · 1 hour', h1.top ? `<a class="qlink" href="#/m/${h1.top.id}">${h1.top.word ? `“${esc(h1.top.word)}”` : esc(h1.top.question)}</a>` : '—')}</div>`;
}
// ---------------------------------------------------------------- desk
// Desk: every live order book of one category side by side, each with a small
// ticket (click a level to copy its price) and 1-lot hit/lift buttons.
function deskBook(m, d) {
  const asks = (d.asks || []).slice(0, 6), bids = (d.bids || []).slice(0, 6);
  if (!asks.length && !bids.length) return `<div class="book-empty">No orders yet.</div>`;
  const maxQ = Math.max(1, ...asks.map(l => l.qty), ...bids.map(l => l.qty));
  const mine = (side, price) => S.me ? S.me.orders.filter(o => o.marketId === m.id && o.side === side && o.price === price).reduce((a, o) => a + o.remaining, 0) : 0;
  const row = (l, cls) => { const side = cls === 'bid' ? 'BUY' : 'SELL', q = mine(side, l.price);
    return `<tr class="${cls}${q ? ' my' : ''}" data-dprice="${l.price}" data-mid="${m.id}"><td class="p">${fp(m, l.price)}</td><td class="r">${l.qty}<span class="bar" style="width:${l.qty / maxQ * 100}%"></span></td>
      <td class="r you">${q ? `${q} <button class="x-btn" title="Cancel yours at ${fp(m, l.price)}" data-dcx="${l.price}" data-dcxside="${side}" data-mid="${m.id}">✕</button>` : ''}</td></tr>`; };
  const spread = bids.length && asks.length ? `Spread ${fp(m, asks[0].price - bids[0].price)}` : '&nbsp;';
  return `<table class="book"><tr><th>Price</th><th class="r">Qty</th><th class="r">You</th></tr>${asks.slice().reverse().map(l => row(l, 'ask')).join('')}
    <tr class="mid"><td colspan="3">${spread}</td></tr>${bids.map(l => row(l, 'bid')).join('')}</table>`;
}
function renderDesk(sid) {
  const v = $('#view'), live = m => m.status === 'OPEN' && !m.word;
  const ser = S.series.filter(s => S.markets.some(m => m.seriesId === s.id && live(m)));
  if (!ser.some(s => s.id === sid)) sid = ser.some(s => s.id === S.deskSid) ? S.deskSid : ser[0]?.id;
  S.deskSid = sid;
  const ms = S.markets.filter(m => m.seriesId === sid && live(m)).sort((a, b) => (b.counted ? 1 : 0) - (a.counted ? 1 : 0) || a.id - b.id);
  const key = 'desk' + sid + ':' + ms.map(m => m.id).join();
  if (v._h !== key) {
    v._h = key;
    v.innerHTML = `<div class="page-h"><h1>Multiview</h1><div class="tabs" style="margin:0" id="desk-tabs"></div></div><div id="desk-login"></div>
      <div class="desk">${ms.map(m => `<div class="panel desk-col"><div id="dh-${m.id}"></div><div class="quick" id="dk-${m.id}"></div><div id="db-${m.id}"></div>
        <form class="desk-t" data-dform="${m.id}" autocomplete="off"><input id="dp-${m.id}" inputmode="decimal" placeholder="Price${m.kind === 'BINARY' ? ' (¢)' : ''}"><input id="dq-${m.id}" type="number" min="1" max="15" value="1" title="Quantity">
          <button class="btn btn-green btn-sm" value="BUY">Buy</button><button class="btn btn-red btn-sm" value="SELL">Sell</button></form>
        <div class="desk-foot" id="df-${m.id}"></div></div>`).join('') || `<div class="empty">No live markets right now.</div>`}</div>
      ${ms.length ? `<div class="panel"><h3>Recent trades</h3><div id="desk-tape"></div></div>` : ''}`;
  }
  setHTML($('#desk-tabs'), ser.map(s => `<button class="tab ${s.id === sid ? 'on' : ''}" data-desk="${s.id}">${esc(s.name)}</button>`).join(''));
  setHTML($('#desk-login'), S.me ? '' : `<div class="login-bar">Log in to trade.<button class="btn btn-dark btn-sm" data-login>Log in</button></div>`);
  for (const m of ms) {
    const d = S.details[m.id] || {}, cnt = counterOf(m), p = S.me?.positions.find(x => x.marketId === m.id);
    const sub = [cnt ? `<span class="live-count">● ${cnt.count} so far</span>` : '', kindShort(m), `${kfmt(m.volume)} traded`, m.last != null ? `last ${fp(m, m.last)}` : ''].filter(Boolean).join(' · ');
    setHTML($('#dh-' + m.id), `<a class="qlink desk-q" href="#/m/${m.id}">${esc(m.question)}</a><div class="sub">${sub}</div>
      ${S.me ? `<div class="desk-pos">${p?.qty ? `${p.qty > 0 ? 'Long' : 'Short'} <b>${Math.abs(p.qty)}</b> @ ${fp(m, Math.round(p.avg))}` : 'Flat'}${p ? ` · P&amp;L ${signed(pnlOf(p))}` : ''}</div>` : ''}`);
    setHTML($('#dk-' + m.id), `<button class="qbtn sell" data-dquick="SELL" data-mid="${m.id}" ${m.bid == null ? 'disabled' : ''}>Sell 1<b>${fp(m, m.bid)}</b></button>
      <button class="qbtn buy" data-dquick="BUY" data-mid="${m.id}" ${m.ask == null ? 'disabled' : ''}>Buy 1<b>${fp(m, m.ask)}</b></button>`);
    setHTML($('#db-' + m.id), deskBook(m, d));
    const n = S.me ? S.me.orders.filter(o => o.marketId === m.id).length : 0;
    setHTML($('#df-' + m.id), n ? `<button class="link-btn" data-cancelall="${m.id}">Cancel my ${n} order${n === 1 ? '' : 's'}</button>` : '');
  }
  const tr = ms.flatMap(m => mergeFills((S.details[m.id]?.trades || []).map(t => ({ ...t, m })))).sort((a, b) => new Date(b.time) - new Date(a.time)).slice(0, 20);
  setHTML($('#desk-tape'), tr.length ? `<table class="trades tape"><tr><th>Time</th><th>Market</th><th class="r">Price</th><th class="r">Qty</th><th>Buyer</th><th>Seller</th></tr>
    ${tr.map(t => `<tr class="${S.me && (t.buyer === S.me.name || t.seller === S.me.name) ? 'my' : ''}"><td class="muted">${clock(t.time)}</td><td><a class="qlink" href="#/m/${t.m.id}">${esc(t.m.question)}</a></td>
      <td class="r ${t.aggressor === 'BUY' ? 'pos' : t.aggressor === 'SELL' ? 'neg' : ''}">${fp(t.m, t.price)}</td><td class="r">${t.qty}</td><td class="who">${who(t.buyer)}</td><td class="who">${who(t.seller)}</td></tr>`).join('')}</table>`
    : `<div class="muted">No trades yet.</div>`);
}
function renderTape() {
  const mine = !!S.tapeMine && !!S.me;
  const all = Object.values(S.details).flatMap(d => S.byId[d.id] ? mergeFills(d.trades.map(t => ({ ...t, m: S.byId[d.id] }))) : [])
    .filter(t => !mine || t.buyer === S.me.name || t.seller === S.me.name)
    .sort((a, b) => new Date(b.time) - new Date(a.time)).slice(0, 200);
  const tm = !phone();
  setHTML($('#view'), `<div class="page-h"><h1>Trades</h1><div class="tabs" style="margin:0"><button class="tab ${mine ? '' : 'on'}" data-tape="all">All markets</button>${S.me ? `<button class="tab ${mine ? 'on' : ''}" data-tape="mine">Mine</button>` : ''}</div></div>
    <div class="panel tape-stats">${tapeStats()}</div><div class="panel">${all.length ? `<table class="trades tape"><colgroup>${tm ? '<col class="c-t">' : ''}<col><col class="c-p"><col class="c-q"><col class="c-n"><col class="c-n"></colgroup>
      <tr>${tm ? '<th>Time</th>' : ''}<th>Market</th><th class="r">Price</th><th class="r">Qty</th><th>Buyer</th><th>Seller</th></tr>
      ${all.map(t => `<tr class="${S.me && (t.buyer === S.me.name || t.seller === S.me.name) ? 'my' : ''}">${tm ? `<td class="muted">${clock(t.time)}</td>` : ''}<td class="mk"><a class="qlink" href="#/m/${t.m.id}">${tapeLabel(t.m)}</a></td>
        <td class="r ${t.aggressor === 'BUY' ? 'pos' : t.aggressor === 'SELL' ? 'neg' : ''}">${fp(t.m, t.price)}</td><td class="r">${t.qty}</td><td class="who">${who(t.buyer)}</td><td class="who">${who(t.seller)}</td></tr>`).join('')}</table>`
      : `<div class="muted">No trades yet.</div>`}</div>`);
}
// A round badge with someone's initials.
const avatar = name => { const w = String(name).split(/[_\s]+/).filter(Boolean), h = [...String(name)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
  return `<span class="av" style="--h:${h}">${esc(((w[0]?.[0] || '?') + (w[1]?.[0] || '')).toUpperCase())}</span>`; };
function renderLeaderboard() {
  const rows = S.lb.filter(r => !r.idle); // people who have only signed up are left off
  const nameOf = r => r.anon ? `<span class="muted" title="Anonymous">${esc(r.name)}</span>` : `<a class="qlink" href="#/u/${r.id}">${esc(r.name)}</a>`;
  const top = rows.slice(0, 3);
  setHTML($('#view'), `<div class="page-h"><h1>Leaderboard</h1><span class="muted">P&amp;L marked to market, all markets</span></div>
    ${S.me ? '' : `<div class="login-bar">Log in to trade and get on the board.<button class="btn btn-dark btn-sm" data-login>Log in</button></div>`}
    ${top.length ? `<div class="podium">${top.map((r, i) => `<div class="pod p${i + 1}${r.name === S.me?.name ? ' me' : ''}"><span class="medal">${['🥇', '🥈', '🥉'][i]}</span>${avatar(r.name)}<div class="pod-n">${nameOf(r)}</div><div class="pod-v">${signed(r.pnl)}</div><div class="muted">${r.trades} trade${r.trades === 1 ? '' : 's'} · ${r.volume || 0} vol</div></div>`).join('')}</div>` : ''}
    <div class="panel">${rows.length ? `<table class="lb"><tr><th>#</th><th>Trader</th><th class="r">Trades</th><th class="r">Volume</th><th class="r">Realized</th><th class="r">Unrealized</th><th class="r">P&amp;L</th></tr>
      ${rows.map(r => `<tr class="${r.name === S.me?.name ? 'me' : ''}"><td class="rk">${r.rank}</td><td><span class="lb-n">${avatar(r.name)}${nameOf(r)}${r.bot ? ' <span class="muted" title="Trades from code. Traders don\'t see this row.">(bot)</span>' : ''}</span></td><td class="r">${r.trades}</td><td class="r">${r.volume || 0}</td><td class="r">${signed(r.realized || 0)}</td><td class="r">${signed(r.unrealized || 0)}</td><td class="r"><b>${signed(r.pnl)}</b></td></tr>`).join('')}</table>`
      : `<div class="muted">Nobody has traded yet. Make a trade to get on the board.</div>`}</div>`);
}

// ---------------------------------------------------------------- bots page
// Traders only see the Bots page while the host has bot trading on; the host always does.
const botsVisible = () => !!S.me?.admin || !!S.settings.botsOn;
function renderBots() {
  const base = esc(API || location.origin), botsOn = S.settings.botsOn;
  setHTML($('#view'), `<div class="page-h"><h1>Bots</h1><span class="muted">Trade from code with the same account</span></div>
    <div class="bots-status ${botsOn ? 'on' : ''}">${botsOn ? 'Bot trading is <b>on</b>: orders from code are accepted.'
      : 'Bot trading is <b>off</b>: traders can\'t see this page, and orders from code are refused. Turn it on from the Admin page.'}</div>
    <p class="muted">An account that places an order from code counts as a bot from then on: it is left off the leaderboard traders see.</p>
    <div class="panel bots"><h3>Connect</h3>
      <p>Log in: <code>POST ${base}/api/login</code> with <code>{"name","pin"}</code>. Send the returned <code>data.token</code> as <code>Authorization: Bearer …</code>.</p>
      <p>Stream (Server-Sent Events): <code>GET ${base}/api/stream?bot=1&amp;t=TOKEN</code>. You get a <code>snapshot</code>, then <code>book</code>, <code>trades</code>, <code>fills</code> (yours), <code>me</code> (your orders and positions) and <code>markets</code>.</p>
      <p>Missed fills after a reconnect: <code>GET /api/fills?since=SEQ</code>, where SEQ is the last <code>seq</code> you saw.</p></div>
    <div class="panel bots"><h3>Commands</h3><p><code>POST /api/cmd</code> with JSON. Prices are integers: cents for Yes/No, value × 100 otherwise.</p>
      <pre>{"op":"order","marketId":1,"side":"BUY","price":42,"qty":1,
 "clientId":"a1","tif":"IOC","postOnly":false}
{"op":"replace","orderId":9,"price":43,"qty":1}
{"op":"quote","marketId":1,"bid":43,"bidQty":5,"ask":47,"askQty":3}
{"op":"quote","marketId":1,"theo":45,"spread":4,"qty":1}
{"op":"cancel","orderId":9}
{"op":"cancelAll","marketId":1}</pre>
      <p class="muted">A quote pulls your other orders in that market first unless you add <code>"keep":true</code>. The second form centres the quote on <code>theo</code>, same size each side.</p>
      <p class="muted">Replacing an order at the same price with a smaller size keeps its queue spot. If a replace is refused, the old order stays.</p></div>
    <div class="panel bots"><h3>Limits</h3><ul>
      <li>60 new orders a minute (cancels and same-price size cuts are free)</li>
      <li>15 requests a second, bursts of 30</li>
      <li>±15 position per market by default (the host can set another limit per market; it's <code>maxPos</code> in the market list), counting open orders; 200 open orders</li></ul>
      <p class="muted">Be nice: no spamming the book or off-market orders.</p></div>`);
}

// ---------------------------------------------------------------- admin page
function renderAdmin() {
  const v = $('#view');
  if (!S.me?.admin) return setHTML(v, `<div class="empty">Admins only. Log in as <b>admin</b>.<br><br>${S.me ? '' : `<button class="btn btn-dark btn-sm" data-login>Log in</button>`}</div>`);
  if (v._h !== 'admin') {
    v._h = 'admin';
    v.innerHTML = `<div class="page-h"><h1>Admin</h1><span><button class="btn btn-sm btn-dark" data-propose>New market</button> <button class="btn btn-sm" data-jump="ad-chain">Options chain</button> <a class="btn btn-sm" href="${esc(withTok('/api/admin/trades.csv'))}">Trades CSV</a> <a class="btn btn-sm" href="${esc(withTok('/api/admin/positions.csv'))}">Positions CSV</a></span></div>
      <div class="ad-stats" id="ad-stats"></div>
      <div class="panel"><h3>Exchange controls</h3><div id="ad-switches"></div></div>
      <div class="panel"><h3>Markets <span class="muted" style="font-weight:400;font-size:13px">open, close and settle from here</span></h3><div id="ad-live"></div></div>
      <div class="panel"><h3>Recently removed <span class="muted" style="font-weight:400;font-size:13px">only you see these; Restore brings one back for everyone</span></h3><div id="ad-removed"></div></div>
      <div class="panel"><h3>Host log <span class="muted" style="font-weight:400;font-size:13px">what was done, newest first</span></h3><div id="ad-log"></div>
        <div class="muted" style="margin-top:8px;font-size:12px">A copy of the exchange's data is saved every hour (and at each start) in <code>backups</code> inside the data folder; the last 72 are kept.</div></div>
      <div class="panel"><h3>Categories</h3><form id="series-form" class="inline" style="margin-bottom:12px"><input id="series-name" placeholder="e.g. Exotics" style="width:200px"><button class="btn btn-sm btn-dark">Create category</button></form><div id="ad-series"></div></div>
      <div class="panel"><h3>Message a trader</h3><form id="notice-form" autocomplete="off"><div class="row2"><label>Trader<span class="pick-wrap"><input id="n-to" placeholder="e.g. jane_smith" autocomplete="off"><div class="pick-list" hidden></div></span></label><span></span></div>
        <label>Message <span class="muted">(pops up on their screen until they acknowledge it; pushed too if they have notifications on)</span><textarea id="n-text" rows="3" maxlength="1000"></textarea></label><button class="btn btn-sm btn-dark">Send</button></form></div>
      <div class="panel" id="ad-chain"><h3>Options chain builder</h3>
        <p class="muted" style="margin-top:0">List a number to predict (e.g. a class average) with options on it. Values are in points and every contract pays $1 per point. Settling the underlying settles every option on it.</p>
        <form id="chain-form" autocomplete="off">
          <div class="row2"><label>Underlying<select id="c-under"></select></label><label id="c-series-row">Category<select id="c-series"></select></label></div>
          <div id="c-new"><label>Question<input id="c-q" maxlength="200" placeholder="What will the class average be on Test 1?"></label>
            <label>Details <span class="muted">(how it resolves)</span><textarea id="c-d" rows="2" maxlength="1000" placeholder="Settles at the official class average once marks are released."></textarea></label></div>
          <div class="row2"><label>Short label <span class="muted">(names the options)</span><input id="c-label" maxlength="120" placeholder="Test 1 avg"></label><label id="c-tick-row">Tick <span class="muted">(points)</span><input id="c-tick" type="number" step="0.01" min="0.01" max="10" value="0.5"></label></div>
          <div class="row3"><label>Predicted value <span class="muted">(centre strike)</span><input id="c-center" type="number" step="any" value="70"></label><label>Strike spacing<input id="c-step" type="number" step="any" min="0.01" value="5"></label><label>Strikes each side<input id="c-n" type="number" min="0" max="10" step="1" value="2"></label></div>
          <div class="chk-row"><label class="check"><input type="checkbox" id="c-calls" checked> <span>Calls</span></label><label class="check"><input type="checkbox" id="c-puts" checked> <span>Puts</span></label><label class="check"><input type="checkbox" id="c-str" checked> <span>Straddles</span></label><label class="check"><input type="checkbox" id="c-overs"> <span>Over/unders (Yes/No)</span></label><label class="check"><input type="checkbox" id="c-auc"> <span>Open in an auction</span></label></div>
          <div id="c-preview" class="chain-preview"></div>
          <p class="err" id="c-err"></p>
          <button class="btn btn-sm btn-dark">Create chain</button></form></div>
      <div class="panel"><h3>Proposals</h3><div id="ad-props"></div></div>`;
  }
  const by = sid => S.markets.filter(m => m.seriesId === sid);
  setHTML($('#ad-series'), S.series.length ? `<table><tr><th>Category (home order)</th><th>Markets</th><th>Actions</th></tr>${S.series.map((s, i) => {
    const ms = by(s.id), c = st => ms.filter(m => m.status === st).length;
    return `<tr><td><button class="btn btn-sm" data-smove="-1" data-sid="${s.id}" ${i ? '' : 'disabled'} title="Move up">↑</button> <button class="btn btn-sm" data-smove="1" data-sid="${s.id}" ${i < S.series.length - 1 ? '' : 'disabled'} title="Move down">↓</button> <b>${esc(s.name)}</b></td><td class="muted">${ms.length} · ${c('OPEN')} live</td>
      <td><button class="btn btn-sm" data-sact="open" data-sid="${s.id}">Open all</button> <button class="btn btn-sm" data-sact="close" data-sid="${s.id}">Close all</button> <button class="btn btn-sm" data-srename="${s.id}">Rename</button> <button class="btn btn-sm" data-sdel="${s.id}">Delete</button></td></tr>`; }).join('')}</table>
    <div class="muted" style="margin-top:8px">Move a market to another category with its Edit button. Only empty categories can be deleted.</div>`
    : `<div class="muted">No categories yet.</div>`);
  fillSelect($('#c-under'), `<option value="0">New underlying…</option>` + S.markets.filter(m => m.kind === 'NUMERIC' && ['OPEN', 'AUCTION', 'PENDING', 'CLOSED'].includes(m.status))
    .map(m => `<option value="${m.id}">${esc(m.question)}</option>`).join(''));
  fillSelect($('#c-series'), seriesOptions());
  chainPreview();
  const props = S.markets.filter(m => m.status === 'PROPOSED');
  setHTML($('#ad-props'), props.length ? `<table><tr><th>Question</th><th>By</th><th>Category</th><th>Type</th><th></th></tr>${props.map(m => `<tr><td><a class="qlink" href="#/m/${m.id}">${esc(m.question)}</a></td>
    <td>${esc(m.proposer || 'admin')}</td><td>${esc(seriesName(m.seriesId) || 'Other')}</td><td class="muted">${kindShort(m)}</td>
    <td class="r"><button class="btn btn-sm btn-dark" data-qact="approve" data-mid="${m.id}">Approve</button> <button class="btn btn-sm" data-qact="reject" data-mid="${m.id}">Reject</button></td></tr>`).join('')}</table>` : `<div class="muted">Nothing waiting.</div>`);
  renderAdminStats(); renderAdminSwitches(); renderAdminMarkets(); renderAdminRemoved(); renderAdminLog();
}
// The host's switches (engine.Settings), by their key in S.settings. chip and
// tone are the label and colour of the switch's button on the Markets page.
const SWITCHES = [
  { key: 'botsOn', title: 'Bot trading (API)', done: on => `Bot trading ${on ? 'on' : 'off'}`,
    on: 'On: traders can place orders from code, and see the Bots page that explains how. Accounts that trade from code stay off the traders\' leaderboard.',
    off: 'Off: only orders from the website are accepted, and traders don\'t see the Bots page.',
    chip: on => `Bots: ${on ? 'on' : 'off'}`, tone: on => on ? 'good' : '' },
  { key: 'paused', title: 'Pause all trading', done: on => on ? 'Trading paused' : 'Trading resumed',
    on: 'Paused: nobody can place orders; they can still cancel.', off: 'Trading as normal.',
    confirm: 'Pause all trading? Nobody can place orders until you turn it back off.',
    chip: on => `Trading: ${on ? 'paused' : 'live'}`, tone: on => on ? 'warn' : 'good' },
];
function toggleSetting(key) {
  const sw = SWITCHES.find(x => x.key === key), on = !S.settings[key];
  if (on && sw.confirm && !confirm(sw.confirm)) return;
  return act('admin.setting', { name: key, on }, sw.done(on));
}
function renderAdminSwitches() {
  setHTML($('#ad-switches'), SWITCHES.map(sw => { const on = !!S.settings[sw.key];
    return `<div class="sw-row"><div><b>${sw.title}</b><div class="muted">${on ? sw.on : sw.off}</div></div>
      <button class="switch${on ? ' on' : ''}" data-setting="${sw.key}" role="switch" aria-checked="${on}" aria-label="${sw.title}"><span></span></button></div>`; }).join(''));
}
// Numbers at a glance.
function renderAdminStats() {
  const ms = S.markets.filter(m => m.status !== 'REJECTED'), n = (...sts) => ms.filter(m => sts.includes(m.status)).length;
  const stats = [['Live', n('OPEN')], ['In auction', n('AUCTION')], ['Not open yet', n('PENDING', 'CLOSED')], ['Settled', n('SETTLED')],
    ['Traders', S.lb.filter(r => !r.bot && !r.idle).length], ['Signed up', S.lb.filter(r => !r.bot).length], ['Contracts traded', ms.reduce((a, m) => a + (m.volume || 0), 0).toLocaleString()]];
  setHTML($('#ad-stats'), stats.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join(''));
}
// Every market with its controls, live ones first. An option has no row of its
// own: it's counted on its underlying and settles with it.
const STATUS_ORDER = ['OPEN', 'AUCTION', 'PENDING', 'CLOSED', 'SETTLED'];
function renderAdminMarkets() {
  const ms = S.markets.filter(m => m.status !== 'REJECTED' && m.status !== 'PROPOSED');
  const rows = ms.filter(m => !m.of).sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
  const options = m => ms.filter(o => o.of === m.id).length;
  const btn = (m, action, label, cls = '') => `<button class="btn btn-sm ${cls}" data-mact="${action}" data-mid="${m.id}">${label}</button>`;
  const actions = m => m.status === 'SETTLED' ? `<span class="muted">${settledText(m)}</span>` : [
    m.status === 'OPEN' ? btn(m, 'close', 'Close') : btn(m, 'open', 'Open'),
    m.status === 'AUCTION' ? '' : btn(m, 'auction', 'Auction'),
    btn(m, 'settle-ask', 'Settle…', 'btn-dark'),
  ].join(' ') + ' ' + btn(m, 'edit', 'Edit');
  const actionsAll = m => actions(m) + ' ' + btn(m, 'remove', 'Remove', 'danger-text');
  const row = m => `<tr><td><a class="qlink" href="#/m/${m.id}">${esc(m.question)}</a>${options(m) ? ` <span class="muted">+ ${options(m)} options</span>` : ''}<div class="muted" style="font-size:12px">${esc(seriesName(m.seriesId) || 'Other')}</div></td>
    <td class="muted">${kindShort(m)}</td><td>${pill(m)}</td><td class="r">${fp(m, m.bid)} / ${fp(m, m.ask)}</td><td class="r">${m.volume}</td><td class="r nowrap">${actionsAll(m)}</td></tr>`;
  setHTML($('#ad-live'), rows.length ? `<table><tr><th>Question</th><th>Type</th><th>Status</th><th class="r">Bid / Ask</th><th class="r">Vol</th><th class="r">Actions</th></tr>${rows.map(row).join('')}</table>
    <div class="muted" style="margin-top:8px">Options are settled with their underlying. Remove deletes a market for everyone, settled or not. Edit also has the button to void a market.</div>` : `<div class="muted">No markets yet. Click <b>New market</b> to list one.</div>`);
}

const WAS = { OPEN: 'was live', AUCTION: 'was in auction', PENDING: 'was not open yet', CLOSED: 'was closed', SETTLED: 'was settled', REJECTED: 'was voided', PROPOSED: 'was a proposal' };
function renderAdminRemoved() {
  const rs = (S.removed || []).filter(r => !r.of || !(S.removed || []).some(u => u.id === r.of)); // linked ones come back with their underlying
  const linked = r => (S.removed || []).filter(d => d.of === r.id).length;
  setHTML($('#ad-removed'), rs.length ? `<table><tr><th>Question</th><th>Before</th><th>Removed</th><th></th></tr>${rs.map(r => `<tr><td>${esc(r.question)}${linked(r) ? ` <span class="muted">+ ${linked(r)} linked</span>` : ''}</td>
    <td class="muted">${WAS[r.wasStatus] || ''}</td><td class="muted nowrap">${sydney(r.removedAt, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</td>
    <td class="r"><button class="btn btn-sm" data-restore="${r.id}">Restore</button></td></tr>`).join('')}</table>
    <div class="muted" style="margin-top:8px">A market that was trading comes back closed (its orders were cancelled): open it when you're ready. A settled one comes back settled, and its P&amp;L counts again.</div>`
    : `<div class="muted">Nothing removed.</div>`);
}
function renderAdminLog() {
  const ls = S.log || [];
  setHTML($('#ad-log'), ls.length ? `<div class="host-log">${ls.map(l => `<div class="hl-row"><span class="muted nowrap">${sydney(l.time, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span><span>${esc(l.text)}</span><span class="muted">${l.who ? esc(l.who) : 'automatic'}</span></div>`).join('')}</div>`
    : `<div class="muted">Nothing yet. Listing, settling, removing and the other host actions show up here.</div>`);
}

// Replaces a select's options only when they change, keeping the choice.
function fillSelect(sel, html) {
  if (!sel || sel._o === html) return;
  const v = sel.value; sel.innerHTML = html; sel._o = html;
  if ([...sel.options].some(o => o.value === v)) sel.value = v;
}

// ---------------------------------------------------------------- options chain
// The host's chain builder (admin page): what it would list, then the spec sent.
function chainSpec() {
  const c = v => Math.round(+v * 100), under = +$('#c-under').value;
  return { underlyingId: under, seriesId: +$('#c-series').value, question: $('#c-q').value, description: $('#c-d').value,
    label: $('#c-label').value, tick: under ? 0 : c($('#c-tick').value), center: c($('#c-center').value), step: c($('#c-step').value),
    strikes: Math.round(+$('#c-n').value), calls: $('#c-calls').checked, puts: $('#c-puts').checked, straddles: $('#c-str').checked,
    overs: $('#c-overs').checked, auction: $('#c-auc').checked };
}
function chainPreview() {
  const el = $('#c-preview'); if (!el) return;
  const sp = chainSpec(), u = S.byId[sp.underlyingId];
  $('#c-new').hidden = !!u; $('#c-series-row').hidden = !!u; $('#c-tick-row').hidden = !!u;
  const kinds = [sp.calls && 'calls', sp.puts && 'puts', sp.straddles && 'straddles', sp.overs && 'over/unders'].filter(Boolean);
  const n = Math.max(0, Math.min(10, sp.strikes || 0)), ks = [];
  for (let k = -n; k <= n; k++) ks.push(sp.center + k * sp.step);
  const label = (sp.label.trim() || (u ? u.question : sp.question).trim().replace(/\?$/, '') || 'Label');
  const pts = v => num(v / 100), mid = pts(sp.center);
  if (!kinds.length || !(sp.step > 0)) return setHTML(el, `<span class="muted">Pick at least one instrument and a strike spacing above 0.</span>`);
  const eg = sp.straddles ? `<div>e.g. <b>${esc(label)} straddle, strike ${mid}</b> pays |result − ${mid}|: a bet on how far the result lands from your prediction, either way.</div>`
    : sp.calls ? `<div>e.g. <b>${esc(label)} call, strike ${mid}</b> pays max(result − ${mid}, 0).</div>` : '';
  setHTML(el, `<div>${u ? `On <b>${esc(u.question)}</b>` : 'A new Number market'} + <b>${ks.length * kinds.length}</b> options: ${kinds.join(', ')} at strikes <b>${ks.map(pts).join(', ')}</b>${sp.auction ? ', all in an opening auction' : ''}.</div>${eg}`);
}
// The chain on a market page: for an underlying (or any of its options), a row
// per strike with each instrument's bid and ask. Click a price to trade it.
function renderChain(m) {
  const el = $('#mk-chain'), u = m.of ? S.byId[m.of] : m;
  const legs = u && u.kind === 'NUMERIC' ? S.markets.filter(d => d.of === u.id && d.status !== 'REJECTED' && d.status !== 'PROPOSED') : [];
  el.hidden = !legs.some(isOpt);
  if (el.hidden) return setHTML(el, '');
  const cols = [['CALL', 'Call'], ['PUT', 'Put'], ['STRADDLE', 'Straddle'], ['BINARY', 'Above?']].filter(([k]) => legs.some(d => d.kind === k));
  const strikeOf = d => d.kind === 'BINARY' ? d.over : d.strike;
  const strikes = [...new Set(legs.map(strikeOf))].sort((a, b) => a - b);
  const at = mark(u), atm = strikes.reduce((b, k) => Math.abs(k - at) < Math.abs(b - at) ? k : b, strikes[0]);
  const cell = d => {
    if (!d) return `<td class="muted">—</td>`;
    const txt = d.status === 'SETTLED' ? `<b>${fp(d, d.settle)}</b>` : d.bid == null && d.ask == null ? (d.last != null ? `<span class="muted">last ${fp(d, d.last)}</span>` : '<span class="muted">no quotes</span>')
      : `<span class="pos">${fp(d, d.bid)}</span> / <span class="neg">${fp(d, d.ask)}</span>`;
    return `<td class="${d.id === m.id ? 'cur' : ''}"><a href="#/m/${d.id}">${txt}</a></td>`;
  };
  const rows = strikes.map(k => `<tr class="${k === atm && u.bid != null ? 'atm' : ''}"><td class="k">${fp(u, k)}</td>${cols.map(([kind]) => cell(legs.find(d => d.kind === kind && strikeOf(d) === k))).join('')}</tr>`).join('');
  setHTML(el, `<h3>Options chain <span class="muted" style="font-size:13px;font-weight:480">on ${m === u ? 'this market' : `<a class="qlink" href="#/m/${u.id}">${esc(u.question)}</a>`} · ${u.status === 'SETTLED' ? `settled at <b>${fp(u, u.settle)}</b>` : `now ${fp(u, u.bid)} / ${fp(u, u.ask)}`}</span></h3>
    <table class="chain"><tr><th>Strike</th>${cols.map(([, h]) => `<th>${h} <span class="muted">bid / ask</span></th>`).join('')}</tr>${rows}</table>
    <div class="muted res-note">Each option pays $1 per point and settles when the underlying does. Click a price to trade it.</div>`);
}

// ---------------------------------------------------------------- dialogs
function syncLogin() {
  const admin = $('#login-name').value.trim().toLowerCase() === 'admin';
  $('#login-pw-row').hidden = !admin; $('#login-pin-row').hidden = admin; $('#login-pin').required = !admin;
}
function openLogin() {
  $('#login-err').textContent = ''; $('#login-pw').value = ''; $('#login-pin').value = '';
  syncLogin();
  $('#dlg-login').showModal(); $('#login-name').focus();
}
const HINT = { BINARY: 'Trades 0–100¢; a YES share pays $1.', NUMERIC: 'Pays the result. No price bounds.',
  CALL: 'Pays max(result − strike, 0). No price bounds.', PUT: 'Pays max(strike − result, 0). No price bounds.',
  STRADDLE: 'Pays |result − strike|: how far the result lands from the strike, either way.' };
function syncPropose() {
  const k = $('#p-kind').value;
  $('#p-num').hidden = k === 'BINARY';
  $('#p-strike-row').hidden = k !== 'CALL' && k !== 'PUT' && k !== 'STRADDLE';
  $('#p-hint').textContent = HINT[k];
}
// sid: the category to preselect (a category's "+ Market" button).
function openPropose(sid) {
  if (!S.me) return openLogin();
  $('#propose-title').textContent = S.me.admin ? 'New market' : 'Propose a market';
  $('#p-series').innerHTML = seriesOptions();
  const cur = S.series.find(s => String(s.id) === S.cat) || S.series.find(s => /exotic/i.test(s.name)); // default: Exotics
  if (sid != null) $('#p-series').value = sid;
  else if (cur) $('#p-series').value = cur.id;
  $('#propose-err').textContent = '';
  syncPropose();
  $('#dlg-propose').showModal(); $('#p-q').focus();
}

// Trader name search (a datalist doesn't show on most phone browsers).
const pickNames = { 'q-to': () => S.lb.filter(r => !r.anon && r.id !== S.me?.id).map(r => r.name), 'n-to': () => S.lb.map(r => r.name) };
function showPick(inp) {
  const box = inp.nextElementSibling, q = inp.value.trim().toLowerCase();
  const hits = pickNames[inp.id]().filter(n => n.toLowerCase().includes(q) && n.toLowerCase() !== q).slice(0, 8);
  box.innerHTML = hits.map(n => `<button type="button" data-pickname="${esc(n)}">${esc(n)}</button>`).join('');
  box.hidden = !hits.length;
}
document.addEventListener('focusin', e => { if (pickNames[e.target.id]) showPick(e.target); });

// ---------------------------------------------------------------- events
document.addEventListener('click', async e => {
  const pn = e.target.closest('[data-pickname]');
  if (pn) { const inp = pn.parentElement.previousElementSibling; inp.value = pn.dataset.pickname; pn.parentElement.hidden = true; return; }
  if (!e.target.closest('.pick-wrap')) document.querySelectorAll('.pick-list').forEach(b => b.hidden = true);
  if (S.rpick && !e.target.closest('.react-pick, [data-rpick]')) { S.rpick = null; if ($('#mk-chat')) renderChat(); }
  if (e.target.matches('[data-anon]')) {
    const on = e.target.checked;
    if (await act('anon', { affirm: on }, on ? 'You are now anonymous' : 'Your name is shown again') === undefined && S.me?.anon !== on) e.target.checked = !on;
    return;
  }
  const t = e.target.closest('button, a, tr[data-price], tr[data-dprice]');
  if (!t) return;
  const ds = t.dataset;
  if (t.id === 'btn-login' || 'login' in ds) { e.preventDefault(); return openLogin(); }
  if (t.id === 'btn-logout') { await post('/api/logout').catch(() => {}); setTok(''); S.me = null; connect(); return; }
  if (t.id === 'btn-propose' || 'propose' in ds) { e.preventDefault(); return openPropose(ds.sid); }
  if (ds.word) {
    if (!S.me) return openLogin();
    const d = $('#dlg-word'); d.dataset.sid = ds.word;
    $('#word-title').textContent = `Propose a word · ${seriesName(+ds.word)}`;
    $('#word-err').textContent = ''; $('#w-word').value = '';
    d.showModal(); return $('#w-word').focus();
  }
  if (ds.rpick) { if (!S.me) return openLogin(); S.rpick = S.rpick === +ds.rpick ? null : +ds.rpick; return renderChat(); }
  if (ds.react) {
    if (!S.me) return openLogin();
    S.rpick = null;
    renderChat();
    return act('react', { chatId: +ds.cid, emoji: ds.react });
  }
  if (ds.rfqmode) { S.rfqMode = ds.rfqmode; return render(); }
  if ('pushon' in ds) return enablePush(true);
  if (ds.rfqmk) { S.rfqMid = +ds.rfqmk; location.hash = '#/rfq'; return; }
  if (ds.rfqquote) {
    const q = rfqById(+ds.rfqquote), bid = parsePrice(q, $('#rb-' + q.id).value), ask = parsePrice(q, $('#ra-' + q.id).value);
    if (bid == null || ask == null) return toast('Enter a bid and an ask.', true);
    return act('rfq.quote', { rfqId: q.id, bid, ask }, 'Quote sent');
  }
  if (ds.rfqpass) return act('rfq.pass', { rfqId: +ds.rfqpass }, 'Passed');
  if (ds.rfqcancel) return act('rfq.cancel', { rfqId: +ds.rfqcancel }, 'Cancelled');
  if (ds.rfqtrade) {
    const q = rfqById(+ds.rfqtrade), buy = ds.side === 'BUY';
    return act('rfq.trade', { rfqId: q.id, side: ds.side }, `${buy ? 'Bought' : 'Sold'} ${q.qty} @ ${fp(q, buy ? q.ask : q.bid)}`);
  }
  if ('toticket' in ds) return $('#mk-ticket').scrollIntoView({ behavior: 'smooth', block: 'start' });
  if ('close' in ds) return t.closest('dialog').close();
  if (ds.cat) { S.cat = ds.cat; return render(); }
  if (ds.desk) { location.hash = '#/desk/' + ds.desk; return; }
  if (ds.dcx) return act('cancelAll', { marketId: +ds.mid, side: ds.dcxside, level: +ds.dcx }, n => `Cancelled ${n}`);
  if (ds.dprice) { const m = S.byId[+ds.mid], inp = $('#dp-' + m.id); inp.value = priceInput(m, +ds.dprice); inp.focus(); return; }
  if (ds.dquick) return marketOrder(S.byId[+ds.mid], ds.dquick, 1); // Multiview's one-tap buy/sell
  if (ds.range) { S.range = ds.range; return render(); }
  if (ds.bookout) { S.bookOut = ds.bookout; return render(); }
  if (ds.trade) {
    e.preventDefault();
    const m = S.byId[+ds.trade], out = ds.out || 'YES';
    Object.assign(S.ticket, { mid: m.id, side: ds.side, price: '', out, type: 'limit' });
    const p = isBin(m) ? outQuote(m, out, ds.side) : ds.side === 'BUY' ? m.ask : m.bid;
    if (p != null && m.status === 'OPEN') S.ticket.price = priceInput(m, p);
    location.hash = `#/m/${m.id}`;
    return;
  }
  if (ds.price && t.matches('tr')) {
    const m = S.byId[route().id];
    // Clicking a level fills the ticket to trade against it, as a limit order.
    Object.assign(S.ticket, { price: priceInput(m, +ds.price), side: ds.side, type: 'limit', out: ds.out || 'YES' });
    if ($('#t-price')) $('#t-price').value = S.ticket.price;
    if (phone()) $('#mk-ticket').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return updateTicket(m);
  }
  if (ds.quick) { const m = S.byId[S.ticket.mid]; return marketOrder(m, ds.quick, 1, isBin(m) ? (ds.quick === 'BUY' ? 'Bought Yes ×' : 'Bought No ×') : ''); } // the phone dock's one-tap buy/sell
  if (ds.tside || ds.tout) { // Buy/Sell tab, or a Yes/No outcome: its current price becomes the limit price
    const m = S.byId[S.ticket.mid], T = S.ticket;
    if (ds.tside) T.side = ds.tside;
    if (ds.tout) {
      T.out = ds.tout;
      const p = outQuote(m, T.out, T.side);
      if (p != null && m.status === 'OPEN') { T.price = priceInput(m, p); $('#t-price').value = T.price; }
    } else if (isBin(m) && T.price !== '') {
      const p = outQuote(m, T.out, T.side);
      if (p != null && m.status === 'OPEN') { T.price = priceInput(m, p); $('#t-price').value = T.price; }
    }
    return updateTicket(m);
  }
  if (ds.fill) { // use the best bid or ask as the limit price
    const m = S.byId[S.ticket.mid], p = m[ds.fill];
    if (p == null) return;
    Object.assign(S.ticket, { price: priceInput(m, p), type: 'limit' });
    $('#t-price').value = S.ticket.price;
    return updateTicket(m);
  }
  if (ds.qstep || ds.qset) {
    const m = S.byId[S.ticket.mid], T = S.ticket;
    const q = ds.qset === 'max' ? maxQty(m, outSide(m, T.out, T.side)) : ds.qset ? +ds.qset : Math.max(0, (Math.floor(+T.qty) || 0) + +ds.qstep);
    T.qty = String(q); $('#t-qty').value = T.qty;
    return updateTicket(m);
  }
  if (ds.step) {
    const m = S.byId[S.ticket.mid];
    let p = parsePrice(m, S.ticket.price);
    if (p == null) p = isBin(m) ? outQuote(m, S.ticket.out, S.ticket.side) ?? outPx(m, S.ticket.out, headline(m) ?? 50) : (S.ticket.side === 'BUY' ? m.ask : m.bid) ?? headline(m) ?? 0;
    else p += +ds.step * m.tick;
    if (m.kind === 'BINARY') p = Math.min(99, Math.max(1, p));
    else if (isOpt(m)) p = Math.max(0, p);
    S.ticket.price = priceInput(m, p);
    $('#t-price').value = S.ticket.price;
    return updateTicket(m);
  }
  if (ds.cancel) return act('cancel', { orderId: +ds.cancel }, 'Cancelled');
  if (ds.tape) { S.tapeMine = ds.tape === 'mine'; return render(); }
  if (ds.notif) { askNotify(); enablePush(true); return render(); }
  if (ds.count) { if (!S.me) return openLogin(); return act('count', { marketId: +ds.mid, value: +ds.count }); }
  if (ds.cxprice) return act('cancelAll', { marketId: S.byId[route().id].id, side: ds.cxside, level: +ds.cxprice }, n => `Cancelled ${n}`);
  if (ds.cancelall !== undefined) return act('cancelAll', { marketId: +ds.cancelall }, n => `Cancelled ${n}`);
  if (ds.restore) return act('market.action', { marketId: +ds.restore, action: 'restore' }, 'Restored');
  if (ds.mact) { e.preventDefault(); return marketAction(S.byId[+ds.mid || route().id], ds.mact); } // a card's buttons sit inside its link
  if ('hostedit' in ds) { S.hostEdit = !S.hostEdit; localStorage.qt_host = S.hostEdit ? 'on' : 'off'; return render(); }
  if ('snew' in ds) { const n = prompt('Name of the new category'); return n && act('series.create', { name: n }, 'Category created'); }
  if (ds.setting) return toggleSetting(ds.setting);
  if (ds.jump) return document.getElementById(ds.jump)?.scrollIntoView({ behavior: 'smooth' });
  if (ds.qact) return act('market.action', { marketId: +ds.mid, action: ds.qact }, ds.qact === 'approve' ? 'Approved' : 'Rejected');
  if (ds.smove) return act('series.move', { seriesId: +ds.sid, value: +ds.smove });
  if (ds.srename) {
    const n = prompt('New name', seriesName(+ds.srename));
    return n && act('series.rename', { seriesId: +ds.srename, name: n }, 'Renamed');
  }
  if (ds.sdel) return confirm(`Delete "${seriesName(+ds.sdel)}"?`) && act('series.delete', { seriesId: +ds.sdel }, 'Deleted');
  if (ds.sact) {
    return act('series.action', { seriesId: +ds.sid, action: ds.sact }, n => `${n} market${n === 1 ? '' : 's'} updated`);
  }
});
document.addEventListener('input', e => {
  if (e.target.id === 'chat-in') { sug.i = 0; suggest(); }
  if (pickNames[e.target.id]) showPick(e.target);
  const T = S.ticket, id = e.target.id;
  if (id === 'search') { S.q = e.target.value; if (route().page !== 'home') location.hash = '#/'; return render(); }
  if (id === 'login-name') syncLogin();
  if (id === 'p-kind') syncPropose();
  if (e.target.closest('#chain-form')) chainPreview();
  if (id === 'q-mk' || id === 'q-kind') syncRFQForm(id === 'q-mk');
  const map = { 't-type': 'type', 't-price': 'price', 't-qty': 'qty', 't-exp': 'exp', 't-custom': 'custom' };
  if (map[id]) { T[map[id]] = e.target.value; updateTicket(S.byId[T.mid]); }
  if (id === 't-ao') T.ao = e.target.checked;
});
document.addEventListener('change', e => { if (e.target.closest('#chain-form')) return chainPreview(); if (['t-type', 't-exp', 't-ao', 'p-kind', 'q-mk', 'q-kind'].includes(e.target.id)) e.target.dispatchEvent(new Event('input', { bubbles: true })); });
document.addEventListener('submit', async e => {
  const id = e.target.id;
  if (id === 'ticket-form') { e.preventDefault(); return submitTicket(); }
  if (e.target.dataset.dform) {
    e.preventDefault();
    const m = S.byId[+e.target.dataset.dform], side = e.submitter?.value || 'BUY';
    const price = parsePrice(m, $('#dp-' + m.id).value), qty = Math.floor(+$('#dq-' + m.id).value);
    if (price == null) return toast('Enter a price.', true);
    const r = await act('order', { marketId: m.id, side, price, qty });
    if (r) toast(r.filled ? `${side === 'BUY' ? 'Bought' : 'Sold'} ${r.filled} @ ${fp(m, price)}${r.remaining ? `, ${r.remaining} resting` : ''}` : `${side === 'BUY' ? 'Bid' : 'Offer'} ${qty} @ ${fp(m, price)} resting`);
    return;
  }
  if (id === 'chat-form') {
    e.preventDefault();
    const inp = $('#chat-in'), text = inp.value.trim();
    if (!text) return;
    askNotify();
    try { await cmd('chat', { marketId: route().id, text }); inp.value = ''; const el = $('#mk-chat'); el._seen = false; }
    catch (err) { if (S.me) toast(err.message, true); }
    return;
  }
  if (id === 'notice-form') {
    e.preventDefault();
    if (await act('admin.notice', { name: $('#n-to').value, text: $('#n-text').value }, 'Sent')) { $('#n-text').value = ''; }
    return;
  }
  if (id === 'form-push') {
    e.preventDefault(); $('#dlg-push').close();
    if (e.submitter?.value === 'yes' && pushOK()) return enablePush(true);
    localStorage.pushLater = Date.now(); return;
  }
  if (id === 'form-notice') {
    e.preventDefault();
    const dn = $('#dlg-notice'); dn.close(); S.acked[+dn.dataset.id] = true;
    if (e.submitter?.id === 'notice-view' && dn.dataset.mid) location.hash = '#/m/' + dn.dataset.mid;
    return act('notice.ack', { value: +dn.dataset.id });
  }
  if (id === 'rfq-form') {
    e.preventDefault();
    const mid = +$('#q-mk').value, m = S.byId[mid], kind = mid ? m.kind : $('#q-kind').value, pk = { kind };
    const tick = kind === 'BINARY' ? Math.round(+$('#q-tick').value) : Math.round(+$('#q-tick').value * 100);
    const name = $('#q-to').value.trim().toLowerCase(), whom = S.lb.find(r => !r.anon && r.name === name && r.id !== S.me.id);
    if (!whom) return toast(name ? `No trader called ${name}.` : 'Pick a trader.', true);
    const rfq = { to: whom.id, marketId: mid, question: $('#q-q').value, kind, tick, qty: Math.floor(+$('#q-qty').value), text: $('#q-msg').value, mins: +$('#q-mins').value };
    if (S.rfqMode === 'offer') {
      rfq.offer = true; rfq.bid = parsePrice(pk, $('#q-bid').value); rfq.ask = parsePrice(pk, $('#q-ask').value);
      if (rfq.bid == null || rfq.ask == null) return toast('Enter your bid and ask.', true);
    }
    if (await act('rfq', { rfq }, rfq.offer ? 'Price sent' : 'Request sent')) { $('#q-msg').value = ''; $('#q-bid').value = ''; $('#q-ask').value = ''; }
    return;
  }
  if (id === 'chain-form') {
    e.preventDefault();
    const sp = chainSpec();
    try {
      const r = await cmd('admin.chain', { chain: sp });
      $('#c-err').textContent = '';
      toast(`Listed ${r.created} option${r.created === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} already listed)` : ''}`);
      location.hash = `#/m/${r.underlyingId}`;
    } catch (err) { $('#c-err').textContent = err.message; }
    return;
  }
  if (id === 'form-edit') {
    e.preventDefault();
    const d = $('#dlg-edit'), m = S.byId[+d.dataset.mid];
    try {
      const closeAt = closeFromInput($('#e-close').value);
      if (closeAt === undefined) throw new Error('That close time isn\'t a date.');
      await cmd('market.edit', { marketId: m.id, question: $('#e-q').value, description: $('#e-d').value, seriesId: +$('#e-series').value, tick: isBin(m) ? 0 : Math.round(+$('#e-tick').value * 100),
        closeAt, maxPos: Math.floor(+$('#e-maxpos').value) || 0 });
      d.close(); toast('Saved');
    } catch (err) { $('#edit-err').textContent = err.message; }
    return;
  }
  if (id === 'form-settle') {
    e.preventDefault();
    const d = $('#dlg-settle'), m = S.byId[+d.dataset.mid];
    const value = isBin(m) ? (e.submitter?.value === 'yes' ? 100 : e.submitter?.value === 'no' ? 0 : null) : parsePrice(m, $('#settle-value').value);
    if (value == null) { $('#settle-err').textContent = isBin(m) ? 'Choose YES or NO.' : 'Enter the result.'; return; }
    try {
      await cmd('market.action', { marketId: m.id, action: 'settle', value, note: $('#settle-why').value });
      d.close(); toast(`Settled ${isBin(m) ? (value ? 'YES' : 'NO') : 'at ' + fp(m, value)}`);
    } catch (err) { $('#settle-err').textContent = err.message; }
    return;
  }
  if (id === 'series-form') { e.preventDefault(); const n = $('#series-name'); if (await act('series.create', { name: n.value }, 'Category created')) n.value = ''; return; }
  if (id === 'form-login') {
    e.preventDefault();
    try { const d = await post('/api/login', { name: $('#login-name').value, password: $('#login-pw').value, pin: $('#login-pin').value });
      setTok(d.token); $('#dlg-login').close(); connect(); askNotify();
      if (d.created) $('#dlg-warn').showModal(); }
    catch (err) { $('#login-err').textContent = err.message; }
    return;
  }
  if (id === 'form-word') {
    e.preventDefault();
    try {
      await cmd('proposeWord', { seriesId: +$('#dlg-word').dataset.sid, word: $('#w-word').value });
      $('#dlg-word').close(); toast('Word added and open');
    } catch (err) { $('#word-err').textContent = err.message; }
    return;
  }
  if (id === 'form-propose') {
    e.preventDefault();
    const kind = $('#p-kind').value, c = v => Math.round(+v * 100);
    const spec = { question: $('#p-q').value, description: $('#p-d').value, seriesId: +$('#p-series').value, kind,
      closeAt: closeFromInput($('#p-close').value), maxPos: Math.floor(+$('#p-maxpos').value) || 0 };
    if (spec.closeAt === undefined) { $('#propose-err').textContent = 'That close time isn\'t a date.'; return; }
    if (kind !== 'BINARY') spec.tick = c($('#p-tick').value);
    if (kind === 'CALL' || kind === 'PUT' || kind === 'STRADDLE') spec.strike = c($('#p-strike').value);
    try {
      const mid = await cmd('propose', { spec });
      $('#dlg-propose').close(); $('#form-propose').reset(); syncPropose();
      toast('Market created and open');
      location.hash = `#/m/${mid}`;
    } catch (err) { $('#propose-err').textContent = err.message; }
  }
});
window.addEventListener('hashchange', render);
setInterval(() => { if (route().page === 'trades') render(); }, 15e3);
setInterval(() => document.querySelectorAll('[data-ends]').forEach(el => { el.textContent = left(el.dataset.ends); }), 1000);
connect();

// ---------------------------------------------------------------- dark mode
// The moon/sun button in the header. The choice is saved per device (qt_dark);
// with none saved the page follows the device's light/dark setting.
function setDark(on, save) {
  document.documentElement.classList.toggle('dark', on);
  if (save) localStorage.setItem('qt_dark', on ? 'dark' : 'light');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', on ? '#0e1014' : '#ffffff');
  $('#btn-theme').title = on ? 'Light mode' : 'Dark mode';
}
$('#btn-theme').addEventListener('click', () => setDark(!document.documentElement.classList.contains('dark'), true));
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', e => { if (!localStorage.getItem('qt_dark')) setDark(e.matches, false); });
setDark(document.documentElement.classList.contains('dark'), false);
