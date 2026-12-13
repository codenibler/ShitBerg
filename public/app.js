import { BookChart } from "./chart.js";

// ---------------------------------------------------------------- prefs
const DEFAULTS = { market: "perp", minVol: "5000000", aggrWin: "1h", scanPeriod: "7d", oiWin: "1h", span: "300", sel: { market: "perp", symbol: "BTCUSDT" } };
const P = { ...DEFAULTS, ...JSON.parse(localStorage.getItem("shitberg") || "{}") };
const save = () => localStorage.setItem("shitberg", JSON.stringify(P));
const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- format
const pct = (x, d = 2) => (x == null || !isFinite(x) ? "—" : `${x > 0 ? "+" : ""}${(x * 100).toFixed(d)}%`);
const bps = (x, d = 1) => (x == null || !isFinite(x) ? "—" : `${x > 0 ? "+" : ""}${(x * 1e4).toFixed(d)}`);
const cls = (x) => (x > 0 ? "up" : x < 0 ? "down" : "dim");
const usd = (x) => {
  if (x == null || !isFinite(x)) return "—";
  const a = Math.abs(x);
  return a >= 1e12 ? `$${(x / 1e12).toFixed(2)}T` : a >= 1e9 ? `$${(x / 1e9).toFixed(2)}B` : a >= 1e6 ? `$${(x / 1e6).toFixed(1)}M` : a >= 1e3 ? `$${(x / 1e3).toFixed(0)}K` : `$${x.toFixed(0)}`;
};
const pxDigits = (p) => (p >= 1000 ? 2 : p >= 10 ? 3 : p >= 1 ? 4 : p >= 0.01 ? 5 : p >= 0.0001 ? 7 : 9);
const price = (p) => (p == null || !isFinite(p) ? "—" : p.toFixed(pxDigits(Math.abs(p))));
const coin = (r, extra = "") => `<td class="coin">${r.base}${extra ? `<small>${extra}</small>` : ""}</td>`;
const rowAttrs = (mk, r, v = "") => `class="row${P.sel.symbol === r.symbol && P.sel.market === mk ? " sel" : ""}" data-mk="${mk}" data-sym="${r.symbol}" data-v="${typeof v === "number" ? v.toPrecision(5) : v}"`;

// Tick flashes: when a row's headline number changes between refreshes, flash it
// green (up) or red (down). Resizes re-render with equal values, so they don't flash.
const lastV = new Map();
function flashRows(el, k) {
  for (const tr of el.querySelectorAll("tr.row[data-v]")) {
    const raw = tr.dataset.v, key = `${k}:${raw[0] === "f" || raw[0] === "b" ? raw[0] : ""}${tr.dataset.sym}`;
    const v = parseFloat(raw.replace(/^[fb]/, "")), prev = lastV.get(key);
    lastV.set(key, v);
    if (prev === undefined || !isFinite(v) || !isFinite(prev) || v === prev) continue;
    tr.classList.add(v > prev ? "tick-up" : "tick-down");
  }
}
function flashEl(el, dir) {
  el.classList.remove("tick-up", "tick-down");
  void el.offsetWidth; // restart the animation
  el.classList.add(dir > 0 ? "tick-up" : "tick-down");
}

function imbBar(x) {
  const w = Math.min(1, Math.abs(x)) * 50;
  return `<span class="bar"><i class="${x >= 0 ? "up" : "down"}" style="width:${w}%"></i></span>`;
}
function spark(vals, W = 46) {
  if (!vals || vals.length < 2) return "";
  const lo = Math.min(...vals), hi = Math.max(...vals), H = 11;
  const pts = vals.map((v, i) => `${((i / (vals.length - 1)) * W).toFixed(1)},${(H - 1 - ((v - lo) / (hi - lo || 1)) * (H - 2)).toFixed(1)}`).join(" ");
  const color = vals[vals.length - 1] >= vals[0] ? "var(--up)" : "var(--down)";
  return `<svg class="spark" width="${W}" height="${H}"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1"/></svg>`;
}

