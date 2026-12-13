// Data engine: pulls Binance (spot + USDT-M perps) and CoinGecko on fixed
// schedules, keeps everything in memory, and exposes computed panels.

import { getJSON, pool, sleep } from "./http";

export type Market = "perp" | "spot";

const SPOT = "https://api.binance.com";
const FAPI = "https://fapi.binance.com";
const CG = "https://api.coingecko.com/api/v3";

// Bases that are not "coins" for ranking purposes.
const EXCLUDE_BASES = new Set([
  "USDC", "FDUSD", "TUSD", "USDP", "DAI", "BUSD", "EUR", "EURI", "AEUR", "USDE", "USD1", "XUSD", "BFUSD", "RLUSD", "PAXG", "XAUT",
]);

// ---------------------------------------------------------------- state

interface SymbolInfo { symbol: string; base: string; }
interface Ticker { last: number; changePct: number; quoteVol: number; high: number; low: number; }
interface WindowStat { vol: number; buy: number; imb: number; ret: number; }
type Windows = Record<string, WindowStat>;

const WINDOWS: Record<string, number> = { "15m": 3, "1h": 12, "4h": 48, "24h": 288, "7d": 2016, "30d": 8640 }; // in 5m bars
const LONG: Record<string, number> = { "7d": 42, "30d": 180 }; // in 4h bars

const S = {
  symbols: { perp: [] as SymbolInfo[], spot: [] as SymbolInfo[] },
  tickers: { perp: new Map<string, Ticker>(), spot: new Map<string, Ticker>() },
  taker: { perp: new Map<string, Windows>(), spot: new Map<string, Windows>() },
  takerLong: { perp: new Map<string, Windows>(), spot: new Map<string, Windows>() }, // 7d / 30d from 4h bars
  daily: { perp: new Map<string, number[]>(), spot: new Map<string, number[]>() },
  premium: new Map<string, { mark: number; index: number; rate: number; next: number }>(),
  fundingHours: new Map<string, number>(),
  oi: new Map<string, { oi: number; oiUsd: number; d1h: number | null; d4h: number | null; d24h: number | null }>(),
  mcap: new Map<string, { id: string; name: string; mcap: number; rank: number }>(), // keyed by lowercase symbol
  updated: {} as Record<string, number>,
  errors: {} as Record<string, string>,
};

// ---------------------------------------------------------------- loops

function every(name: string, ms: number, fn: () => Promise<void>, delay = 0) {
  const run = async () => {
    const t0 = Date.now();
    try {
      await fn();
      S.updated[name] = Date.now();
      delete S.errors[name];
    } catch (e) {
      S.errors[name] = (e as Error).message;
      console.error(`[${name}]`, (e as Error).message);
    }
    setTimeout(run, Math.max(5_000, ms - (Date.now() - t0)));
  };
  setTimeout(run, delay);
}

async function loadExchangeInfo() {
  const [f, s] = await Promise.all([
    getJSON(`${FAPI}/fapi/v1/exchangeInfo`),
    getJSON(`${SPOT}/api/v3/exchangeInfo?permissions=SPOT`),
  ]);
  S.symbols.perp = f.symbols
    .filter((x: any) => x.contractType === "PERPETUAL" && x.quoteAsset === "USDT" && x.status === "TRADING")
    .map((x: any) => ({ symbol: x.symbol, base: x.baseAsset }))
    .filter((x: SymbolInfo) => !EXCLUDE_BASES.has(x.base));
  S.symbols.spot = s.symbols
    .filter((x: any) => x.quoteAsset === "USDT" && x.status === "TRADING" && x.isSpotTradingAllowed)
    .map((x: any) => ({ symbol: x.symbol, base: x.baseAsset }))
    .filter((x: SymbolInfo) => !EXCLUDE_BASES.has(x.base));
}

async function loadTickers() {
  const [f, s] = await Promise.all([getJSON<any[]>(`${FAPI}/fapi/v1/ticker/24hr`), getJSON<any[]>(`${SPOT}/api/v3/ticker/24hr`)]);
  const put = (m: Map<string, Ticker>, rows: any[]) => {
    for (const r of rows)
      m.set(r.symbol, { last: +r.lastPrice, changePct: +r.priceChangePercent, quoteVol: +r.quoteVolume, high: +r.highPrice, low: +r.lowPrice });
  };
  put(S.tickers.perp, f);
  put(S.tickers.spot, s);
}

