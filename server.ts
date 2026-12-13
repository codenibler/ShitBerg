import { aggression, funding, hasSymbol, oiMovers, resolve, scanner, start, status, symbolDetail, type Market } from "./src/data";
import { getJSON } from "./src/http";

const PORT = Number(process.env.PORT ?? 7777);
const PUBLIC = new URL("./public/", import.meta.url).pathname;

const json = (body: unknown, cache = 5) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json", "cache-control": `max-age=${cache}` } });

const market = (u: URL): Market => (u.searchParams.get("market") === "spot" ? "spot" : "perp");
const num = (u: URL, k: string, d: number) => {
  const v = Number(u.searchParams.get(k));
  return Number.isFinite(v) && v >= 0 ? v : d;
};
const pick = <T extends string>(u: URL, k: string, allowed: readonly T[], d: T): T => {
  const v = u.searchParams.get(k) as T;
  return allowed.includes(v) ? v : d;
};

await start();

Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  async fetch(req) {
    const u = new URL(req.url);
    const p = u.pathname;
    try {
      if (p === "/api/status") return json(status(), 2);
      if (p === "/api/aggression")
        return json(aggression(market(u), pick(u, "window", ["15m", "1h", "4h", "24h", "7d", "30d"] as const, "1h"), num(u, "minVol", 5e6)));
      if (p === "/api/scanner") return json(scanner(market(u), pick(u, "period", ["7d", "30d"] as const, "7d")));
      if (p === "/api/funding") return json(funding(num(u, "minVol", 5e6)));
      if (p === "/api/oi") return json(oiMovers(pick(u, "window", ["1h", "4h", "24h"] as const, "1h"), num(u, "minVol", 5e6)));
      if (p === "/api/resolve") {
        const q = (u.searchParams.get("q") ?? "").toUpperCase();
        return json(/^[A-Z0-9]{1,30}$/.test(q) ? resolve(q, market(u)) : null, 0);
      }
      if (p === "/api/detail" || p === "/api/trades" || p === "/api/klines") {
        const m = market(u);
        const sym = (u.searchParams.get("symbol") ?? "").toUpperCase();
        if (!/^[A-Z0-9]{2,30}$/.test(sym) || !hasSymbol(m, sym)) return json({ error: "unknown symbol" }, 0);
        if (p === "/api/detail") return json(symbolDetail(m, sym), 2);
        if (p === "/api/klines") {
          // Last hour of completed 1m bars: [open, close, quote volume, taker buy quote volume]
          const kb = m === "perp" ? "https://fapi.binance.com/fapi/v1/klines" : "https://api.binance.com/api/v3/klines";
          const k = await getJSON<any[]>(`${kb}?symbol=${sym}&interval=1m&limit=62`);
          const now = Date.now();
          return json(k.filter((b) => b[6] < now).map((b) => [b[0], b[6], +b[7], +b[10]]), 0);
        }
        const base = m === "perp" ? "https://fapi.binance.com/fapi/v1/aggTrades" : "https://api.binance.com/api/v3/aggTrades";
        const rows = await getJSON<any[]>(`${base}?symbol=${sym}&limit=1000`);
        return json(rows.map((r) => [r.T, +r.p, +r.q, r.m ? -1 : 1]), 0); // time, price, qty, side (+1 taker buy)
      }

      // static
      const file = Bun.file(PUBLIC + (p === "/" ? "index.html" : p.slice(1)));
      if (!p.includes("..") && (await file.exists())) return new Response(file);
      return new Response("not found", { status: 404 });
    } catch (e) {
      return json({ error: (e as Error).message }, 0);
    }
  },
});

console.log(`ShitBerg terminal on http://127.0.0.1:${PORT}`);