// ---------------------------------------------------------------- controls
function seg(id, key, onChange) {
  const el = $(id);
  const paint = () => el.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === P[key]));
  el.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.dataset.v === P[key]) return;
    P[key] = b.dataset.v; save(); paint(); onChange();
  });
  paint();
}
function select(id, key, onChange) {
  const el = $(id);
  el.value = P[key];
  el.addEventListener("change", () => { P[key] = el.value; save(); onChange(); });
}

const api = (path) => fetch(path).then((r) => r.json());
const loaded = {};
const cache = {};

// ---------------------------------------------------------------- fit-to-panel
// Every panel shows as many rows as its box holds: no scrolling. Heights match style.css.
const ROW_H = 16, HEAD_H = 18, SECT_H = 17;
const isX = (k) => P.expanded === k;
const fit = (el, sections, perSide = 1, cap = 20) =>
  Math.max(2, Math.min(cap, Math.floor((el.clientHeight - HEAD_H - sections * SECT_H - 2) / ROW_H / perSide)));
const fitList = (el) => Math.max(3, Math.floor((el.clientHeight - HEAD_H - 2) / ROW_H));
const sect = (cols, mark, label) => `<tr class="sect"><td colspan="${cols}"><b>${mark}</b> ${label}</td></tr>`;
// Rows render a touch taller than the estimate (borders, sparklines), so after
// drawing, drop the last row of the longest section until the table fits.
function trim(el) {
  if (!el.clientHeight) return;
  for (const table of el.querySelectorAll("table")) {
    for (let guard = 0; guard < 60 && table.getBoundingClientRect().height > el.clientHeight + 0.5; guard++) {
      const groups = [[]];
      for (const tr of table.rows) {
        if (tr.classList.contains("sect")) groups.push([]);
        else if (tr.classList.contains("row")) groups[groups.length - 1].push(tr);
      }
      const longest = groups.reduce((a, g) => (g.length >= a.length ? g : a), []);
      if (longest.length <= 1) break;
      longest[longest.length - 1].remove();
    }
  }
}
const empty = (msg) => `<div class="empty">${msg}</div>`;
const td = (v, c = "") => `<td class="${c}">${v}</td>`;
const mult = (x) => (x == null || !isFinite(x) ? "—" : `${x.toFixed(1)}×`);
const countdown = (t) => {
  const s = Math.max(0, Math.round((t - Date.now()) / 1000));
  return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
};

// ---------------------------------------------------------------- AGGR
const WLAB = { "15m": "15M", "1h": "1H", "4h": "4H", "24h": "24H", "7d": "1W", "30d": "1M" };
function renderAggr() {
  const d = cache.aggr, el = $("aggrBody");
  if (!d) return;
  $("aggrNote").textContent = `${d.count} coins`;
  if (!d.count) return (el.innerHTML = empty("no taker data yet, first pass takes a minute or two"));
  const W = WLAB[P.aggrWin] ?? P.aggrWin.toUpperCase();
  if (!isX("aggr")) {
    const n = fit(el, 2, 2);
    const rows = (list) => list.slice(0, n).map((r, i) => `<tr ${rowAttrs(P.market, r, r.imb)}><td>${i + 1}</td>${coin(r)}<td class="${cls(r.imb)}">${pct(r.imb, 1)}${imbBar(r.imb)}</td>${td(usd(r.buy), "dim")}${td(usd(r.sell), "dim")}${td(pct(r.ret), cls(r.ret))}${td(usd(r.vol24), "dim")}</tr>`).join("");
    el.innerHTML = `<table><tr><th></th><th class="coin">COIN</th><th>IMB</th><th>BUY</th><th>SELL</th><th>RET ${W}</th><th>VOL24</th></tr>
      ${sect(7, "▲", "BUYERS LIFTING")}${rows(d.top)}${sect(7, "▼", "SELLERS HITTING")}${rows(d.bottom)}</table>`;
    return;
  }
  // Expanded: every window's imbalance side by side, volume pace, price.
  const n = fit(el, 2, 2, 40);
  const wins = ["15m", "1h", "4h", "24h", "7d", "30d"];
  const rows = (list) => list.slice(0, n).map((r, i) => `<tr ${rowAttrs(P.market, r, r.imb)}><td>${i + 1}</td>${coin(r)}<td class="${cls(r.imb)}">${pct(r.imb, 1)}${imbBar(r.imb)}</td>
    ${wins.map((w) => td(pct(r.imbs?.[w], 1), (w === P.aggrWin ? "cur " : "") + cls(r.imbs?.[w]))).join("")}
    ${td(usd(r.buy), "dim")}${td(usd(r.sell), "dim")}${td(mult(r.pace), r.pace > 2 ? "askc" : "dim")}${td(pct(r.ret), cls(r.ret))}${td(pct(r.chg24), cls(r.chg24))}${td(price(r.last))}${td(usd(r.vol24), "dim")}</tr>`).join("");
  el.innerHTML = `<table><tr><th></th><th class="coin">COIN</th><th>IMB ${W}</th>${wins.map((w) => `<th>${WLAB[w]}</th>`).join("")}<th>BUY ${W}</th><th>SELL ${W}</th><th title="window volume vs its 24h average pace">PACE</th><th>RET ${W}</th><th>CHG 24H</th><th>LAST</th><th>VOL24</th></tr>
    ${sect(16, "▲", "BUYERS LIFTING")}${rows(d.top)}${sect(16, "▼", "SELLERS HITTING")}${rows(d.bottom)}</table>`;
}