// Taker imbalance from 5m klines: index 7 = quote volume, 10 = taker buy quote volume.
async function loadTaker(market: Market) {
  const base = market === "perp" ? `${FAPI}/fapi/v1/klines` : `${SPOT}/api/v3/klines`;
  const list = S.symbols[market].filter((x) => (S.tickers[market].get(x.symbol)?.quoteVol ?? 0) >= 250_000);
  await pool(list, 6, async ({ symbol }) => {
    const k = await getJSON<any[]>(`${base}?symbol=${symbol}&interval=5m&limit=288`);
    if (!k.length) return;
    const w: Windows = {};
    for (const [name, n] of Object.entries(WINDOWS)) if (!(name in LONG)) w[name] = windowStat(k.slice(-n));
    S.taker[market].set(symbol, w);
  });
}

function windowStat(bars: any[]): WindowStat {
  let vol = 0, buy = 0;
  for (const b of bars) { vol += +b[7]; buy += +b[10]; }
  const open = +bars[0][1], close = +bars[bars.length - 1][4];
  return { vol, buy, imb: vol > 0 ? (2 * buy - vol) / vol : 0, ret: open > 0 ? close / open - 1 : 0 };
}

// 1W and 1M windows from 4h klines (180 bars = 30 days); refreshed slowly since they move slowly.
async function loadTakerLong(market: Market) {
  const base = market === "perp" ? `${FAPI}/fapi/v1/klines` : `${SPOT}/api/v3/klines`;
  const list = S.symbols[market].filter((x) => (S.tickers[market].get(x.symbol)?.quoteVol ?? 0) >= 250_000);
  await pool(list, 4, async ({ symbol }) => {
    const k = await getJSON<any[]>(`${base}?symbol=${symbol}&interval=4h&limit=180`);
    if (!k.length) return;
    const w: Windows = {};
    for (const [name, n] of Object.entries(LONG)) w[name] = windowStat(k.slice(-n));
    S.takerLong[market].set(symbol, w);
  });
}

function takerAll(market: Market, symbol: string): Windows | undefined {
  const a = S.taker[market].get(symbol), b = S.takerLong[market].get(symbol);
  return a || b ? { ...a, ...b } : undefined;
}

// Daily closes for the scanner: only for coins in the bottom half of market cap.
async function loadDaily(market: Market) {
  const base = market === "perp" ? `${FAPI}/fapi/v1/klines` : `${SPOT}/api/v3/klines`;
  const universe = scannerUniverse(market);
  await pool(universe, 6, async ({ symbol }) => {
    const k = await getJSON<any[]>(`${base}?symbol=${symbol}&interval=1d&limit=31`);
    S.daily[market].set(symbol, k.map((b) => +b[4]));
  });
}

async function loadPremium() {
  const rows = await getJSON<any[]>(`${FAPI}/fapi/v1/premiumIndex`);
  for (const r of rows)
    S.premium.set(r.symbol, { mark: +r.markPrice, index: +r.indexPrice, rate: +r.lastFundingRate, next: +r.nextFundingTime });
}

async function loadFundingInfo() {
  const rows = await getJSON<any[]>(`${FAPI}/fapi/v1/fundingInfo`);
  S.fundingHours.clear();
  for (const r of rows) S.fundingHours.set(r.symbol, +r.fundingIntervalHours);
}

// Open interest history: /futures/data is limited to 1000 requests / 5 min per IP.
async function loadOI() {
  const list = S.symbols.perp.filter((x) => (S.tickers.perp.get(x.symbol)?.quoteVol ?? 0) >= 1_000_000);
  await pool(list, 3, async ({ symbol }) => {
    const h = await getJSON<any[]>(`${FAPI}/futures/data/openInterestHist?symbol=${symbol}&period=1h&limit=25`);
    if (!h.length) return;
    const last = h[h.length - 1];
    const at = (n: number) => (h.length > n ? +h[h.length - 1 - n].sumOpenInterest : null);
    const pct = (prev: number | null) => (prev && prev > 0 ? +last.sumOpenInterest / prev - 1 : null);
    S.oi.set(symbol, { oi: +last.sumOpenInterest, oiUsd: +last.sumOpenInterestValue, d1h: pct(at(1)), d4h: pct(at(4)), d24h: pct(at(24)) });
    await sleep(150);
  });
}

// CoinGecko: top ~1500 coins by market cap. When several coins share a ticker,
// keep the largest; that is almost always the one Binance lists.
async function loadMcap() {
  const next = new Map<string, { id: string; name: string; mcap: number; rank: number }>();
  for (let page = 1; page <= 6; page++) {
    const rows = await getJSON<any[]>(`${CG}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${page}`, 6);
    for (const r of rows) {
      if (!r.market_cap) continue;
      const k = String(r.symbol).toLowerCase();
      const cur = next.get(k);
      if (!cur || r.market_cap > cur.mcap) next.set(k, { id: r.id, name: r.name, mcap: r.market_cap, rank: r.market_cap_rank });
    }
    await sleep(4000);
  }
  if (next.size > 500) S.mcap = next;
}

