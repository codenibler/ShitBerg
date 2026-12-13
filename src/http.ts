// Small fetch helpers: JSON with retry/backoff, a concurrency pool, and a
// guard that slows down when Binance reports we are close to the weight cap.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const weight = { spot: 0, perp: 0 };
const WEIGHT_SOFT_CAP = { spot: 4500, perp: 1800 }; // real caps: 6000 / 2400 per minute

export async function getJSON<T = any>(url: string, tries = 4): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < tries; i++) {
    const venue = url.includes("fapi.binance.com") ? "perp" : url.includes("api.binance.com") ? "spot" : null;
    if (venue && weight[venue] > WEIGHT_SOFT_CAP[venue]) await sleep(15_000);
    try {
      const res = await fetch(url, { headers: { "user-agent": "shitberg/0.1" } });
      if (venue) {
        const w = Number(res.headers.get("x-mbx-used-weight-1m"));
        if (Number.isFinite(w)) weight[venue] = w;
      }
      if (res.status === 429 || res.status === 418 || res.status >= 500) {
        const retryAfter = Number(res.headers.get("retry-after"));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** i);
        lastErr = new Error(`${res.status} ${url}`);
        continue;
      }
      if (!res.ok) throw new Error(`${res.status} ${url}: ${(await res.text()).slice(0, 200)}`);
      return (await res.json()) as T;
    } catch (e) {
      lastErr = e;
      await sleep(1000 * 2 ** i);
    }
  }
  throw lastErr;
}

export async function pool<T, R>(items: T[], size: number, fn: (x: T) => Promise<R>): Promise<(R | undefined)[]> {
  const out: (R | undefined)[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i]);
      } catch (e) {
        console.warn("[pool]", (e as Error).message);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

export { sleep };