// ---------------------------------------------------------------- SCAN
function renderScan() {
  const d = cache.scan, el = $("scanBody");
  if (!d) return;
  $("scanNote").textContent = d.universe ? `${d.universe} coins < ${usd(d.mcapCeiling)}` : "";
  if (!d.rows.length) return (el.innerHTML = empty("waiting for market caps and daily closes (~1–2 min)"));
  const lbl = P.scanPeriod === "7d" ? "7D" : "30D";
  const list = d.rows.slice(0, fitList(el));
  if (!isX("scan")) {
    el.innerHTML = `<table><tr><th></th><th class="coin">COIN</th><th>MCAP</th><th>RET ${lbl}</th><th>${lbl}</th><th>VOL24</th></tr>
      ${list.map((r, i) => `<tr ${rowAttrs(P.market, r, r.ret)} title="${r.name} · CG rank #${r.rank}"><td>${i + 1}</td>${coin(r, "#" + r.rank)}${td(usd(r.mcap), "dim")}${td(pct(r.ret, 1), cls(r.ret))}<td>${spark(r.spark)}</td>${td(usd(r.vol24), "dim")}</tr>`).join("")}</table>`;
    return;
  }
  // Expanded: both horizons, 30-day path, liquidity against size.
  el.innerHTML = `<table><tr><th></th><th class="coin">COIN</th><th class="coin">NAME</th><th>RANK</th><th>MCAP</th><th>LAST</th><th>CHG 24H</th><th>RET 7D</th><th>RET 30D</th><th>30D PATH</th><th>VOL24</th><th title="24h volume / market cap">TURNOVER</th></tr>
    ${list.map((r, i) => `<tr ${rowAttrs(P.market, r, r.ret)}><td>${i + 1}</td>${coin(r)}<td class="coin dim name">${r.name}</td>${td("#" + r.rank, "dimmer")}${td(usd(r.mcap), "dim")}${td(price(r.last))}${td(pct(r.chg24, 1), cls(r.chg24))}
      ${td(pct(r.ret7, 1), (P.scanPeriod === "7d" ? "cur " : "") + cls(r.ret7))}${td(pct(r.ret30, 1), (P.scanPeriod === "30d" ? "cur " : "") + cls(r.ret30))}<td>${spark(r.closes, 120)}</td>${td(usd(r.vol24), "dim")}${td(pct(r.vol24 / r.mcap, 0), r.vol24 > r.mcap ? "askc" : "dim")}</tr>`).join("")}</table>`;
}

