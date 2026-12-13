// Live book chart, three panes on one time axis:
//   1. best bid / best ask step lines over the trade tape
//   2. taker imbalance per time bucket: (buy − sell) / total notional, with a rolling line
//   3. bid-ask spread in bps
// Canvas, no dependencies.

const C = {
  bg: "#0A0D11", grid: "#131A21", axis: "#212A34", label: "#5E6A77", text: "#C3CEDA", title: "#93A0AE",
  bid: "#5CC6FF", ask: "#FFB43F", spread: "#C3CEDA", roll: "#F0F4F8",
  buy: "rgba(47,226,155,.7)", sell: "rgba(255,92,121,.7)", cross: "#3A4654",
  up: [47, 226, 155], down: [255, 92, 121],
};
const AXIS_W = 70, TIME_H = 18, GAP = 18, KEEP_MS = 3_700_000;
const BUCKETS = [1, 2, 5, 10, 15, 30, 60].map((s) => s * 1000);
const ROLL = 10; // buckets in the rolling imbalance line

function lowerBound(arr, t) { // first index with arr[i] >= t
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < t) lo = m + 1; else hi = m; }
  return lo;
}

function niceStep(range, target) {
  const raw = range / target, p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
}

const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800].map((s) => s * 1000);
const fmtBucket = (ms) => (ms < 60_000 ? `${ms / 1000}s` : `${ms / 60_000}m`);
const fmtPct = (x) => (x == null || !isFinite(x) ? "—" : `${x > 0 ? "+" : ""}${(x * 100).toFixed(1)}%`);

