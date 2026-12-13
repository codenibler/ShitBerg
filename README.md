# ShitBerg

https://github.com/user-attachments/assets/b2620abc-3a73-4c39-89e7-e2c8c3201891

A Bloomberg line panel for exploiting inefficiencies in shitcoins, as to the name ShitBerg. Has useful indicators like Aggression (Market Buys / Market Sells), and more, along with customizable macros you can modify in the source code.

Uses Binance data, as being the most liquid market price discovery is more efficient there. By no means the fastest data feed, but has been a fun experiment, and actually pretty helpful for scanning currencies by indicators.

Eventually, I'll add support for sending orders through Exchange APIs on different DEX and CEX so it serves as a more useful panel. If you have any recommendations to improve this, let me know!

## Running

```
bun start          # http://127.0.0.1:7777   (PORT=xxxx to change)
```

No dependencies: a Bun server (`server.ts`, `src/`) polls Binance and CoinGecko, caches
everything in memory and serves computed panels; the page (`public/`) is plain HTML/JS.
The first full data pass takes ~1–3 minutes after start.

## Panels

| Code | Panel | Method | Refresh |
|------|-------|--------|---------|
| AGGR | Aggression | Taker imbalance = (taker buy − taker sell) / total quote volume, from 5m klines summed over 15m / 1h / 4h / 24h, and from 4h klines over 1W (7d) / 1M (30d). Top 5 and bottom 5, filtered by min 24h volume. | 90s perp, 120s spot; 1W/1M every 30m |
| SCAN | Shitcoin Scanner | Binance USDT pairs matched to CoinGecko (top ~1500 by mcap; on ticker collisions the largest coin wins; futures `1000X` prefixes are stripped). Bottom 50% by mcap, ranked by \|7d\| or \|30d\| return from daily closes. | mcap 15m, closes 30m |
| FUND | Funding & Basis | Last funding rate, interval (from `fundingInfo`), APR = rate × periods/day × 365. Basis = perp mark vs Binance spot last, and mark vs index. | 15s |
| OI | Open Interest Movers | `openInterestHist` 1h bars: % change in contracts over 1h / 4h / 24h vs price change over the same window. | 10m |
| DES | Book & Tape | Click any coin. Three panes on one time axis: best bid / ask step lines (live `bookTicker`) over the trade tape (`aggTrade`, backfilled with the last 1000 prints); taker imbalance bars, (buy − sell) / total notional per bucket (span ÷ 60: 1s / 5s / 15s / 1m), shaded by volume, with a 10-bar rolling line and a live last-1m readout (the 1H view is backfilled from 1m klines); spread in bps. | live |

Binance has no historical bid/ask over REST, so the bid/ask lines start when a coin is opened.
USD-M futures streams are split by Binance: `bookTicker` on `fstream…/public`, `aggTrade` on `fstream…/market`.

## Layout

Everything fits on one screen; each panel shows as many rows as its box holds.
Click a panel header (or its code in the top bar) to expand it; click again or press Esc to return.
Expanded views add columns:

- AGGR: imbalance for every window, buy/sell, PACE (window volume vs its 24h average pace), 24h change, last.
- SCAN: name, rank, last, 24h / 7d / 30d returns, 30-day path, TURNOVER (24h volume / mcap).
- FUND: next funding countdown, basis, OI, volume; basis side adds mark and funding APR.
- OI: ΔOI over 1h / 4h / 24h together, OI/volume, funding APR.
- DES: the chart full width.

## Keyboard

Type anywhere (the `›` prompt in the top bar shows what you typed):

| Command | Does |
|---------|------|
| `DES PEPE` + Enter | Load that coin in the chart (current market first, then the other; `PEPE` finds `1000PEPEUSDT`) |
| `DES PEPE F` + Enter | Load it and fill the window with the chart |
| `AGGR F`, `SCAN F`, `FUND F`, `OI F`, `DES F` | That panel fills the browser window (expanded columns). `DES F` fires after a short pause so `DES FIL` still works |
| `AGGR` … + Enter | Expand inside the layout |
| `OKX O` | Open OKX (my.okx.com account page) in a new tab |
| `HYPE O` | Open Hyperliquid (app.hyperliquid.xyz/trade) in a new tab |
| Esc | Back to the normal layout, or clear a half-typed command |

Rows flash green/red when their headline number changes on refresh, and the chart's price flashes on every tick.