// ---------------------------------------------------------------- FUND
function renderFund() {
  const d = cache.fund, el = $("fundBody");
  if (!d) return;
  const x = isX("fund");
  const n = fit(el, 2, 2, x ? 40 : 20);
  const fRows = (list) => list.slice(0, n).map((r) => `<tr ${rowAttrs("perp", r, "f" + r.rate)}>${coin(r)}${td(pct(r.rate, x ? 4 : 3), cls(r.rate))}${td(r.hours + "h", "dimmer")}${td(pct(r.apr, 0), cls(r.apr))}${x ? td(countdown(r.next), "dim") + td(bps(r.basisSpot), cls(r.basisSpot)) + td(usd(r.oiUsd), "dim") + td(usd(r.vol24), "dim") : ""}</tr>`).join("");
  const bRows = (list) => list.slice(0, n).map((r) => `<tr ${rowAttrs("perp", r, "b" + r.basisSpot)}>${coin(r)}${td(bps(r.basisSpot), cls(r.basisSpot))}${td(bps(r.basisIdx), cls(r.basisIdx))}${x ? td(price(r.mark)) + td(pct(r.apr, 0), cls(r.apr)) + td(usd(r.vol24), "dim") : ""}</tr>`).join("");
  const fCols = x ? 8 : 4, bCols = x ? 6 : 3;
  el.innerHTML = `<div class="split">
    <table class="nonum"><tr><th class="coin">FUNDING</th><th>RATE</th><th>INT</th><th>APR</th>${x ? "<th>NEXT</th><th>BASIS bps</th><th>OI</th><th>VOL24</th>" : ""}</tr>
      ${sect(fCols, "▲", "LONGS PAY")}${fRows(d.funding.top)}${sect(fCols, "▼", "SHORTS PAY")}${fRows(d.funding.bottom)}</table>
    <table class="nonum"><tr><th class="coin">BASIS</th><th>P−SPOT</th><th>M−IDX</th>${x ? "<th>MARK</th><th>FUND APR</th><th>VOL24</th>" : ""}</tr>
      ${sect(bCols, "▲", "PREMIUM bps")}${bRows(d.basis.top)}${sect(bCols, "▼", "DISCOUNT bps")}${bRows(d.basis.bottom)}</table></div>`;
}

// ---------------------------------------------------------------- OI
const READS = {
  "1,1": ["LONGS IN", "up"], "-1,1": ["SHORTS IN", "down"], "1,-1": ["SHORT COVER", "dim"], "-1,-1": ["LONG UNWIND", "dim"],
};
function renderOI() {
  const d = cache.oi, el = $("oiBody");
  if (!d) return;
  if (!d.rows.length) return (el.innerHTML = empty("collecting open interest history (~3 min)"));
  const w = P.oiWin.toUpperCase();
  const read = (r) => { const [t, c] = r.ret == null ? ["—", "dimmer"] : READS[`${Math.sign(r.ret) || 1},${Math.sign(r.doi) || 1}`]; return td(t, "read " + c); };
  const list = d.rows.slice(0, fitList(el));
  if (!isX("oi")) {
    el.innerHTML = `<table><tr><th></th><th class="coin">COIN</th><th>ΔOI ${w}</th><th>ΔPX ${w}</th><th>OI</th><th>READ</th></tr>
      ${list.map((r, i) => `<tr ${rowAttrs("perp", r, r.doi)}><td>${i + 1}</td>${coin(r)}${td(pct(r.doi, 1), cls(r.doi))}${td(pct(r.ret, 1), cls(r.ret))}${td(usd(r.oiUsd), "dim")}${read(r)}</tr>`).join("")}</table>`;
    return;
  }
  const dcol = (k, lbl) => (r) => td(pct(r[k], 1), (P.oiWin === lbl ? "cur " : "") + cls(r[k]));
  el.innerHTML = `<table><tr><th></th><th class="coin">COIN</th><th>ΔOI 1H</th><th>ΔOI 4H</th><th>ΔOI 24H</th><th>ΔPX ${w}</th><th>CHG 24H</th><th>LAST</th><th>OI</th><th title="open interest / 24h volume">OI/VOL</th><th>FUND APR</th><th>READ ${w}</th></tr>
    ${list.map((r, i) => `<tr ${rowAttrs("perp", r, r.doi)}><td>${i + 1}</td>${coin(r)}${dcol("d1h", "1h")(r)}${dcol("d4h", "4h")(r)}${dcol("d24h", "24h")(r)}${td(pct(r.ret, 1), cls(r.ret))}${td(pct(r.chg24, 1), cls(r.chg24))}${td(price(r.last))}${td(usd(r.oiUsd), "dim")}${td(mult(r.oiUsd / r.vol24), "dim")}${r.rate == null ? td("—") : td(pct(r.rate * (24 / r.hours) * 365, 0), cls(r.rate))}${read(r)}</tr>`).join("")}</table>`;
}

