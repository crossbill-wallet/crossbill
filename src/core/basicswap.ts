// BasicSwap's JSON API, for Swap on DEX. BasicSwap (https://github.com/basicswap/basicswap) is the swap node the
// owner runs beside the Knots node; Crossbill holds none of its keys and runs none of its swaps. It asks the node
// to, over the same API BasicSwap's own web page uses:
//
//   POST /login                           { password } as JSON  ->  { success, session_id }
//   GET  /json/coins                      the coins this node knows
//   POST /json/offers                     the order book, filtered by pair
//   POST /json/bids/new                   one bid on one offer
//   POST /json/bids/plan                  Smart Buy: a plan across the book
//   POST /json/bids/bulk                  Smart Buy: place a plan's bids
//   POST /json/sentbids                   this node's own bids and swaps
//   POST /json/bids/<id>                  one bid; with { abandon } it is given up, with { accept } it is accepted
//   POST /json/bids/<id>/states           its timeline
//   GET  /json/walletbalances             every wallet's balance
//   GET  /json/wallets/<ticker>           one wallet, with its deposit address
//   POST /json/wallets/<ticker>/withdraw  { address, value, subfee } or { address, sweepall }
//   POST /json/wallets/<ticker>/nextdepositaddr  a fresh deposit address for that wallet
//   POST /json/offers/new                 an offer of this node's own, put on the order book
//   POST /json/sentoffers                 this node's own offers
//   POST /json/revokeoffer/<id>           takes one of them off the order book
//   POST /json/bids                       the bids other people placed on them
//   GET  /json/automationstrategies       the node's rules for accepting bids by itself
//
// The node has one password, the website password, and no narrower key: whoever holds it can do everything the
// web page can. Signing in gives a session id, which goes back in a Cookie header. An offer's coin_from is the
// coin its maker sells, so it is the coin a bidder receives, and coin_to is the coin the bidder pays. A bid carries
// its offer's two coins the same way round, whoever placed it. Amounts are decimal strings from end to end and are
// never turned into floating point numbers here.
//
// The request shapes were read from BikeShed (https://github.com/nahuhh/bikeshed, MIT), an Android remote for
// BasicSwap, and from BasicSwap's js_server.py. No code from either is copied.

export const BSX_COOKIE = 'basicswap_session_id';

/** Whether a path is one of BasicSwap's that this client asks for: its sign-in, or anything under /json. */
export function isBsxPath(pathname: string): boolean {
  return pathname === '/login' || pathname.startsWith('/json/');
}

/** Time one read is given before it counts as lost. Tor's extra hops are the caller's to add. */
export const BSX_READ_MS = 60_000;
/** Opening the wallets decrypts every one of them, which is slow for Monero. */
export const BSX_OPEN_MS = 180_000;
/** A bid or a withdrawal answers late, and the node carries on past a caller that gave up. */
export const BSX_SEND_MS = 180_000;

export interface BsxHttpRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export interface BsxHttpResponse {
  status: number;
  body: string;
}

/** Sends one request and never follows a redirect. Throws when nothing came back. */
export type BsxHttp = (req: BsxHttpRequest) => Promise<BsxHttpResponse>;

/** The node answered, but not with what was asked for. `message` is the node's own sentence when it gave one. */
export class BsxError extends Error {
  readonly status: number;
  /** The node's wallets are locked: opening them is the way on */
  readonly locked: boolean;
  /** The node no longer accepts the password this app holds */
  readonly badPassword: boolean;
  /** The answer was the node's own ({ error } in JSON), not a page from something in front of it */
  readonly fromNode: boolean;

  constructor(status: number, message: string, o: { locked?: boolean; badPassword?: boolean; fromNode?: boolean } = {}) {
    super(message);
    this.status = status;
    this.locked = o.locked ?? false;
    this.badPassword = o.badPassword ?? false;
    this.fromNode = o.fromNode ?? false;
  }
}

/**
 * Nothing came back. For a call that moves money (`sent`), the request may have reached the node before its answer
 * was lost, so it may or may not have happened: look at the bids or the wallet before trying again.
 */
export class BsxUnreachable extends Error {
  readonly sent: boolean;

  constructor(message = 'Can’t reach your BasicSwap right now.', sent = false) {
    super(message);
    this.sent = sent;
  }
}

/** Whether a failed bid or withdrawal may have gone through all the same. */
export function bsxUncertain(e: unknown): boolean {
  if (e instanceof BsxUnreachable) return e.sent;
  // A page from a proxy in front of the node (502, 504) says nothing about what the node did
  return e instanceof BsxError && !e.fromNode && e.status >= 500;
}

