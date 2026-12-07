// The XBT price from xbt.live's public API (https://xbt.live/developers/). xbt.live follows the markets that trade
// Bitcoin BLAKE2b (listed there as XBT, and as BTCB2 by some exchanges) and gives one headline price in US dollars,
// from the busiest market it trusts at the time. Read only: no account, no key, nothing about the wallet is sent.
// The app asks through Tor when the node is reached through Tor.
//
// xbt.live asks apps to show "Data: xbt.live" with a link wherever its numbers appear, and to ask no more than about
// once every ten seconds; the app asks at most once a minute.

export const PRICE_HOST = 'https://xbt.live';
export const PRICE_SOURCE = 'xbt.live';
export const PRICE_PAGE = `${PRICE_HOST}/`;
/** A price older than this is fetched again before it's shown. */
export const PRICE_MAX_AGE_MS = 60_000;

export interface Ticker {
  /** US dollars per XBT */
  last: number;
  /** Change over 24 hours in dollars, and as a percentage (-5.95 for -5.95%) */
  change: number | null;
  changePercent: number | null;
  high24h: number | null;
  low24h: number | null;
  /** Traded in 24 hours, in XBT and in US dollars */
  volume24h: number | null;
  quoteVolume24h: number | null;
  trades24h: number | null;
  bestBid: number | null;
  bestAsk: number | null;
  /** When xbt.live computed these figures, unix ms, if it said */
  computedAt: number | null;
  /** The market the headline price came from, as xbt.live names it: "NonKYC XBT/USDT" */
  source?: string | null;
}

export interface Candle {
  /** unix ms at the candle's start */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** The periods xbt.live's price series comes in. */
export type ChartPeriod = '24h' | '1w' | '1m' | '3m' | '1y';

const DAY_MS = 86_400_000;

export const CHART_RANGES: { id: string; label: string; word: string; period: ChartPeriod; spanMs: number }[] = [
  { id: '1d', label: '1D', word: 'day', period: '24h', spanMs: DAY_MS },
  { id: '1w', label: '1W', word: 'week', period: '1w', spanMs: 7 * DAY_MS },
  { id: '1m', label: '1M', word: 'month', period: '1m', spanMs: 30 * DAY_MS },
  { id: '3m', label: '3M', word: 'three months', period: '3m', spanMs: 91 * DAY_MS },
  { id: '1y', label: '1Y', word: 'year', period: '1y', spanMs: 365 * DAY_MS },
];

export function tickerUrl(): string {
  return `${PRICE_HOST}/api/price`;
}

export function seriesUrl(period: ChartPeriod): string {
  return `${PRICE_HOST}/api/series?m=price&p=${period}`;
}

export class PriceError extends Error {}

/** Numbers arrive as numbers or as decimal strings. Anything else is null. */
function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(v.trim())) return Number(v);
  return null;
}