async function loadAggr() { cache.aggr = await api(`/api/aggression?market=${P.market}&window=${P.aggrWin}&minVol=${P.minVol}`); loaded.aggr = Date.now(); draw("aggr"); }
async function loadScan() { cache.scan = await api(`/api/scanner?market=${P.market}&period=${P.scanPeriod}`); loaded.scan = Date.now(); draw("scan"); }
async function loadFund() { cache.fund = await api(`/api/funding?minVol=${P.minVol}`); loaded.fund = Date.now(); draw("fund"); }
async function loadOI() { cache.oi = await api(`/api/oi?window=${P.oiWin}&minVol=${P.minVol}`); loaded.oi = Date.now(); draw("oi"); }

const RENDER = { aggr: [renderAggr, "aggrBody"], scan: [renderScan, "scanBody"], fund: [renderFund, "fundBody"], oi: [renderOI, "oiBody"] };
const draw = (k) => { const [fn, id] = RENDER[k]; fn(); trim($(id)); flashRows($(id), k); };
for (const k of Object.keys(RENDER)) {
  const el = $(RENDER[k][1]);
  let size = "";
  new ResizeObserver(() => { const s = `${el.clientWidth}x${el.clientHeight}`; if (s !== size) { size = s; draw(k); } }).observe(el);
}

// ---------------------------------------------------------------- expand / fullscreen
// Click a panel header (or its code in the top bar) to expand it inside the layout;
// the coin chart's header fills the window. Typed commands: "AGGR F" fills the window,
// "AGGR" + Enter expands, "DES PEPE" + Enter loads a coin. Esc returns to the layout.
const PANEL_KEY = { "p-aggr": "aggr", "p-scan": "scan", "p-fund": "fund", "p-oi": "oi", "p-detail": "des" };
function setExpanded(k, full = false) {
  P.expanded = k; P.full = !!(k && full);
  const main = document.querySelector(".main");
  if (k) main.dataset.exp = k; else delete main.dataset.exp;
  for (const [id, key] of Object.entries(PANEL_KEY)) {
    $(id).classList.toggle("exp", key === k);
    $(id).classList.toggle("full", key === k && P.full);
    $(id).querySelector(".xbtn").textContent = key === k ? "⤡" : "⤢";
  }
  document.querySelectorAll(".fkeys [data-k]").forEach((s) => s.classList.toggle("on", s.dataset.k === k));
  // "Full" pins the panel over the whole browser window (no browser fullscreen mode).
  if (P.full) document.body.dataset.full = ""; else delete document.body.dataset.full;
}
for (const [id, key] of Object.entries(PANEL_KEY)) {
  const head = $(id).querySelector(".phead");
  head.insertAdjacentHTML("beforeend", `<button class="xbtn" title="expand / collapse (Esc) · type ${key.toUpperCase()} F for full screen">⤢</button>`);
  head.addEventListener("click", (e) => {
    if (e.target.closest(".seg, select")) return;
    setExpanded(P.expanded === key ? null : key, key === "des");
  });
}
document.querySelectorAll(".fkeys [data-k]").forEach((s) => s.addEventListener("click", () => setExpanded(P.expanded === s.dataset.k ? null : s.dataset.k, s.dataset.k === "des")));