export class BookChart {
  constructor(canvas) {
    this.cv = canvas;
    this.ctx = canvas.getContext("2d");
    this.span = 300_000;
    this.fmt = (p) => p.toFixed(4);
    this.mouse = null;
    this.reset();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    canvas.addEventListener("mousemove", (e) => { const r = canvas.getBoundingClientRect(); this.mouse = { x: e.clientX - r.left, y: e.clientY - r.top }; });
    canvas.addEventListener("mouseleave", () => { this.mouse = null; });
    this.resize();
    const loop = () => { this.draw(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  reset() {
    this.q = { t: [], bid: [], ask: [] };
    this.tr = { t: [], p: [], s: [], v: [] }; // v = notional
    this.kl = { t: [], vol: [], buy: [], end: 0 }; // completed 1m bars, quote volume
  }

  setSpan(sec) { this.span = sec * 1000; }

  // rows: [openTime, closeTime, quoteVol, takerBuyQuoteVol], completed bars only
  setKlines(rows) {
    this.kl = { t: rows.map((r) => r[0]), vol: rows.map((r) => r[2]), buy: rows.map((r) => r[3]), end: rows.length ? rows[rows.length - 1][1] + 1 : 0 };
  }

  addQuote(t, bid, ask) {
    const q = this.q, n = q.t.length;
    if (n && q.bid[n - 1] === bid && q.ask[n - 1] === ask) return;
    if (n && t < q.t[n - 1]) t = q.t[n - 1];
    q.t.push(t); q.bid.push(bid); q.ask.push(ask);
    if (q.t[0] < t - KEEP_MS * 1.1) this.trim(q, t);
  }

  addTrade(t, p, side, qty = 0) {
    const r = this.tr, n = r.t.length;
    if (n && t < r.t[n - 1]) t = r.t[n - 1];
    r.t.push(t); r.p.push(p); r.s.push(side); r.v.push(p * qty);
    if (r.t[0] < t - KEEP_MS * 1.1) this.trim(r, t);
  }

  trim(store, now) {
    const i = lowerBound(store.t, now - KEEP_MS);
    for (const k of Object.keys(store)) store[k] = store[k].slice(i);
  }

  resize() {
    const r = this.cv.parentElement.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.w = Math.max(50, r.width); this.h = Math.max(50, r.height);
    this.cv.width = this.w * this.dpr; this.cv.height = this.h * this.dpr;
  }

  // Taker flow per bucket over [t0, t1). Buckets of a minute or more use the
  // 1m klines where they exist (instant history) and the live tape after them;
  // finer buckets come from the tape alone.
  buckets(t0, t1, size) {
    const start = Math.floor(t0 / size) * size, n = Math.ceil((t1 - start) / size);
    const buy = new Float64Array(n), vol = new Float64Array(n);
    const kl = this.kl, tr = this.tr;
    let tapeFrom = start;
    if (size >= 60_000 && kl.t.length) {
      for (let i = lowerBound(kl.t, start); i < kl.t.length; i++) {
        const b = Math.floor((kl.t[i] - start) / size);
        if (b >= 0 && b < n) { buy[b] += kl.buy[i]; vol[b] += kl.vol[i]; }
      }
      tapeFrom = Math.max(start, kl.end);
    }
    for (let i = lowerBound(tr.t, tapeFrom); i < tr.t.length; i++) {
      const b = Math.floor((tr.t[i] - start) / size);
      if (b < 0 || b >= n) continue;
      vol[b] += tr.v[i]; if (tr.s[i] > 0) buy[b] += tr.v[i];
    }
    return { start, size, buy, vol };
  }

  // Imbalance over the last `ms` of tape (for the live readout).
  recentImb(ms) {
    const tr = this.tr, from = Date.now() - ms;
    let b = 0, v = 0;
    for (let i = lowerBound(tr.t, from); i < tr.t.length; i++) { v += tr.v[i]; if (tr.s[i] > 0) b += tr.v[i]; }
    return v > 0 ? (2 * b - v) / v : null;
  }

  draw() {
    const { ctx, w, h, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, w, h);
    ctx.font = "10px 'Geist Mono', ui-monospace, monospace";
    ctx.textBaseline = "middle";

    const now = Date.now(), t0 = now - this.span, t1 = now + this.span * 0.02;
    const plotW = w - AXIS_W, avail = h - TIME_H;
    const priceH = Math.round(avail * 0.56) - GAP / 2;
    const iTop = priceH + GAP, iH = Math.round(avail * 0.26) - GAP;
    const sTop = iTop + iH + GAP, sH = avail - sTop;
    const X = (t) => ((t - t0) / (t1 - t0)) * plotW;
    const IY = (x) => iTop + iH / 2 - x * (iH / 2 - 3);

    // visible ranges (include the last point before t0 so step lines start at the edge)
    const q = this.q, tr = this.tr;
    const qi = Math.max(0, lowerBound(q.t, t0) - 1);
    const ti = lowerBound(tr.t, t0);
    let lo = Infinity, hi = -Infinity, smax = 0;
    for (let i = qi; i < q.t.length; i++) {
      if (q.bid[i] < lo) lo = q.bid[i]; if (q.ask[i] > hi) hi = q.ask[i];
      const s = ((q.ask[i] - q.bid[i]) / ((q.ask[i] + q.bid[i]) / 2)) * 1e4; if (s > smax) smax = s;
    }
    for (let i = ti; i < tr.t.length; i++) { if (tr.p[i] < lo) lo = tr.p[i]; if (tr.p[i] > hi) hi = tr.p[i]; }

    // time grid
    const step = TIME_STEPS.find((s) => (s / (t1 - t0)) * plotW > 90) ?? 3_600_000;
    ctx.fillStyle = C.label; ctx.textAlign = "center";
    for (let t = Math.ceil(t0 / step) * step; t < t1; t += step) {
      const x = Math.round(X(t)) + 0.5;
      ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, avail); ctx.stroke();
      const d = new Date(t);
      ctx.fillText(step < 60_000 ? d.toISOString().slice(11, 19) : d.toISOString().slice(11, 16), x, h - TIME_H / 2);
    }
    ctx.strokeStyle = C.axis; ctx.beginPath();
    ctx.moveTo(0, avail + 0.5); ctx.lineTo(w, avail + 0.5); ctx.moveTo(plotW + 0.5, 0); ctx.lineTo(plotW + 0.5, avail);
    ctx.moveTo(0, iTop - GAP + 2.5); ctx.lineTo(w, iTop - GAP + 2.5);
    ctx.moveTo(0, sTop - GAP + 2.5); ctx.lineTo(w, sTop - GAP + 2.5);
    ctx.stroke();

    // ---- imbalance pane (drawn even before quotes arrive: klines give history)
    const bsize = BUCKETS.find((b) => b >= this.span / 60) ?? 60_000;
    const bk = this.buckets(t0, t1, bsize);
    let vmax = 0;
    for (let i = 0; i < bk.vol.length; i++) if (bk.vol[i] > vmax) vmax = bk.vol[i];
    ctx.textAlign = "left";
    for (const g of [0.5, 0, -0.5]) {
      const y = Math.round(IY(g)) + 0.5;
      ctx.strokeStyle = g === 0 ? C.axis : C.grid; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
      ctx.fillStyle = C.label; ctx.fillText(g === 0 ? "0" : `${g > 0 ? "+" : ""}${g * 100}%`, plotW + 6, y);
    }
    ctx.save(); ctx.beginPath(); ctx.rect(0, iTop - 2, plotW, iH + 4); ctx.clip();
    const bw = Math.max(1, (bsize / (t1 - t0)) * plotW - 1);
    const roll = [];
    let rb = 0, rv = 0;
    const rbArr = [], rvArr = [];
    for (let i = 0; i < bk.vol.length; i++) {
      const v = bk.vol[i], b = bk.buy[i];
      rbArr.push(b); rvArr.push(v); rb += b; rv += v;
      if (rbArr.length > ROLL) { rb -= rbArr.shift(); rv -= rvArr.shift(); }
      const tb = bk.start + i * bsize;
      roll.push([tb + bsize / 2, rv > 0 ? (2 * rb - rv) / rv : null]);
      if (v <= 0) continue;
      const x = (2 * b - v) / v, [r, gg, bb] = x >= 0 ? C.up : C.down;
      ctx.fillStyle = `rgba(${r},${gg},${bb},${(0.3 + 0.7 * Math.sqrt(v / vmax)).toFixed(2)})`; // weight by volume
      const y0 = IY(0), y1 = IY(x);
      ctx.fillRect(X(tb), Math.min(y0, y1), bw, Math.max(1, Math.abs(y1 - y0)));
    }
    ctx.strokeStyle = C.roll; ctx.lineWidth = 1.1; ctx.beginPath();
    let pen = false;
    for (const [t, x] of roll) {
      if (x == null || t > now) { pen = false; continue; }
      const px = X(t), py = IY(x);
      if (pen) ctx.lineTo(px, py); else { ctx.moveTo(px, py); pen = true; }
    }
    ctx.stroke(); ctx.lineWidth = 1;
    ctx.restore();

    // pane titles
    const live1m = this.recentImb(60_000);
    ctx.textAlign = "left";
    ctx.fillStyle = C.title; ctx.fillText(`TAKER IMBALANCE · ${fmtBucket(bsize)} bars · line ${ROLL}-bar`, 8, iTop - GAP / 2 + 2);
    const lbl = `last 1m ${fmtPct(live1m)}`;
    ctx.fillStyle = live1m == null ? C.label : live1m >= 0 ? `rgb(${C.up})` : `rgb(${C.down})`;
    ctx.textAlign = "right"; ctx.fillText(lbl, plotW - 8, iTop - GAP / 2 + 2);
    ctx.textAlign = "left"; ctx.fillStyle = C.title; ctx.fillText("SPREAD bps", 8, sTop - GAP / 2 + 2);

    if (!isFinite(lo)) return;
    if (hi - lo < lo * 1e-6) { hi += lo * 5e-5; lo -= lo * 5e-5; }
    const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const Y = (p) => 6 + (1 - (p - lo) / (hi - lo)) * (priceH - 12);
    smax = Math.max(smax * 1.15, 1);
    const SY = (s) => sTop + 6 + (1 - s / smax) * (sH - 10);

    // price + spread grids
    const ps = niceStep(hi - lo, 5);
    for (let p = Math.ceil(lo / ps) * ps; p < hi; p += ps) {
      const y = Math.round(Y(p)) + 0.5;
      ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
      ctx.fillStyle = C.label; ctx.fillText(this.fmt(p), plotW + 6, y);
    }
    const ss = niceStep(smax, 2);
    for (let s = ss; s < smax; s += ss) {
      const y = Math.round(SY(s)) + 0.5;
      ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
      ctx.fillStyle = C.label; ctx.fillText(s.toFixed(s < 10 ? 1 : 0), plotW + 6, y);
    }

    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, plotW, priceH + 2); ctx.rect(0, sTop - 2, plotW, sH + 2); ctx.clip();

    for (let i = ti; i < tr.t.length; i++) {
      ctx.fillStyle = tr.s[i] > 0 ? C.buy : C.sell;
      ctx.fillRect(X(tr.t[i]) - 1, Y(tr.p[i]) - 1, 2, 2);
    }

    const stepLine = (vals, color, Yf) => {
      if (qi >= q.t.length) return;
      ctx.strokeStyle = color; ctx.lineWidth = 1.25; ctx.beginPath();
      let py = Yf(vals(qi));
      ctx.moveTo(Math.max(0, X(q.t[qi])), py);
      for (let i = qi + 1; i < q.t.length; i++) { const x = X(q.t[i]), y = Yf(vals(i)); ctx.lineTo(x, py); ctx.lineTo(x, y); py = y; }
      ctx.lineTo(X(now), py); ctx.stroke(); ctx.lineWidth = 1;
    };
    stepLine((i) => q.bid[i], C.bid, Y);
    stepLine((i) => q.ask[i], C.ask, Y);
    const spr = (i) => ((q.ask[i] - q.bid[i]) / ((q.ask[i] + q.bid[i]) / 2)) * 1e4;
    stepLine(spr, C.spread, SY);
    ctx.restore();

    const n = q.t.length;
    if (n) {
      const tag = (p, color, dy) => {
        const y = Y(p) + dy;
        ctx.fillStyle = color; ctx.fillRect(plotW + 1, y - 7, AXIS_W - 1, 14);
        ctx.fillStyle = C.bg; ctx.fillText(this.fmt(p), plotW + 6, y);
      };
      const by = Y(q.bid[n - 1]), ay = Y(q.ask[n - 1]);
      const sep = by - ay < 15 ? (15 - (by - ay)) / 2 : 0;
      tag(q.ask[n - 1], C.ask, -sep);
      tag(q.bid[n - 1], C.bid, sep);
    }

    // crosshair
    const m = this.mouse;
    if (m && m.x < plotW && m.y < avail) {
      ctx.strokeStyle = C.cross; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(Math.round(m.x) + 0.5, 0); ctx.lineTo(Math.round(m.x) + 0.5, avail);
      ctx.moveTo(0, Math.round(m.y) + 0.5); ctx.lineTo(plotW, Math.round(m.y) + 0.5); ctx.stroke(); ctx.setLineDash([]);
      const t = t0 + (m.x / plotW) * (t1 - t0);
      const val = m.y < priceH ? this.fmt(lo + (1 - (m.y - 6) / (priceH - 12)) * (hi - lo))
        : m.y > iTop && m.y < iTop + iH ? fmtPct((iTop + iH / 2 - m.y) / (iH / 2 - 3))
        : m.y > sTop ? (smax * (1 - (m.y - sTop - 6) / (sH - 10))).toFixed(2) : "";
      ctx.textAlign = "left";
      if (val) { ctx.fillStyle = "#252C33"; ctx.fillRect(plotW + 1, m.y - 7, AXIS_W - 1, 14); ctx.fillStyle = C.text; ctx.fillText(val, plotW + 6, m.y); }

      const lines = [[new Date(t).toISOString().slice(11, 19) + " UTC", C.text]];
      const k = lowerBound(q.t, t + 1) - 1;
      if (k >= 0) lines.push([`ask ${this.fmt(q.ask[k])}`, C.ask], [`bid ${this.fmt(q.bid[k])}`, C.bid], [`spr ${spr(k).toFixed(2)} bps`, C.text]);
      const bi = Math.floor((t - bk.start) / bsize);
      if (bi >= 0 && bi < bk.vol.length && bk.vol[bi] > 0) {
        const x = (2 * bk.buy[bi] - bk.vol[bi]) / bk.vol[bi];
        lines.push([`imb ${fmtPct(x)} (${fmtBucket(bsize)})`, x >= 0 ? `rgb(${C.up})` : `rgb(${C.down})`]);
        const r = roll[bi]?.[1];
        if (r != null) lines.push([`roll ${fmtPct(r)}`, C.text]);
      }
      if (lines.length > 1) {
        const bw2 = 136, bh = lines.length * 13 + 8;
        const bx = m.x + 12 + bw2 > plotW ? m.x - 12 - bw2 : m.x + 12, by = Math.min(Math.max(4, m.y - bh / 2), avail - bh - 4);
        ctx.fillStyle = "rgba(6,8,11,.94)"; ctx.strokeStyle = C.axis;
        ctx.fillRect(bx, by, bw2, bh); ctx.strokeRect(bx + 0.5, by + 0.5, bw2 - 1, bh - 1);
        lines.forEach(([l, c], j) => { ctx.fillStyle = c; ctx.fillText(l, bx + 8, by + 10 + j * 13); });
      }
    }
  }
}