/** unix ms from seconds, milliseconds or an ISO date. */
export function toMillis(v: unknown): number | null {
  const n = num(v);
  if (n != null) return n > 1e12 ? n : n > 1e9 ? n * 1000 : null;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

function parseBody(body: string, status: number): unknown {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    // A block page from a proxy in front of the site answers in HTML
    throw new PriceError(status && status !== 200 ? `xbt.live answered with HTTP ${status}` : 'xbt.live sent something other than prices');
  }
  if (json == null || typeof json !== 'object') throw new PriceError('xbt.live sent something other than prices');
  if (status >= 400) {
    const o = json as Record<string, unknown>;
    const msg = typeof o.error === 'string' ? o.error : typeof o.message === 'string' ? o.message : `HTTP ${status}`;
    throw new PriceError(`xbt.live said: ${msg}`);
  }
  return json;
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** xbt.live's /api/price: the headline price, its 24-hour figures, and each market it follows. */
export function parseTicker(body: string, status = 200): Ticker {
  const o = obj(parseBody(body, status));
  const last = num(o.price);
  if (last == null || last <= 0) throw new PriceError('xbt.live has no current XBT price');
  const stats = obj(o.stats24);
  const source = typeof o.priceSource === 'string' ? o.priceSource : null;
  // The market the headline came from carries its bid, ask and, when it gives one, its 24-hour change
  const venue = Array.isArray(o.venues) ? obj(o.venues.find((v) => obj(v).venue === source)) : {};
  const changePercent = num(o.changePct) ?? num(venue.changePct);
  return {
    last,
    change: changePercent != null ? last - last / (1 + changePercent / 100) : null,
    changePercent,
    high24h: num(stats.high) ?? num(venue.high),
    low24h: num(stats.low) ?? num(venue.low),
    volume24h: num(stats.volBase) ?? num(venue.volumeBase),
    quoteVolume24h: num(stats.volUsd) ?? num(venue.volumeUsd),
    trades24h: null,
    bestBid: num(venue.bid),
    bestAsk: num(venue.ask),
    computedAt: toMillis(o.updated),
    source,
  };
}

/**
 * xbt.live's price series ({ points: [[unix ms, dollars], ...] }, or the bare list /api/history gives) as one-price
 * candles, from the start of the range on. The last point before the range starts is kept too, so the line begins at
 * the price as it was then.
 */
export function parseSeries(body: string, status = 200, spanMs = Infinity, now = Date.now()): Candle[] {
  const json = parseBody(body, status);
  const list = Array.isArray(json) ? json : Array.isArray(obj(json).points) ? (obj(json).points as unknown[]) : null;
  if (!list) throw new PriceError('xbt.live sent no price history');
  const all: Candle[] = [];
  for (const raw of list) {
    const p = Array.isArray(raw) ? { t: raw[0], v: raw[1] } : { t: obj(raw).t ?? obj(raw).time, v: obj(raw).v ?? obj(raw).price };
    const time = toMillis(p.t);
    const v = num(p.v);
    if (time == null || v == null || v <= 0) continue;
    all.push({ time, open: v, high: v, low: v, close: v, volume: 0 });
  }
  all.sort((a, b) => a.time - b.time);
  const start = now - spanMs;
  const first = all.findIndex((c) => c.time >= start);
  if (first < 0) return all.slice(-1);
  return all.slice(Math.max(0, first - 1));
}

/** The change in percent across a series, from its first price to `last` (or its own last price). */
export function changeAcross(candles: Candle[], last?: number): number | null {
  if (candles.length < 1) return null;
  const from = candles[0].close;
  const to = last ?? candles[candles.length - 1].close;
  return from > 0 ? ((to - from) / from) * 100 : null;
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * An amount in sats in US dollars, signed when asked, and as "<$0.01" when it's under a cent rather than a
 * misleading $0.00.
 */
export function formatUsdAmount(sats: number, pricePerCoin: number, opts: { sign?: boolean } = {}): string {
  const dollars = (Math.abs(sats) / 100_000_000) * pricePerCoin;
  const sign = sats < 0 ? '-' : opts.sign && sats > 0 ? '+' : '';
  if (dollars > 0 && dollars < 0.005) return `${sign}<$0.01`;
  return `${sign}${usd.format(dollars)}`;
}

/** A balance in sats at a price in USD per coin, as $1,234.56. */
export function formatUsd(sats: number, pricePerCoin: number): string {
  return usd.format((sats / 100_000_000) * pricePerCoin);
}

export function formatPrice(p: number): string {
  return usd.format(p);
}

export function formatPercent(p: number | null): string {
  if (p == null) return '';
  return `${p > 0 ? '+' : ''}${p.toFixed(2)}%`;
}

/** 12,345.6 XBT or 1.2M, for volumes. */
export function formatCompact(n: number | null): string {
  if (n == null) return 'Not given';
  return new Intl.NumberFormat('en-US', { notation: n >= 100_000 ? 'compact' : 'standard', maximumFractionDigits: 2 }).format(n);
}