// ---------------------------------------------------------------------------------------------- reading answers

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function list(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

const HEX_ID = /^[0-9a-f]{56}$/;

/** An offer's or a bid's id: 28 bytes in hex. */
export function isBsxId(s: string): boolean {
  return HEX_ID.test(s);
}

const AMOUNT = /^\d{1,15}(\.\d{1,18})?$/;

/**
 * An amount as the node takes it: digits with a point, a digit before the point (coin daemons refuse ".01"), and
 * a comma read as a point. Null when it isn't an amount or is zero.
 */
export function bsxAmount(text: string): string | null {
  let s = text.trim().replace(',', '.');
  if (s.startsWith('.')) s = `0${s}`;
  if (s.endsWith('.')) s = s.slice(0, -1);
  if (!AMOUNT.test(s)) return null;
  return /[1-9]/.test(s) ? s : null;
}

/** An amount for showing: the node pads to the coin's full precision, and "0.20000000" reads better as "0.2". */
export function bsxTrim(amount: string): string {
  if (!/^\d+\.\d+$/.test(amount)) return amount;
  return amount.replace(/0+$/, '').replace(/\.$/, '');
}

/** Whether amount a is more than amount b, compared as decimals without floating point. */
export function bsxMoreThan(a: string, b: string): boolean {
  const [ai, af = ''] = a.split('.');
  const [bi, bf = ''] = b.split('.');
  const width = Math.max(af.length, bf.length);
  const x = BigInt(ai + af.padEnd(width, '0'));
  const y = BigInt(bi + bf.padEnd(width, '0'));
  return x > y;
}

/**
 * One amount times another, exactly, cut to `decimals` places the way the node cuts what an offer brings in:
 * (amount x rate), rounded down. Null when either isn't an amount.
 */
export function bsxTimes(a: string, b: string, decimals: number): string | null {
  const x = bsxAmount(a);
  const y = bsxAmount(b);
  if (!x || !y || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const [xi, xf = ''] = x.split('.');
  const [yi, yf = ''] = y.split('.');
  const scale = xf.length + yf.length;
  let p = BigInt(xi + xf) * BigInt(yi + yf);
  p = scale > decimals ? p / 10n ** BigInt(scale - decimals) : p * 10n ** BigInt(decimals - scale);
  const digits = p.toString().padStart(decimals + 1, '0');
  return bsxTrim(decimals ? `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}` : digits);
}

/** The node's ticker for a coin, and the one people know it by: BTCB2 is XBT, USDC_ARC is USDC. */
const SHOWN: Record<string, string> = { BTCB2: 'XBT', USDC_ARC: 'USDC', USDT0_STABLE: 'USDT0' };

/**
 * The coins whose pictures ship with the app (public/coins, BasicSwap's own files), by the node's ticker: every
 * coin BasicSwap has a wallet for. A coin it adds later shows its ticker in a plain circle until its picture is
 * added here and in that folder.
 */
export const BSX_COIN_ICONS: ReadonlySet<string> = new Set(['BTCB2', 'BTC', 'LTC', 'XMR', 'ETH', 'USDC_ARC', 'USDT0_STABLE', 'PIVX', 'DASH', 'FIRO', 'BCH', 'DOGE', 'PART', 'DCR', 'NMC', 'WOW']);

export function bsxShownTicker(ticker: string): string {
  return SHOWN[ticker.toUpperCase()] ?? ticker.toUpperCase();
}

export interface BsxCoin {
  /** The node's number for the coin, which the plan and filter calls take */
  id: number;
  /** The node's ticker, which the wallet calls take: BTCB2 */
  ticker: string;
  /** The ticker to show: XBT */
  shown: string;
  name: string;
  active: boolean;
  decimals: number;
  minAmount: string;
  maxAmount: string;
}

export function parseCoins(body: string): BsxCoin[] {
  const out: BsxCoin[] = [];
  for (const raw of list(readJson(body))) {
    const c = obj(raw);
    const id = num(c.id);
    const ticker = str(c.ticker);
    // A variant (Particl Anon, Litecoin MWEB) is another face of a coin already listed
    if (id == null || !ticker || c.variant != null) continue;
    out.push({
      id,
      ticker,
      shown: bsxShownTicker(ticker),
      name: str(c.name) || ticker,
      active: c.active === true,
      decimals: num(c.decimal_places) ?? 8,
      minAmount: str(c.min_amount),
      maxAmount: str(c.max_amount),
    });
  }
  return out;
}

export interface BsxOffer {
  id: string;
  /** The coin a bidder receives, by the node's name for it: Bitcoin Blake2b */
  coinFrom: string;
  /** The coin a bidder pays */
  coinTo: string;
  /** The most a bidder can receive */
  amountFrom: string;
  /** What that costs */
  amountTo: string;
  /** coinTo for one coinFrom */
  rate: string;
  /** The least a bid can ask for */
  minBid: string;
  /** unix seconds */
  createdAt: number | null;
  expireAt: number | null;
  expired: boolean;
  revoked: boolean;
  /** This node made the offer */
  own: boolean;
  /** Matching bids are accepted without the maker looking */
  autoAccept: boolean;
  /** How often it can be filled, where the node keeps count: its own offers, on a recent BasicSwap */
  mode: BsxOfferMode | null;
  /** All it may sell is sold, or is in a swap right now */
  exhausted: boolean;
  /** How many swaps it has completed */
  fills: number;
  /** What is in swaps that are under way */
  inSwaps: string;
  /** All it may sell across its swaps, for an offer with a total */
  total: string | null;
  /** What is left of that total */
  remaining: string | null;
}

/** How often an offer can be filled: once, until a total is sold, or again and again. */
export type BsxOfferMode = 'one_time' | 'fixed_total' | 'standing';

/** The node's words for each (strOfferTrackingMode in offer_tracking.py). "Legacy" keeps no count. */
const OFFER_MODES: Record<string, BsxOfferMode> = { 'one-time': 'one_time', 'fixed total': 'fixed_total', standing: 'standing' };

function parseOffer(raw: unknown): BsxOffer | null {
  const o = obj(raw);
  const id = str(o.offer_id);
  if (!isBsxId(id)) return null;
  return {
    id,
    coinFrom: str(o.coin_from),
    coinTo: str(o.coin_to),
    amountFrom: str(o.amount_from),
    amountTo: str(o.amount_to),
    rate: str(o.rate),
    minBid: str(o.min_bid_amount),
    createdAt: num(o.created_at),
    expireAt: num(o.expire_at),
    expired: o.is_expired === true,
    revoked: o.is_revoked === true,
    own: o.is_own_offer === true || o.is_own_offer === 1,
    autoAccept: (num(o.auto_accept_type) ?? 0) > 0,
    mode: OFFER_MODES[str(o.tracking_mode_str).trim().toLowerCase()] ?? null,
    exhausted: o.tracking_exhausted === true,
    fills: num(o.tracking_fills_completed) ?? 0,
    inSwaps: str(o.tracking_in_flight_amount) || '0',
    total: bsxAmount(str(o.tracking_total_budget)) ? str(o.tracking_total_budget) : null,
    remaining: o.tracking_remaining == null ? null : str(o.tracking_remaining) || null,
  };
}

/** Where one of this node's own offers stands. */
export type BsxOfferStatus = 'up' | 'swapping' | 'filled' | 'ended' | 'revoked';

/**
 * The node takes an offer off the book by itself once all of it is sold, so "sold" is looked at before "revoked".
 * An offer whose whole amount sits in a swap that hasn't finished is neither up nor filled yet.
 */
export function bsxOfferStatus(o: BsxOffer): BsxOfferStatus {
  if (o.exhausted) return bsxAmount(o.inSwaps) != null ? 'swapping' : 'filled';
  if (o.revoked) return 'revoked';
  return o.expired ? 'ended' : 'up';
}

export function parseOffers(body: string): BsxOffer[] {
  return list(readJson(body))
    .map(parseOffer)
    .filter((o): o is BsxOffer => o != null);
}

export interface BsxBid {
  id: string;
  offerId: string;
  /** unix seconds */
  createdAt: number | null;
  expireAt: number | null;
  coinFrom: string;
  coinTo: string;
  amountFrom: string;
  amountTo: string;
  rate: string;
  /** The node's words for where the bid stands: "Completed", "Script coin locked" */
  state: string;
  /** The Smart Buy this bid is one part of */
  planId: string | null;
  /** What that Smart Buy set out to receive */
  planTarget: string | null;
}

function parseBid(raw: unknown): BsxBid | null {
  const b = obj(raw);
  const id = str(b.bid_id);
  if (!isBsxId(id)) return null;
  return {
    id,
    offerId: str(b.offer_id),
    createdAt: num(b.created_at),
    expireAt: num(b.expire_at),
    coinFrom: str(b.coin_from),
    coinTo: str(b.coin_to),
    amountFrom: str(b.amount_from),
    amountTo: str(b.amount_to),
    rate: str(b.bid_rate),
    state: str(b.bid_state),
    planId: str(b.plan_id) || null,
    planTarget: str(b.plan_target) || null,
  };
}

export function parseBids(body: string): BsxBid[] {
  return list(readJson(body))
    .map(parseBid)
    .filter((b): b is BsxBid => b != null);
}

/**
 * The node's words for a bid that is over, for better or worse (strBidState in basicswap_util.py). Anything else
 * may still move, "Error" and "Failed" included: the node is still working on those, or waiting to be told to.
 */
const SETTLED: ReadonlySet<string> = new Set([
  'completed',
  'timed-out',
  'abandoned',
  'rejected',
  'expired',
  'auto accept failed',
  'failed, refunded',
  'failed, swiped',
  'failed, swiped, recovered',
  'failed, swiped, mercy unused',
  'failed, nothing to recover',
]);

export function bsxBidSettled(state: string): boolean {
  return SETTLED.has(state.trim().toLowerCase());
}

/** Whether a bid ended with the swap done. */
export function bsxBidCompleted(state: string): boolean {
  return state.trim().toLowerCase() === 'completed';
}

/**
 * A bid someone placed on one of this node's offers that waits for its maker: nobody has accepted it, and the node
 * will take the maker's word (canAcceptBidState in basicswap_util.py). "Auto accept failed" is one of these: the
 * node tried by itself, couldn't, and the maker still can. A bid past its time is not: `expireAt` is unix seconds.
 */
export function bsxBidWaits(b: Pick<BsxBid, 'state' | 'expireAt'>, nowSeconds: number): boolean {
  const state = b.state.trim().toLowerCase();
  if (state !== 'received' && state !== 'auto accept failed') return false;
  return b.expireAt == null || b.expireAt > nowSeconds;
}

/** One of the node's rules for accepting bids by itself: "Accept All", "Accept Known". */
export interface BsxStrategy {
  id: number;
  label: string;
}

/** The node sends each rule as [id, label, kind]. */
export function parseStrategies(body: string): BsxStrategy[] {
  const out: BsxStrategy[] = [];
  for (const raw of list(readJson(body))) {
    const e = list(raw);
    const id = num(e[0]);
    const label = str(e[1]);
    if (id != null && label) out.push({ id, label });
  }
  return out;
}

/** The rule BasicSwap's own page picks for a new offer: every matching bid is accepted. */
export function bsxAcceptAll(strategies: BsxStrategy[]): BsxStrategy | null {
  return strategies.find((x) => x.label.trim().toLowerCase() === 'accept all') ?? null;
}

export interface BsxTimelineEntry {
  /** unix seconds */
  at: number;
  kind: 'state' | 'event';
  text: string;
}

/** A bid's states, oldest first. The node sends [at, state], or with events [at, "state" | "event", text]. */
export function parseTimeline(body: string): BsxTimelineEntry[] {
  const out: BsxTimelineEntry[] = [];
  for (const raw of list(readJson(body))) {
    const e = list(raw);
    const at = num(e[0]);
    if (at == null) continue;
    if (e.length >= 3) out.push({ at, kind: e[1] === 'event' ? 'event' : 'state', text: str(e[2]) });
    else if (e.length === 2) out.push({ at, kind: 'state', text: str(e[1]) });
  }
  return out.sort((a, b) => a.at - b.at);
}

export interface BsxPlanLeg {
  offerId: string;
  /** What this part receives */
  amount: string;
  rate: string;
  /** What this part pays */
  cost: string;
  /** The offer is this node's own */
  own: boolean;
}

export interface BsxPlan {
  coinFrom: string;
  coinTo: string;
  legs: BsxPlanLeg[];
  totalReceive: string;
  /** Fees taken from what is received */
  fees: string;
  netReceive: string;
  totalSpend: string;
  avgRate: string;
  marketRate: string | null;
  /** How far the average rate sits above (or, negative, below) the market, in percent */
  pctVsMarket: number | null;
  /** What the book couldn't fill, in the coin the request was made in */
  unfilled: string;
  /** How many offers were left out, with the node's reasons */
  excluded: { offerId: string; reason: string }[];
}

export function parsePlan(body: string): BsxPlan {
  const p = obj(readJson(body));
  if (!Array.isArray(p.legs)) throw new BsxError(200, 'Your BasicSwap sent something other than a buy plan. Smart Buy needs a recent BasicSwap.');
  const legs: BsxPlanLeg[] = [];
  for (const raw of p.legs) {
    const l = obj(raw);
    const offerId = str(l.offer_id);
    const amount = str(l.amount);
    if (!isBsxId(offerId) || !amount) continue;
    legs.push({ offerId, amount, rate: str(l.rate), cost: str(l.cost), own: l.own === true });
  }
  return {
    coinFrom: str(p.coin_from),
    coinTo: str(p.coin_to),
    legs,
    totalReceive: str(p.total_receive),
    fees: str(p.fees),
    netReceive: str(p.net_receive),
    totalSpend: str(p.total_spend),
    avgRate: str(p.avg_rate),
    marketRate: str(p.market_rate) || null,
    pctVsMarket: num(p.pct_vs_market),
    unfilled: str(p.unfilled),
    excluded: list(p.excluded).map((raw) => ({ offerId: str(obj(raw).offer_id), reason: str(obj(raw).reason) })),
  };
}

export interface BsxPlaced {
  placed: { offerId: string; bidId: string; amount: string; rate: string }[];
  failed: { offerId: string; amount: string; error: string }[];
  planId: string;
}

export function parsePlaced(body: string): BsxPlaced {
  const p = obj(readJson(body));
  if (!Array.isArray(p.placed) || !Array.isArray(p.failed)) throw new BsxError(200, 'Your BasicSwap sent something other than the bids it placed.');
  return {
    placed: p.placed.map((raw) => {
      const e = obj(raw);
      return { offerId: str(e.offer_id), bidId: str(e.bid_id), amount: str(e.amount), rate: str(e.rate) };
    }),
    failed: p.failed.map((raw) => {
      const e = obj(raw);
      return { offerId: str(e.offer_id), amount: str(e.amount), error: str(e.error) };
    }),
    planId: str(p.plan_id),
  };
}

export interface BsxBalance {
  id: number;
  ticker: string;
  shown: string;
  name: string;
  balance: string;
  /** Unconfirmed and still-maturing coins */
  pending: string;
  locked: boolean;
  /** The node has a reading for this wallet */
  haveData: boolean;
  /** The node is reading the wallet now, so this balance may be an old one */
  updating: boolean;
}

export function parseBalances(body: string): BsxBalance[] {
  const out: BsxBalance[] = [];
  for (const raw of list(readJson(body))) {
    const w = obj(raw);
    const id = num(w.id);
    const ticker = str(w.ticker);
    if (id == null || !ticker) continue;
    out.push({
      id,
      ticker,
      shown: bsxShownTicker(ticker),
      name: str(w.name) || ticker,
      balance: str(w.balance) || '0',
      pending: str(w.pending) || '0',
      locked: w.locked === true,
      haveData: w.have_data === true,
      updating: w.updating === true,
    });
  }
  return out;
}

export interface BsxWallet {
  balance: string;
  unconfirmed: string;
  depositAddress: string;
  locked: boolean;
  /** The wallet was made from this node's own seed */
  expectedSeed: boolean | null;
}

export function parseWallet(body: string): BsxWallet {
  const w = obj(readJson(body));
  return {
    balance: str(w.balance) || '0',
    unconfirmed: str(w.unconfirmed) || '0',
    depositAddress: str(w.deposit_address),
    locked: w.locked === true,
    expectedSeed: typeof w.expected_seed === 'boolean' ? w.expected_seed : null,
  };
}

/** Prices by the node's ticker, as decimal strings in the currency asked for. */
export function parsePrices(body: string): Record<string, string> {
  const rates = obj(obj(readJson(body)).rates);
  const out: Record<string, string> = {};
  for (const [ticker, rate] of Object.entries(rates)) {
    const s = str(rate);
    if (bsxAmount(s)) out[ticker] = s;
  }
  return out;
}

/** JSON, or the node's { error } as a BsxError. Every /json answer comes through here. */
function readJson(body: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new BsxError(200, 'Your BasicSwap sent an answer this app can’t read.');
  }
  const o = obj(parsed);
  if (typeof o.error === 'string' && o.error) throw nodeError(200, o.error, o.locked === true);
  return parsed;
}

/** Every wording of the node's lock error has "must be unlocked"; some answers also say { locked: true }. */
function nodeError(status: number, message: string, locked: boolean): BsxError {
  return new BsxError(status, message, { fromNode: true, locked: locked || /must be unlocked/i.test(message) });
}

function errorFrom(status: number, body: string): BsxError {
  let fromNode: string | null = null;
  let locked = false;
  try {
    const o = obj(JSON.parse(body));
    if (typeof o.error === 'string' && o.error.trim()) fromNode = o.error.trim();
    locked = o.locked === true;
  } catch {
    fromNode = null;
  }
  if (fromNode) return nodeError(status, fromNode, locked);
  const message =
    status === 401 || status === 403
      ? 'Your BasicSwap turned this app away. Check its address and password.'
      : status === 502 || status === 503 || status === 504
        ? 'Your BasicSwap isn’t answering. It may be starting up.'
        : status >= 300 && status < 400
          ? 'Your BasicSwap sent this app to another page. Is this address BasicSwap’s own?'
          : `Your BasicSwap answered with an error (${status}).`;
  return new BsxError(status, message);
}

// ------------------------------------------------------------------------------------------------- the address

/**
 * A BasicSwap address as typed, scanned or pasted, tidied: the scheme and host with any port, nothing after.
 * StartOS serves BasicSwap over HTTPS on its onion and on the home network; a plain http address is taken only
 * for an onion or this device itself, where nothing in between can read it. Null when it isn't an address.
 */
export function parseBsxAddress(text: string): string | null {
  let s = text.trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!host || !/^[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/.test(host)) return null;
  const onion = /^[a-z2-7]{56}\.onion$/.test(host);
  if (host.endsWith('.onion') && !onion) return null;
  const local = host === 'localhost' || host === '127.0.0.1';
  if (u.protocol === 'http:' ? !(onion || local) : u.protocol !== 'https:') return null;
  return `${u.protocol}//${u.host.toLowerCase()}`;
}

export function isOnionAddress(base: string): boolean {
  return /^https?:\/\/[a-z2-7]{56}\.onion(:\d{1,5})?$/.test(base);
}

// -------------------------------------------------------------------------------------------------- the client

export interface BsxOfferFilter {
  /** The coin to receive, by the node's number for it */
  coinFrom?: number;
  /** The coin to pay */
  coinTo?: number;
  sortBy?: 'created_at' | 'rate';
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export interface BsxPlanRequest {
  /** The coin to receive, by the node's number for it */
  coinFrom: number;
  /** The coin to pay */
  coinTo: number;
  /** Exactly one of these three sets what the plan aims for */
  receive?: string;
  spend?: string;
  spendAll?: boolean;
  /** How far above the market rate an offer may sit, in percent. The node's own default is 5. */
  slipPercent?: number;
  maxBids?: number;
}

export interface BsxWithdrawal {
  /** The node's ticker: BTCB2 */
  ticker: string;
  address: string;
  /** Left out with `all` for Monero, which then sends everything */
  amount?: string;
  /** Take the fee from the amount, so the whole balance can leave. Not Monero. */
  feeFromAmount?: boolean;
  /** Monero only: send the whole balance */
  all?: boolean;
}

/** An offer to put on the order book. */
export interface BsxNewOffer {
  /** The coin this node sends, by the node's number for it */
  coinFrom: number;
  /** The coin it gets */
  coinTo: number;
  /** How much of coinFrom one swap sends */
  amount: string;
  /** coinTo for one coinFrom */
  rate: string;
  /** The least a bid can ask for. Left out, the node uses the coin's own minimum. */
  minBid?: string;
  mode: BsxOfferMode;
  /** fixed_total: all that may be sold across its swaps */
  total?: string;
  /** standing: what the wallet keeps whatever is bid */
  reserve?: string;
  /** How long it stays on the order book: 1 to 48 */
  validHours: number;
  /** The rule that accepts bids by itself (strategies()), or null for the maker to accept each one */
  strategyId: number | null;
}

/**
 * How long a swap's coins stay locked before a refund can be claimed, in hours. An offer has to say; this is what
 * BasicSwap's own new-offer page fills in.
 */
export const BSX_OFFER_LOCK_HOURS = 24;

/** The coins BasicSwap sends by "sweep all" instead of "take the fee from the amount". */
const SWEEPERS: ReadonlySet<string> = new Set(['XMR', 'WOW']);

interface CallOptions {
  body?: unknown;
  /** A form-encoded body, for the two pages that take no JSON */
  form?: Record<string, string>;
  timeoutMs?: number;
  /** The call moves money: it is sent once, and a lost answer is reported as uncertain */
  money?: boolean;
  /** Sign in first when there is no session, and again once when the node says the session lapsed */
  auth?: boolean;
}

export class BsxClient {
  readonly base: string;
  private readonly http: BsxHttp;
  private password: string | null;
  private session: string | null = null;
  private signingIn: Promise<void> | null = null;

  constructor(base: string, http: BsxHttp, password: string | null) {
    this.base = base;
    this.http = http;
    this.password = password;
  }

  setPassword(password: string | null): void {
    this.password = password;
    this.session = null;
  }

  /** Whether a session is held. It may still have lapsed on the node. */
  get signedIn(): boolean {
    return this.session != null;
  }

  /** Forgets the session, as when the app locks. The node's copy lapses by itself. */
  signOut(): void {
    this.session = null;
  }

  private async send(method: 'GET' | 'POST', path: string, o: CallOptions): Promise<BsxHttpResponse> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    let body = '';
    if (method === 'POST') {
      if (o.form) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        body = Object.entries(o.form)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join('&');
      } else {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(o.body ?? {});
      }
    }
    if (this.session && (o.auth ?? true)) headers.Cookie = `${BSX_COOKIE}=${this.session}`;
    try {
      return await this.http({ url: `${this.base}${path}`, method, headers, body, timeoutMs: o.timeoutMs ?? BSX_READ_MS });
    } catch (e) {
      const detail = e instanceof Error && e.message ? e.message : '';
      throw new BsxUnreachable(detail ? `Can’t reach your BasicSwap right now. ${detail}` : undefined, o.money === true);
    }
  }

  /**
   * Signs in with the website password and keeps the session id the node sends in its answer. The password goes
   * only to the address this client was made for, and only in this one call.
   */
  async signIn(): Promise<void> {
    if (this.signingIn) return this.signingIn;
    this.signingIn = (async () => {
      if (!this.password) throw new BsxError(401, 'This app isn’t paired with a BasicSwap.', { badPassword: true });
      // BasicSwap signs in at /login, which answers in JSON when asked in JSON. Some builds also serve the same
      // at /json/login, and on the others that path only says "Unauthorized", which is not a verdict on the password
      let answer: SignIn = { kind: 'other', status: 0, body: '' };
      for (const path of ['/login', '/json/login']) {
        const res = await this.send('POST', path, { body: { password: this.password }, auth: false });
        answer = readSignIn(res);
        if (answer.kind !== 'other') break;
      }
      if (answer.kind === 'refused') throw new BsxError(401, 'Your BasicSwap didn’t take that password.', { badPassword: true, fromNode: true });
      if (answer.kind === 'other') {
        if (answer.status >= 500) throw errorFrom(answer.status, answer.body);
        throw new BsxError(answer.status, 'That address answered, but not as BasicSwap does. Check the address.');
      }
      this.session = answer.session;
    })();
    try {
      await this.signingIn;
    } finally {
      this.signingIn = null;
    }
  }

  /**
   * One call. A 401, or a redirect to the sign-in page, means the session lapsed before the node looked at the
   * request, so signing in and sending once more is safe even for a call that moves money.
   */
  private async call(method: 'GET' | 'POST', path: string, o: CallOptions = {}): Promise<string> {
    if (!this.session) await this.signIn();
    let res = await this.send(method, path, o);
    if (res.status === 401 || (res.status >= 300 && res.status < 400)) {
      this.session = null;
      await this.signIn();
      res = await this.send(method, path, o);
      if (res.status === 401) throw new BsxError(401, 'Your BasicSwap keeps asking this app to sign in again.');
    }
    if (res.status !== 200) throw errorFrom(res.status, res.body);
    return res.body;
  }

  // ------------------------------------------------------------------------------------------------ reading

  async coins(): Promise<BsxCoin[]> {
    return parseCoins(await this.call('GET', '/json/coins'));
  }

  /** The order book. Offers that expired or were revoked are left out, and so are this node's own. */
  async offers(f: BsxOfferFilter = {}): Promise<BsxOffer[]> {
    const body: Record<string, unknown> = { sort_by: f.sortBy ?? 'rate', sort_dir: f.sortDir ?? 'asc' };
    if (f.coinFrom != null) body.coin_from = f.coinFrom;
    if (f.coinTo != null) body.coin_to = f.coinTo;
    if (f.limit != null) body.limit = f.limit;
    if (f.offset != null) body.offset = f.offset;
    const all = parseOffers(await this.call('POST', '/json/offers', { body }));
    return all.filter((o) => !o.expired && !o.revoked && !o.own);
  }

  async offer(id: string): Promise<BsxOffer | null> {
    requireId(id);
    return parseOffers(await this.call('GET', `/json/offers/${id}`))[0] ?? null;
  }

  /** This node's own bids and the swaps they became, newest first. */
  async myBids(o: { limit?: number; offset?: number } = {}): Promise<BsxBid[]> {
    const body: Record<string, unknown> = { sort_by: 'created_at', sort_dir: 'desc' };
    if (o.limit != null) body.limit = o.limit;
    if (o.offset != null) body.offset = o.offset;
    return parseBids(await this.call('POST', '/json/sentbids', { body }));
  }

  /** This node's own offers, newest first: the ones on the book and the ones that are over. */
  async myOffers(o: { limit?: number } = {}): Promise<BsxOffer[]> {
    const body: Record<string, unknown> = { sort_by: 'created_at', sort_dir: 'desc' };
    if (o.limit != null) body.limit = o.limit;
    return parseOffers(await this.call('POST', '/json/sentoffers', { body }));
  }

  /**
   * The bids other people placed on this node's offers, and the swaps they became, newest first. With `offerId`,
   * the bids on that one offer.
   */
  async receivedBids(o: { offerId?: string; limit?: number; offset?: number } = {}): Promise<BsxBid[]> {
    const body: Record<string, unknown> = { sort_by: 'created_at', sort_dir: 'desc' };
    if (o.offerId != null) {
      requireId(o.offerId);
      body.offer_id = o.offerId;
    }
    if (o.limit != null) body.limit = o.limit;
    if (o.offset != null) body.offset = o.offset;
    return parseBids(await this.call('POST', '/json/bids', { body }));
  }

  /** The node's rules for accepting bids by itself. */
  async strategies(): Promise<BsxStrategy[]> {
    return parseStrategies(await this.call('GET', '/json/automationstrategies'));
  }

  async timeline(bidId: string): Promise<BsxTimelineEntry[]> {
    requireId(bidId);
    return parseTimeline(await this.call('POST', `/json/bids/${bidId}/states`, { body: { with_events: true } }));
  }

  async balances(): Promise<BsxBalance[]> {
    return parseBalances(await this.call('GET', '/json/walletbalances'));
  }

  async wallet(ticker: string): Promise<BsxWallet> {
    return parseWallet(await this.call('GET', `/json/wallets/${requireTicker(ticker)}`));
  }

  /**
   * A fresh deposit address for one wallet. The node shows it as the wallet's address from then on, and coins sent
   * to an earlier address still arrive.
   */
  async newDepositAddress(ticker: string): Promise<string> {
    const a = readJson(await this.call('POST', `/json/wallets/${requireTicker(ticker)}/nextdepositaddr`, { body: {} }));
    const address = typeof a === 'string' ? a.trim() : '';
    if (!address || /\s/.test(address) || address.length > 300) throw new BsxError(200, 'Your BasicSwap sent no new address.');
    return address;
  }

  /** Prices in US dollars by the node's ticker, from the node's own price sources. */
  async prices(tickers: string[]): Promise<Record<string, string>> {
    if (tickers.length === 0) return {};
    const body = { coins: tickers.map(requireTicker).join(','), currency_to: 'USD', ttl: 600 };
    return parsePrices(await this.call('POST', '/json/coinprices', { body }));
  }

  /**
   * Whether the node's wallets are open. The bids list is the cheapest call that says so: it answers with the
   * lock error while they are closed.
   */
  async walletsOpen(): Promise<boolean> {
    try {
      // The lock error comes with status 200, so it only shows once the answer is read
      readJson(await this.call('POST', '/json/sentbids', { body: { limit: 1 } }));
      return true;
    } catch (e) {
      if (e instanceof BsxError && e.locked) return false;
      throw e;
    }
  }

  // ------------------------------------------------------------------------------------------- the wallets' lock

  /** Opens the wallets with their own encryption password, as upstream BasicSwap asks. */
  async openWallets(walletPassword: string): Promise<void> {
    const o = obj(readJson(await this.call('POST', '/json/unlock', { body: { password: walletPassword }, timeoutMs: BSX_OPEN_MS })));
    if (o.success !== true) throw new BsxError(200, 'Your BasicSwap didn’t open its wallets.');
  }

  /**
   * Opens the wallets the way the StartOS package of BasicSwap does for its own sign-in page: signing in there
   * with the website password opens them too. The page answers with a redirect either way, so the caller asks
   * walletsOpen() afterwards. Upstream BasicSwap ignores the extra field and opens nothing.
   */
  async openWalletsBySigningIn(): Promise<void> {
    if (!this.password) throw new BsxError(401, 'This app isn’t paired with a BasicSwap.', { badPassword: true });
    const res = await this.send('POST', '/login', { form: { password: this.password, unlock_wallets: '1' }, auth: false, timeoutMs: BSX_OPEN_MS });
    if (res.status === 401) throw new BsxError(401, 'Your BasicSwap didn’t take that password.', { badPassword: true, fromNode: true });
    if (res.status !== 200 && !(res.status >= 300 && res.status < 400)) throw errorFrom(res.status, res.body);
  }

  async closeWallets(): Promise<void> {
    readJson(await this.call('POST', '/json/lock', { body: {}, timeoutMs: BSX_OPEN_MS }));
  }

  // ------------------------------------------------------------------------------------------------ Smart Buy

  /** A plan to fill one buy from several offers. It moves nothing. */
  async plan(r: BsxPlanRequest): Promise<BsxPlan> {
    const targets = (r.receive != null ? 1 : 0) + (r.spend != null ? 1 : 0) + (r.spendAll ? 1 : 0);
    if (targets !== 1) throw new Error('A buy plan needs one of receive, spend or spendAll');
    const body: Record<string, unknown> = { coin_from: r.coinFrom, coin_to: r.coinTo, anchor: 'market' };
    if (r.receive != null) body.receive_amount = requireAmount(r.receive);
    if (r.spend != null) body.spend_amount = requireAmount(r.spend);
    if (r.spendAll) body.spend_max = true;
    if (r.slipPercent != null) body.slip_percent = r.slipPercent;
    if (r.maxBids != null) body.max_bids = r.maxBids;
    return parsePlan(await this.call('POST', '/json/bids/plan', { body }));
  }

  // ----------------------------------------------------------------------------------------------- moving money

  /**
   * One bid on one offer, for `amount` of the coin the offer sells. The node reads the price from the offer.
   * Sent once: if the answer is lost (bsxUncertain), look in myBids() before offering to try again.
   */
  async placeBid(offerId: string, amount: string): Promise<string> {
    requireId(offerId);
    const body = { offer_id: offerId, amount_from: requireAmount(amount) };
    const o = obj(readJson(await this.call('POST', '/json/bids/new', { body, timeoutMs: BSX_SEND_MS, money: true })));
    const id = str(o.bid_id);
    if (!isBsxId(id)) throw new BsxError(200, 'Your BasicSwap sent no bid id. Look in Activity before trying again.');
    return id;
  }

  /**
   * Places a plan's bids. `planId` joins a second try for the unfilled part to the buy it belongs to. Some parts
   * can fail while others are placed; the answer lists both. Sent once, like placeBid.
   */
  async placePlan(legs: Pick<BsxPlanLeg, 'offerId' | 'amount'>[], o: { planId?: string; legWaitMinutes?: number } = {}): Promise<BsxPlaced> {
    if (legs.length === 0) throw new Error('A buy plan with no parts places nothing');
    const body: Record<string, unknown> = {
      legs: legs.map((l) => {
        requireId(l.offerId);
        return { offer_id: l.offerId, amount: requireAmount(l.amount) };
      }),
    };
    if (o.planId) body.plan_id = o.planId;
    if (o.legWaitMinutes != null) body.plan_leg_timeout = o.legWaitMinutes;
    return parsePlaced(await this.call('POST', '/json/bids/bulk', { body, timeoutMs: BSX_SEND_MS, money: true }));
  }

  /** Gives up a bid or swap. The node refuses when coins are already locked and giving up would lose them. */
  async abandonBid(bidId: string): Promise<void> {
    requireId(bidId);
    readJson(await this.call('POST', `/json/bids/${bidId}`, { body: { abandon: 'true' }, timeoutMs: BSX_SEND_MS }));
  }

  /**
   * Puts an offer on the order book and answers with its id. No coins move until a bid on it is accepted, but with
   * a rule that accepts bids by itself that can be at once. Sent once: if the answer is lost (bsxUncertain), look
   * in myOffers() before offering to try again, or the book ends up with the offer twice.
   */
  async postOffer(o: BsxNewOffer): Promise<string> {
    if (!Number.isInteger(o.coinFrom) || !Number.isInteger(o.coinTo) || o.coinFrom === o.coinTo) throw new Error('An offer needs two different coins');
    if (!Number.isInteger(o.validHours) || o.validHours < 1 || o.validHours > 48) throw new Error('An offer stays up for 1 to 48 hours');
    const body: Record<string, unknown> = {
      coin_from: o.coinFrom,
      coin_to: o.coinTo,
      amt_from: requireAmount(o.amount),
      rate: requireAmount(o.rate),
      offer_mode: o.mode,
      validhrs: o.validHours,
      lockhrs: BSX_OFFER_LOCK_HOURS,
      automation_strat_id: o.strategyId ?? -1,
    };
    // The node takes a field that is there, even an empty one, as the person's choice
    if (o.minBid) body.amt_bid_min = requireAmount(o.minBid);
    if (o.mode === 'fixed_total') body.total_to_sell = requireAmount(o.total ?? '');
    if (o.mode === 'standing' && o.reserve) body.min_wallet_reserve = requireAmount(o.reserve);
    const a = obj(readJson(await this.call('POST', '/json/offers/new', { body, timeoutMs: BSX_SEND_MS, money: true })));
    const id = str(a.offer_id);
    if (!isBsxId(id)) throw new BsxError(200, 'Your BasicSwap sent no offer id. Look in Your offers before trying again.');
    return id;
  }

  /** Takes one of this node's offers off the order book. Swaps it already started carry on. */
  async revokeOffer(offerId: string): Promise<void> {
    requireId(offerId);
    const a = obj(readJson(await this.call('POST', `/json/revokeoffer/${offerId}`, { body: {}, timeoutMs: BSX_SEND_MS })));
    if (str(a.revoked_offer) !== offerId) throw new BsxError(200, 'Your BasicSwap didn’t say the offer was revoked. Look in Your offers.');
  }

  /**
   * Accepts a bid someone placed on one of this node's offers, which starts the swap and commits this node's coins
   * to it. Sent once, like placeBid: if the answer is lost, the bid's own state says whether it went through.
   */
  async acceptBid(bidId: string): Promise<void> {
    requireId(bidId);
    readJson(await this.call('POST', `/json/bids/${bidId}`, { body: { accept: 'true' }, timeoutMs: BSX_SEND_MS, money: true }));
  }

  /**
   * Sends coins out of one of the node's wallets and answers with the transaction id. Sent once: if the answer is
   * lost (bsxUncertain), look at the wallet before offering to try again.
   */
  async withdraw(w: BsxWithdrawal): Promise<string> {
    const ticker = requireTicker(w.ticker);
    const address = w.address.trim();
    if (!address || /\s/.test(address) || address.length > 300) throw new Error('Not an address');
    const body: Record<string, unknown> = { address };
    if (SWEEPERS.has(ticker)) {
      body.sweepall = w.all === true;
      if (!w.all) body.value = requireAmount(w.amount ?? '');
    } else {
      body.value = requireAmount(w.amount ?? '');
      body.subfee = w.feeFromAmount === true;
      // Litecoin has a second, private balance; this sends from the ordinary one
      if (ticker === 'LTC') body.type_from = 'plain';
    }
    const o = obj(readJson(await this.call('POST', `/json/wallets/${ticker}/withdraw`, { body, timeoutMs: BSX_SEND_MS, money: true })));
    const txid = str(o.txid);
    if (!txid) throw new BsxError(200, 'Your BasicSwap sent no transaction id. Look at the wallet before trying again.');
    return txid;
  }
}