// ---------------------------------------------------------------- helpers

// Futures multiplier tickers: 1000PEPE, 1000000MOG, 1MBABYDOGE -> PEPE, MOG, BABYDOGE.
function cgFor(base: string) {
  const b = base.toLowerCase();
  if (S.mcap.has(b)) return S.mcap.get(b)!;
  const stripped = b.replace(/^(1000000|100000|10000|1000|1m)/, "");
  return stripped !== b ? S.mcap.get(stripped) : undefined;
}

function scannerUniverse(market: Market) {
  const rows = S.symbols[market]
    .map((x) => ({ ...x, cg: cgFor(x.base) }))
    .filter((x) => x.cg)
    .sort((a, b) => b.cg!.mcap - a.cg!.mcap);
  return rows.slice(Math.floor(rows.length / 2));
}


// ---------------------------------------------------------------- panels

export function aggression(market: Market, window: string, minVol: number, n = 40) {
  const rows = [];
  for (const { symbol, base } of S.symbols[market]) {
    const t = S.tickers[market].get(symbol);
    const all = takerAll(market, symbol);
    const w = all?.[window];
    if (!t || !w || t.quoteVol < minVol || w.vol <= 0) continue;
    const imbs = Object.fromEntries(Object.entries(all!).map(([k, v]) => [k, v.imb]));
    // how heavy this window's volume is against the 24h average pace
    const pace = all!["24h"]?.vol > 0 ? (w.vol / all!["24h"].vol) * (288 / WINDOWS[window]) : null;
    rows.push({ symbol, base, imb: w.imb, imbs, buy: w.buy, sell: w.vol - w.buy, vol: w.vol, pace, ret: w.ret, last: t.last, chg24: t.changePct / 100, vol24: t.quoteVol });
  }
  rows.sort((a, b) => b.imb - a.imb);
  return { window, count: rows.length, top: rows.slice(0, n), bottom: rows.slice(-n).reverse() };
}

export function scanner(market: Market, period: "7d" | "30d", n = 150) {
  const back = period === "7d" ? 7 : 30;
  const universe = scannerUniverse(market);
  const rows = [];
  for (const { symbol, base, cg } of universe) {
    const c = S.daily[market].get(symbol);
    if (!c || c.length < back + 1) continue;
    const now = c[c.length - 1], then = c[c.length - 1 - back];
    if (!(then > 0)) continue;
    const t = S.tickers[market].get(symbol);
    const r = (k: number) => (c.length > k && c[c.length - 1 - k] > 0 ? now / c[c.length - 1 - k] - 1 : null);
    rows.push({
      symbol, base, name: cg!.name, mcap: cg!.mcap, rank: cg!.rank, ret: now / then - 1, ret7: r(7), ret30: r(30),
      chg24: t ? t.changePct / 100 : null, last: t?.last ?? now, vol24: t?.quoteVol ?? 0, spark: c.slice(-(back + 1)), closes: c,
    });
  }
  rows.sort((a, b) => Math.abs(b.ret) - Math.abs(a.ret));
  const cutoff = universe.length ? universe[0].cg!.mcap : 0;
  return { period, universe: universe.length, ranked: rows.length, mcapCeiling: cutoff, rows: rows.slice(0, n) };
}

export function funding(minVol: number, n = 40) {
  const rows = [];
  const spotTrading = new Set(S.symbols.spot.map((x) => x.symbol));
  for (const { symbol, base } of S.symbols.perp) {
    const p = S.premium.get(symbol);
    const t = S.tickers.perp.get(symbol);
    if (!p || !t || t.quoteVol < minVol) continue;
    const hours = S.fundingHours.get(symbol) ?? 8;
    // Only spot pairs that are trading (the 24h ticker keeps delisted pairs with stale
    // prices), and a gap over 20% means the tickers name different assets.
    const spotLast = spotTrading.has(symbol) ? S.tickers.spot.get(symbol)?.last : undefined;
    const spotBasis = spotLast && spotLast > 0 ? p.mark / spotLast - 1 : null;
    rows.push({
      symbol, base, rate: p.rate, hours, apr: p.rate * (24 / hours) * 365, next: p.next,
      mark: p.mark, index: p.index,
      basisIdx: p.index > 0 ? p.mark / p.index - 1 : null,
      basisSpot: spotBasis !== null && Math.abs(spotBasis) < 0.2 ? spotBasis : null,
      vol24: t.quoteVol, oiUsd: S.oi.get(symbol)?.oiUsd ?? null,
    });
  }
  const byApr = [...rows].sort((a, b) => b.apr - a.apr);
  const withBasis = rows.filter((r) => r.basisSpot !== null).sort((a, b) => b.basisSpot! - a.basisSpot!);
  return {
    funding: { top: byApr.slice(0, n), bottom: byApr.slice(-n).reverse() },
    basis: { top: withBasis.slice(0, n), bottom: withBasis.slice(-n).reverse() },
  };
}