// ---------------------------------------------------------------- command line
const CODES = { AGGR: "aggr", SCAN: "scan", FUND: "fund", OI: "oi", DES: "des" };
// "<VENUE> O" opens the venue in a new tab.
const LINKS = {
  OKX: "https://my.okx.com/es-es/account/users",
  HYPE: "https://app.hyperliquid.xyz/trade",
};
let cmd = "", cmdTimer = 0;
let noteTimer = 0;
function paintCmd(flash = "", note = "") {
  const el = $("cmd");
  clearTimeout(noteTimer);
  if (note) noteTimer = setTimeout(() => { if (!cmd) paintCmd(); }, 3000);
  el.innerHTML = cmd ? `<b>›</b> ${cmd}<i>▌</i>`
    : note ? `<b>›</b> <em>${note}</em>`
    : `<b>›</b> <span>DES coin · AGGR F · SCAN F · FUND F · OI F · DES F · OKX O · HYPE O</span>`;
  el.className = `cmd${cmd ? " typing" : ""}${flash ? " " + flash : ""}`;
}
let desFTimer = 0;
async function loadCoin(q, full) {
  const r = await api(`/api/resolve?q=${encodeURIComponent(q)}&market=${P.market}`).catch(() => null);
  if (!r) { cmd = ""; paintCmd("bad", `no coin ${q}`); return; }
  selectSymbol(r.market, r.symbol);
  if (full) setExpanded("des", true);
  paintCmd("ok", `${r.base} ${r.market.toUpperCase()}`);
}
function runCmd(final) {
  clearTimeout(desFTimer);
  const t = cmd.trim();
  // DES <coin> [F] + Enter: load that coin (and fill the window with F)
  const d = t.match(/^DES\s+([A-Z0-9]+?)(?:\s+(F))?$/);
  if (d && d[1] !== "F") {
    if (!final) return false;
    cmd = ""; paintCmd();
    loadCoin(d[1], !!d[2]);
    return true;
  }
  // "DES F" waits a beat so coins starting with F (DES FIL) can still be typed
  if (!final && /^DES\s*F$/.test(t)) {
    desFTimer = setTimeout(() => { if (/^DES\s*F$/.test(cmd.trim())) runCmd(true); }, 550);
    return false;
  }
  const o = t.match(/^(OKX|HYPE)\s*(O?)$/);
  if (o && (o[2] || final)) {
    window.open(LINKS[o[1]], "_blank", "noopener");
    cmd = ""; paintCmd("ok");
    return true;
  }
  if (o) return false;
  const m = t.match(/^(AGGR|SCAN|FUND|OI|DES)\s*(F?)$/);
  if (!m) { if (final) { cmd = ""; paintCmd("bad"); } return false; }
  if (!m[2] && !final) return false; // bare code waits for Enter (or an F)
  const k = CODES[m[1]];
  setExpanded(k, !!m[2] || k === "des");
  cmd = ""; paintCmd("ok");
  return true;
}
document.addEventListener("keydown", (e) => {
  if (e.target.closest?.("select, input, textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "Escape") {
    if (cmd) { cmd = ""; paintCmd(); }
    else if (P.expanded) setExpanded(null);
    return;
  }
  if (e.key === "Enter") { if (cmd) { runCmd(true); e.preventDefault(); } return; }
  if (e.key === "Backspace") { if (cmd) { cmd = cmd.slice(0, -1); paintCmd(); e.preventDefault(); } return; }
  if (!/^[a-zA-Z0-9 ]$/.test(e.key) || (e.key === " " && !cmd)) return;
  e.preventDefault();
  cmd = (cmd + e.key.toUpperCase()).slice(-24);
  paintCmd();
  runCmd(false);
  clearTimeout(cmdTimer);
  cmdTimer = setTimeout(() => { cmd = ""; paintCmd(); }, 5000);
});
paintCmd();
setExpanded(null);

// ---------------------------------------------------------------- detail
const chart = new BookChart($("chart"));
chart.setSpan(+P.span);
let sockets = [], wsGen = 0, live = { bid: null, ask: null, last: null }, detail = null, prevPx = null;

function stat(label, value, c = "") { return `<div class="stat"><span>${label}</span><b class="${c}">${value}</b></div>`; }

function renderStats() {
  if (!detail) return;
  const { bid, ask } = live;
  const spr = bid && ask ? (ask - bid) / ((ask + bid) / 2) : null;
  const t = detail.ticker, tk = detail.taker || {}, mc = detail.mcap;
  const imb = (w) => (tk[w] ? stat(`IMB ${w.toUpperCase()}`, pct(tk[w].imb, 1), cls(tk[w].imb)) : stat(`IMB ${w.toUpperCase()}`, "—"));
  let cells = [
    stat("BID", price(bid), "bidc"), stat("ASK", price(ask), "askc"), stat("SPREAD", spr == null ? "—" : `${(spr * 1e4).toFixed(2)} bps`), stat("VOL 24H", usd(t?.quoteVol)),
    imb("15m"), imb("1h"), imb("4h"), imb("24h"),
  ];
  if (detail.market === "perp") {
    const p = detail.premium;
    cells.push(
      stat(`FUNDING / ${detail.fundingHours}H`, p ? pct(p.rate, 4) : "—", p ? cls(p.rate) : ""),
      stat("FUND APR", p ? pct(p.rate * (24 / detail.fundingHours) * 365, 1) : "—", p ? cls(p.rate) : ""),
      stat("OPEN INT", detail.oi ? `${usd(detail.oi.oiUsd)} <span class="${cls(detail.oi.d24h)}">${pct(detail.oi.d24h, 1)}</span>` : "—"),
      stat("MCAP", mc ? `${usd(mc.mcap)} <span class="dimmer">#${mc.rank}</span>` : "—"),
    );
  } else {
    cells.push(stat("24H HIGH", price(t?.high)), stat("24H LOW", price(t?.low)), stat("MCAP", mc ? usd(mc.mcap) : "—"), stat("CG RANK", mc ? `#${mc.rank}` : "—"));
  }
  $("dStats").innerHTML = cells.join("");
  const last = live.last ?? t?.last;
  if (prevPx != null && last != null && last !== prevPx) flashEl($("dPx"), last - prevPx);
  prevPx = last;
  $("dPx").textContent = price(last);
  if (t) { const c = t.changePct / 100; $("dChg").className = `chg ${cls(c)}`; $("dChg").textContent = `${pct(c)} 24h`; }
}

async function loadDetail() {
  const { market, symbol } = P.sel;
  const d = await api(`/api/detail?market=${market}&symbol=${symbol}`);
  if (d.error || P.sel.symbol !== symbol || P.sel.market !== market) return;
  detail = d;
  $("dName").textContent = d.mcap?.name ?? "";
  renderStats();
}

async function selectSymbol(market, symbol) {
  P.sel = { market, symbol }; save();
  document.querySelectorAll("tr.row").forEach((tr) => tr.classList.toggle("sel", tr.dataset.sym === symbol && tr.dataset.mk === market));
  $("dSym").textContent = symbol.replace(/USDT$/, "");
  $("dMk").textContent = market.toUpperCase();
  $("dName").textContent = ""; $("dPx").textContent = "—"; $("dChg").textContent = "";
  detail = null; live = { bid: null, ask: null, last: null }; prevPx = null;
  chart.reset();
  const gen = ++wsGen;
  closeSockets();
  $("chartMsg").textContent = "loading tape…";

  const [trades, klines] = await Promise.all([api(`/api/trades?market=${market}&symbol=${symbol}`), api(`/api/klines?market=${market}&symbol=${symbol}`), loadDetail()]);
  if (gen !== wsGen) return;
  if (Array.isArray(klines)) chart.setKlines(klines);
  if (Array.isArray(trades) && trades.length) {
    const p0 = trades[trades.length - 1][1];
    chart.fmt = (p) => p.toFixed(pxDigits(p0));
    for (const [t, p, qty, s] of trades) chart.addTrade(t, p, s, qty);
    live.last = p0;
  }
  $("chartMsg").textContent = "bid/ask from open · tape: last 1000 prints · 1H imbalance: 1m bars";
  openSocket(market, symbol, gen);
  renderStats();
}

// Binance splits USD-M futures streams: quotes on /public, trades on /market.
function streamUrls(market, symbol) {
  const s = symbol.toLowerCase();
  return market === "perp"
    ? [`wss://fstream.binance.com/public/stream?streams=${s}@bookTicker`, `wss://fstream.binance.com/market/stream?streams=${s}@aggTrade`]
    : [`wss://stream.binance.com:9443/stream?streams=${s}@bookTicker/${s}@aggTrade`];
}

let lastPaint = 0;
function onTick(data) {
  if (data.e === "aggTrade") {
    live.last = +data.p;
    chart.addTrade(data.T, +data.p, data.m ? -1 : 1, +data.q);
  } else if (data.b !== undefined && data.a !== undefined) {
    live.bid = +data.b; live.ask = +data.a;
    chart.addQuote(Date.now(), live.bid, live.ask);
  }
  const now = performance.now();
  if (now - lastPaint > 250) { lastPaint = now; renderStats(); }
}

function paintWs() {
  const open = sockets.filter((w) => w.readyState === 1).length;
  $("wsState").innerHTML = open === sockets.length && open ? `<span style="color:var(--signal)">●</span> ws live` : open ? "ws partial" : "ws connecting";
}

function openSocket(market, symbol, gen) {
  sockets = streamUrls(market, symbol).map((url, i) => connect(url, gen, i, 0));
  paintWs();
}

function connect(url, gen, slot, attempt) {
  const w = new WebSocket(url);
  w.onopen = () => { attempt = 0; paintWs(); };
  w.onmessage = (ev) => { if (gen === wsGen) onTick(JSON.parse(ev.data).data); };
  w.onclose = () => {
    if (gen !== wsGen) return;
    paintWs();
    setTimeout(() => { if (gen === wsGen) { sockets[slot] = connect(url, gen, slot, attempt + 1); paintWs(); } }, Math.min(15000, 1000 * 2 ** attempt));
  };
  return w;
}

function closeSockets() {
  for (const w of sockets) { w.onclose = null; w.close(); }
  sockets = [];
}

// ---------------------------------------------------------------- status, clock, ages
async function loadStatus() {
  try {
    const s = await api("/api/status");
    const errs = Object.keys(s.errors);
    $("live").className = `live ${errs.length ? "warn" : "ok"}`;
    $("live").querySelector("span").textContent = errs.length ? `degraded: ${errs.join(", ")}` : "live";
    $("footStatus").innerHTML = `universe <b>${s.symbols.perp}</b> perps · <b>${s.symbols.spot}</b> spot · taker <b>${s.taker.perp}</b>/<b>${s.taker.spot}</b> · mcap <b>${s.mcap}</b> · OI <b>${s.oi}</b>`;
  } catch {
    $("live").className = "live"; $("live").querySelector("span").textContent = "server offline";
  }
}
function tick() {
  $("clock").textContent = new Date().toISOString().slice(11, 19) + " UTC";
  document.querySelectorAll("[data-age]").forEach((el) => {
    const t = loaded[el.dataset.age];
    el.textContent = t ? `${Math.round((Date.now() - t) / 1000)}s` : "";
  });
}

// ---------------------------------------------------------------- wire up
const safe = (fn) => () => fn().catch((e) => console.warn(e));
const refreshAll = () => [loadAggr, loadScan, loadFund, loadOI].forEach((f) => safe(f)());

seg("marketSeg", "market", () => { safe(loadAggr)(); safe(loadScan)(); });
seg("aggrWin", "aggrWin", safe(loadAggr));
seg("oiWin", "oiWin", safe(loadOI));
seg("spanSeg", "span", () => chart.setSpan(+P.span));
select("scanPeriod", "scanPeriod", safe(loadScan));
select("minVol", "minVol", () => { safe(loadAggr)(); safe(loadFund)(); safe(loadOI)(); });

document.querySelector(".grid").addEventListener("click", (e) => {
  const tr = e.target.closest("tr.row");
  if (tr) selectSymbol(tr.dataset.mk, tr.dataset.sym);
});

refreshAll();
loadStatus();
selectSymbol(P.sel.market, P.sel.symbol);
setInterval(refreshAll, 15_000);
setInterval(loadStatus, 5_000);
setInterval(safe(loadDetail), 10_000);
setInterval(tick, 1000);
tick();