type SignIn = { kind: 'ok'; session: string } | { kind: 'refused' } | { kind: 'other'; status: number; body: string };

/** What a sign-in answer says: a session, the node's own refusal of the password, or something else. */
function readSignIn(res: BsxHttpResponse): SignIn {
  let o: Record<string, unknown> = {};
  try {
    o = obj(JSON.parse(res.body));
  } catch {
    o = {};
  }
  const id = str(o.session_id);
  if (res.status === 200 && o.success === true && /^[A-Za-z0-9_\-.~+/=]{16,200}$/.test(id)) return { kind: 'ok', session: id };
  // Only these words are about the password. A bare 401 "Unauthorized" means the path isn't the sign-in at all
  if (res.status === 401 && typeof o.error === 'string' && /invalid password/i.test(o.error)) return { kind: 'refused' };
  return { kind: 'other', status: res.status, body: res.body };
}

function requireId(id: string): void {
  if (!isBsxId(id)) throw new Error('Not an offer or bid id');
}

function requireAmount(text: string): string {
  const a = bsxAmount(text);
  if (!a) throw new Error('Not an amount');
  return a;
}

function requireTicker(ticker: string): string {
  const t = ticker.trim().toUpperCase();
  if (!/^[A-Z0-9_]{2,16}$/.test(t)) throw new Error('Not a coin');
  return t;
}