export function oiMovers(window: "1h" | "4h" | "24h", minVol: number, n = 100) {
  const key = window === "1h" ? "d1h" : window === "4h" ? "d4h" : "d24h";
  const rows = [];
  for (const { symbol, base } of S.symbols.perp) {
    const o = S.oi.get(symbol);
    const t = S.tickers.perp.get(symbol);
    const d = o?.[key];
    if (!o || !t || d == null || t.quoteVol < minVol) continue;
    const ret = window === "24h" ? t.changePct / 100 : S.taker.perp.get(symbol)?.[window]?.ret ?? null;
    const p = S.premium.get(symbol);
    rows.push({ symbol, base, doi: d, d1h: o.d1h, d4h: o.d4h, d24h: o.d24h, oiUsd: o.oiUsd, ret, last: t.last, chg24: t.changePct / 100, vol24: t.quoteVol, rate: p?.rate ?? null, hours: S.fundingHours.get(symbol) ?? 8 });
  }
  rows.sort((a, b) => Math.abs(b.doi) - Math.abs(a.doi));
  return { window, rows: rows.slice(0, n) };
}

export function symbolDetail(market: Market, symbol: string) {
  const t = S.tickers[market].get(symbol);
  const w = takerAll(market, symbol);
  const p = market === "perp" ? S.premium.get(symbol) : undefined;
  const o = market === "perp" ? S.oi.get(symbol) : undefined;
  const info = S.symbols[market].find((x) => x.symbol === symbol);
  const cg = info ? cgFor(info.base) : undefined;
  return { symbol, market, ticker: t ?? null, taker: w ?? null, premium: p ?? null, fundingHours: S.fundingHours.get(symbol) ?? 8, oi: o ?? null, mcap: cg ?? null };
}

export function hasSymbol(market: Market, symbol: string) {
  return S.symbols[market].some((x) => x.symbol === symbol);
}

// "PEPE", "1000PEPE", "PEPEUSDT" -> a listed USDT pair, preferring the given market.
// Futures multiplier tickers (1000PEPE, 1000000MOG, 1MBABYDOGE) match their plain name.
export function resolve(q: string, prefer: Market) {
  const want = q.toUpperCase().replace(/USDT$/, "");
  const strip = (b: string) => b.replace(/^(1000000|100000|10000|1000|1M)(?=[A-Z])/, "");
  for (const market of [prefer, prefer === "perp" ? "spot" : "perp"] as Market[]) {
    const list = S.symbols[market];
    const hit = list.find((x) => x.base === want) ?? list.find((x) => strip(x.base) === want);
    if (hit) return { market, symbol: hit.symbol, base: hit.base };
  }
  return null;
}

export function status() {
  return {
    symbols: { perp: S.symbols.perp.length, spot: S.symbols.spot.length },
    taker: { perp: S.taker.perp.size, spot: S.taker.spot.size },
    mcap: S.mcap.size,
    oi: S.oi.size,
    updated: S.updated,
    errors: S.errors,
    now: Date.now(),
  };
}

// ---------------------------------------------------------------- start

export async function start() {
  await loadExchangeInfo();
  await loadTickers();
  S.updated.exchangeInfo = S.updated.tickers = Date.now();
  every("exchangeInfo", 60 * 60_000, loadExchangeInfo, 60 * 60_000);
  every("tickers", 20_000, loadTickers, 20_000);
  every("premium", 15_000, loadPremium);
  every("fundingInfo", 60 * 60_000, loadFundingInfo);
  every("taker.perp", 90_000, () => loadTaker("perp"));
  every("taker.spot", 120_000, () => loadTaker("spot"), 3_000);
  every("takerLong.perp", 30 * 60_000, () => loadTakerLong("perp"), 20_000);
  every("takerLong.spot", 30 * 60_000, () => loadTakerLong("spot"), 40_000);
  every("mcap", 15 * 60_000, loadMcap);
  every("oi", 10 * 60_000, loadOI, 10_000);
  // Daily closes need the market cap universe first.
  const waitMcap = async () => { while (S.mcap.size === 0) await sleep(2000); };
  every("daily.perp", 30 * 60_000, async () => { await waitMcap(); await loadDaily("perp"); });
  every("daily.spot", 30 * 60_000, async () => { await waitMcap(); await loadDaily("spot"); }, 5_000);
}
