// A pretend BasicSwap: the parts of its JSON API that Swap on DEX uses (src/core/basicswap.ts), kept in memory,
// with no coins and no swaps behind it. The tests call handle() directly. Answers follow BasicSwap's
// js_server.py and http_server.py: errors come as { error } with status 200, a missing or lapsed session as 401,
// and most routes take POST only. Nothing here is real money.

import { randomBytes } from 'node:crypto';

export interface MockRequest {
  method: string;
  /** The path with any query, as in the request line */
  path: string;
  headers: Record<string, string>;
  body: string;
}

export interface MockResponse {
  status: number;
  body: string;
}

export interface MockOptions {
  password?: string;
  walletPassword?: string;
  /** The StartOS package's sign-in page: signing in there with the website password opens the wallets too */
  startosSignIn?: boolean;
  /** The wallets start closed, as after a restart */
  locked?: boolean;
  /** A build that signs in at /json/login and has only the form at /login */
  signInUnderJson?: boolean;
  /** List Litecoin's MWEB balance as the node does: a variant of Litecoin, with no reading of its own */
  mweb?: boolean;
}

interface Coin {
  id: number;
  ticker: string;
  name: string;
  decimals: number;
}

interface Offer {
  id: string;
  from: Coin;
  to: Coin;
  /** In the selling coin's smallest unit */
  amount: bigint;
  /** The paying coin's smallest units for one whole selling coin */
  rate: bigint;
  minBid: bigint;
  createdAt: number;
  expireAt: number;
  own: boolean;
  revoked: boolean;
  /** 0: the maker accepts each bid. 1: the node accepts every matching bid by itself */
  autoAccept: number;
  /** How often it can be filled. Null for an offer the node keeps no count for: other people's */
  mode: 'one_time' | 'fixed_total' | 'standing' | null;
  /** All it may sell across its swaps; 0 for a standing offer */
  total: bigint;
  /** What the wallet keeps whatever is bid, for a standing offer */
  reserve: bigint;
  /** Sold in swaps that completed */
  filled: bigint;
  fills: number;
  /** In swaps that are under way */
  inSwaps: bigint;
}

interface Bid {
  id: string;
  offer: Offer;
  amount: bigint;
  createdAt: number;
  states: [number, string][];
  planId: string | null;
  planTarget: bigint | null;
  /** Someone else placed it, on one of this node's offers */
  received: boolean;
}

/** The pretend network fee an offer's wallet must hold on top of what it sells, in the coin's smallest unit. */
const OFFER_FEE = 1000n;

export const MOCK_COINS: Coin[] = [
  { id: 2, ticker: 'BTC', name: 'Bitcoin', decimals: 8 },
  { id: 3, ticker: 'LTC', name: 'Litecoin', decimals: 8 },
  { id: 6, ticker: 'XMR', name: 'Monero', decimals: 12 },
  { id: 19, ticker: 'ETH', name: 'Ethereum', decimals: 18 },
  { id: 21, ticker: 'USDC_ARC', name: 'USDC (Arc)', decimals: 6 },
  { id: 22, ticker: 'BTCB2', name: 'Bitcoin Blake2b', decimals: 8 },
];

const GET_ALLOWED = new Set(['coins', 'walletbalances', 'wallets', 'offers', 'sentoffers', 'bids', 'sentbids', 'coinprices', 'networks', 'automationstrategies']);

function hexId(): string {
  return randomBytes(28).toString('hex');
}

/** "0.5" as a count of the coin's smallest unit. */
export function toUnits(text: string, decimals: number): bigint {
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error(`Invalid amount ${text}`);
  const [i, f = ''] = text.split('.');
  if (f.length > decimals) throw new Error(`Too many decimal places in amount ${text}`);
  return BigInt(i + f.padEnd(decimals, '0'));
}

export function fromUnits(v: bigint, decimals: number): string {
  const s = v.toString().padStart(decimals + 1, '0');
  const f = s.slice(-decimals).replace(/0+$/, '');
  return f ? `${s.slice(0, -decimals)}.${f}` : s.slice(0, -decimals);
}

class NodeError extends Error {}

export class MockBasicSwap {
  password: string;
  walletPassword: string;
  startosSignIn: boolean;
  signInUnderJson: boolean;
  mweb: boolean;
  locked: boolean;
  sessions = new Set<string>();
  offers: Offer[] = [];
  bids: Bid[] = [];
  /** Balances by ticker, in each coin's smallest unit */
  balances = new Map<string, bigint>();
  /** Coins on their way in and not confirmed yet, by ticker */
  pending = new Map<string, bigint>();
  /** How many deposit addresses each wallet has handed out, by ticker */
  addresses = new Map<string, number>();
  withdrawals: { ticker: string; body: Record<string, unknown>; txid: string }[] = [];
  /** Every request, for the tests to look through */
  seen: MockRequest[] = [];
  /** US dollars for one coin, by ticker */
  prices: Record<string, string> = { BTC: '48180', BTCB2: '184.2', XMR: '170.5', LTC: '82', ETH: '3200', USDC_ARC: '1' };
  /** Offer ids whose next bid the node refuses, as when an offer was taken a moment earlier */
  refuseBidsOn = new Set<string>();
  /** The node's rules for accepting bids by itself, as it lists them: [id, label, kind] */
  strategies: [number, string, number][] = [
    [1, 'Accept All', 2],
    [2, 'Accept Known', 2],
  ];
  /** The body of every offer posted, for the tests to look through */
  posted: Record<string, unknown>[] = [];
  now = 1_797_000_000;

  constructor(o: MockOptions = {}) {
    this.password = o.password ?? 'website-password';
    this.walletPassword = o.walletPassword ?? 'wallet-password';
    this.startosSignIn = o.startosSignIn ?? true;
    this.locked = o.locked ?? false;
    this.signInUnderJson = o.signInUnderJson ?? false;
    this.mweb = o.mweb ?? false;
    for (const c of MOCK_COINS) this.balances.set(c.ticker, 0n);
  }

  coin(key: string | number): Coin {
    const c = MOCK_COINS.find((x) => x.id === Number(key) || x.ticker === String(key).toUpperCase());
    if (!c) throw new NodeError(`Unknown coin ${key}`);
    return c;
  }

  fund(ticker: string, amount: string): void {
    const c = this.coin(ticker);
    this.balances.set(c.ticker, toUnits(amount, c.decimals));
  }

  /** Coins seen arriving in a wallet and not confirmed yet. "0" clears them. */
  incoming(ticker: string, amount: string): void {
    const c = this.coin(ticker);
    this.pending.set(c.ticker, toUnits(amount, c.decimals));
  }

  /** A bid of this node's own, placed as if from its own page. */
  addBid(offerId: string, amount: string): string {
    return this.newBid(offerId, amount, null, null).id;
  }

  /**
   * A bid someone else places on one of this node's offers. It waits for the maker as "Received", or is accepted
   * at once when the offer accepts bids by itself.
   */
  addReceivedBid(offerId: string, amount: string): string {
    const offer = this.offers.find((o) => o.id === offerId && o.own);
    if (!offer) throw new Error('No such offer of this node');
    if (offer.revoked || offer.expireAt <= this.now) throw new Error('Offer has expired');
    this.now += 1;
    const bid: Bid = { id: hexId(), offer, amount: toUnits(amount, offer.from.decimals), createdAt: this.now, states: [[this.now, 'Received']], planId: null, planTarget: null, received: true };
    this.bids.push(bid);
    if (offer.autoAccept > 0) this.accept(bid);
    return bid.id;
  }

  /** Whether an offer has sold, or has in swaps, all it may sell (offer_tracking_is_exhausted). */
  private exhausted(o: Offer): boolean {
    if (o.mode == null || o.mode === 'standing') return false;
    if (o.mode === 'one_time' && o.fills >= 1) return true;
    return o.total > 0n && o.total - (o.filled + o.inSwaps) <= 0n;
  }

  /** The maker's yes to a received bid: its coins are committed to the swap. */
  private accept(bid: Bid): void {
    const o = bid.offer;
    const state = bid.states[bid.states.length - 1][1];
    if (!bid.received) throw new NodeError('Bid was not received');
    if (o.revoked) throw new NodeError('Offer not active');
    if (bid.createdAt + 600 <= this.now) throw new NodeError('Bid expired');
    if (state !== 'Received' && state !== 'Auto accept failed') throw new NodeError(`Wrong bid state: ${state.toUpperCase().replace(/ /g, '_')}`);
    const have = this.balances.get(o.from.ticker) ?? 0n;
    if (bid.amount > have) throw new NodeError(`Insufficient funds: ${o.from.name}`);
    this.balances.set(o.from.ticker, have - bid.amount);
    o.inSwaps += bid.amount;
    this.now += 1;
    bid.states.push([this.now, 'Accepted']);
  }

  /** An offer of this node's own, as POST /json/offers/new reads one (parseOfferFormData in page_offers.py). */
  private newOffer(d: Record<string, unknown>): Offer {
    const from = this.coin(d.coin_from as string | number);
    const to = this.coin(d.coin_to as string | number);
    if (from === to) throw new NodeError('Parse errors: Coins from and to must be different.');
    const amount = toUnits(String(d.amt_from ?? ''), from.decimals);
    const rate = toUnits(String(d.rate ?? ''), to.decimals);
    if (amount === 0n || rate === 0n) throw new NodeError('Parse errors: Amount From');
    const minBid = 'amt_bid_min' in d ? toUnits(String(d.amt_bid_min), from.decimals) : toUnits('0.00001', from.decimals);
    if (minBid > amount) throw new NodeError('Parse errors: Minimum Purchase Quantity out of range');
    const mode = d.offer_mode == null ? null : (String(d.offer_mode) as Offer['mode']);
    if (mode != null && !['one_time', 'fixed_total', 'standing'].includes(mode)) throw new NodeError(`Parse errors: Unknown offer tracking mode: ${mode}`);
    let total = 0n;
    if (mode === 'one_time') total = amount;
    if (mode === 'fixed_total') {
      if (d.total_to_sell == null) throw new NodeError('Parse errors: Total to sell is required for a fixed total offer');
      total = toUnits(String(d.total_to_sell), from.decimals);
      if (total < amount) throw new NodeError('Parse errors: Total to sell must be at least the amount per swap');
    }
    const reserve = mode === 'standing' && d.min_wallet_reserve != null ? toUnits(String(d.min_wallet_reserve), from.decimals) : 0n;
    // The lock time has no default on this route: an offer without one is turned away
    const lockHours = Number(d.lockhrs ?? -1);
    if (!(lockHours >= 2 && lockHours <= 96)) throw new NodeError('Invalid lock_value time');
    const hours = Number(d.validhrs ?? 1);
    if (hours * 3600 < 600) throw new NodeError('Offer TTL too low');
    if (hours > 48) throw new NodeError('Offer TTL too high');
    const strategy = Number(d.automation_strat_id ?? -1);
    if (strategy !== -1 && !this.strategies.some(([id]) => id === strategy)) throw new NodeError('Unknown automation strategy');
    const have = this.balances.get(from.ticker) ?? 0n;
    if (amount + OFFER_FEE > have) throw new NodeError(`Insufficient funds: ${fromUnits(amount, from.decimals)} ${from.name} with estimated fee ${fromUnits(OFFER_FEE, from.decimals)}`);
    this.now += 1;
    const offer: Offer = {
      id: hexId(),
      from,
      to,
      amount,
      rate,
      minBid,
      createdAt: this.now,
      expireAt: this.now + hours * 3600,
      own: true,
      revoked: false,
      autoAccept: strategy === -1 ? 0 : strategy === 2 ? 2 : 1,
      mode,
      total,
      reserve,
      filled: 0n,
      fills: 0,
      inSwaps: 0n,
    };
    this.offers.push(offer);
    this.posted.push(d);
    return offer;
  }

  private depositAddress(c: Coin): string {
    const n = this.addresses.get(c.ticker) ?? 1;
    return n === 1 ? `pretend-${c.ticker.toLowerCase()}-address` : `pretend-${c.ticker.toLowerCase()}-address-${n}`;
  }

  /** An offer selling `amount` of `sell` for `pay`, at `rate` of `pay` for one `sell`. */
  addOffer(sell: string, pay: string, amount: string, rate: string, o: { minBid?: string; own?: boolean; revoked?: boolean; expired?: boolean } = {}): string {
    const from = this.coin(sell);
    const to = this.coin(pay);
    const offer: Offer = {
      id: hexId(),
      from,
      to,
      amount: toUnits(amount, from.decimals),
      rate: toUnits(rate, to.decimals),
      minBid: toUnits(o.minBid ?? '0.01', from.decimals),
      createdAt: this.now - 600,
      expireAt: o.expired ? this.now - 60 : this.now + 7200,
      own: o.own ?? false,
      revoked: o.revoked ?? false,
      autoAccept: 1,
      mode: null,
      total: 0n,
      reserve: 0n,
      filled: 0n,
      fills: 0,
      inSwaps: 0n,
    };
    this.offers.push(offer);
    return offer.id;
  }

  /** Every session lapses, as after the node's session timeout or a restart. */
  expireSessions(): void {
    this.sessions.clear();
  }

  /** Moves a bid along: its state as the node would word it. */
  advance(bidId: string, state: string): void {
    const b = this.bids.find((x) => x.id === bidId);
    if (!b) throw new Error('No such bid');
    this.now += 60;
    b.states.push([this.now, state]);
    // A swap on one of this node's offers that ends is counted, and an offer with nothing left leaves the book
    if (!b.received) return;
    const o = b.offer;
    if (state === 'Completed') {
      o.inSwaps -= b.amount;
      o.filled += b.amount;
      o.fills += 1;
      if (this.exhausted(o)) o.revoked = true;
    } else if (/^(Timed-out|Abandoned|Failed, refunded)$/.test(state)) {
      o.inSwaps -= b.amount;
      this.balances.set(o.from.ticker, (this.balances.get(o.from.ticker) ?? 0n) + b.amount);
    }
  }

  private cost(offer: Offer, amount: bigint): bigint {
    const one = 10n ** BigInt(offer.from.decimals);
    return (amount * offer.rate + one - 1n) / one;
  }

  private offerJson(o: Offer): Record<string, unknown> {
    return {
      swap_type: 2,
      addr_from: 'npub-maker',
      addr_to: '',
      offer_id: o.id,
      created_at: o.createdAt,
      expire_at: o.expireAt,
      coin_from: o.from.name,
      coin_to: o.to.name,
      amount_from: fromUnits(o.amount, o.from.decimals),
      amount_to: fromUnits(this.cost(o, o.amount), o.to.decimals),
      rate: fromUnits(o.rate, o.to.decimals),
      min_bid_amount: fromUnits(o.minBid, o.from.decimals),
      is_expired: o.expireAt <= this.now,
      is_own_offer: o.own,
      is_revoked: o.revoked,
      is_public: true,
      auto_accept_type: o.autoAccept,
      // The node keeps count for its own offers only
      ...(o.mode
        ? {
            tracking_mode: { one_time: 1, fixed_total: 2, standing: 3 }[o.mode],
            tracking_mode_str: { one_time: 'One-time', fixed_total: 'Fixed total', standing: 'Standing' }[o.mode],
            tracking_exhausted: this.exhausted(o),
            tracking_fills_completed: o.fills,
            tracking_max_fills: o.mode === 'one_time' ? 1 : 0,
            tracking_filled_amount: fromUnits(o.filled, o.from.decimals),
            tracking_total_budget: fromUnits(o.total, o.from.decimals),
            tracking_in_flight_amount: fromUnits(o.inSwaps, o.from.decimals),
            ...(o.mode !== 'standing' ? { tracking_remaining: fromUnits(o.total - o.filled - o.inSwaps > 0n ? o.total - o.filled - o.inSwaps : 0n, o.from.decimals) } : {}),
            ...(o.reserve > 0n ? { tracking_min_wallet_reserve: fromUnits(o.reserve, o.from.decimals) } : {}),
          }
        : {}),
    };
  }

  private bidJson(b: Bid): Record<string, unknown> {
    const o = b.offer;
    return {
      bid_id: b.id,
      offer_id: o.id,
      created_at: b.createdAt,
      expire_at: b.createdAt + 600,
      coin_from: o.from.name,
      coin_to: o.to.name,
      amount_from: fromUnits(b.amount, o.from.decimals),
      amount_to: fromUnits(this.cost(o, b.amount), o.to.decimals),
      bid_rate: fromUnits(o.rate, o.to.decimals),
      bid_state: b.states[b.states.length - 1][1],
      addr_from: b.received ? 'npub-them' : 'npub-me',
      addr_to: '',
      plan_id: b.planId,
      ...(b.planId ? { plan_target: b.planTarget == null ? null : fromUnits(b.planTarget, o.from.decimals) } : {}),
    };
  }

  private requireOpen(what: string): void {
    if (this.locked) throw new NodeError(`Wallet locked: ${what} wallet must be unlocked`);
  }

  private newBid(offerId: string, amountText: string, planId: string | null, planTarget: bigint | null): Bid {
    if (!/^[0-9a-f]{56}$/.test(offerId)) throw new NodeError('Invalid offer id size');
    const offer = this.offers.find((o) => o.id === offerId);
    if (!offer) throw new NodeError('Offer not found');
    if (this.refuseBidsOn.delete(offerId)) throw new NodeError('Offer has no remaining amount');
    if (offer.revoked || offer.expireAt <= this.now) throw new NodeError('Offer has expired');
    const amount = toUnits(amountText, offer.from.decimals);
    if (amount < offer.minBid) throw new NodeError('Bid amount below minimum');
    if (amount > offer.amount) throw new NodeError('Bid amount above offer amount');
    const cost = this.cost(offer, amount);
    const have = this.balances.get(offer.to.ticker) ?? 0n;
    if (cost > have) throw new NodeError(`Insufficient funds: ${offer.to.name}`);
    this.balances.set(offer.to.ticker, have - cost);
    offer.amount -= amount;
    this.now += 1;
    const bid: Bid = { id: hexId(), offer, amount, createdAt: this.now, states: [[this.now, 'Sent']], planId, planTarget, received: false };
    this.bids.push(bid);
    return bid;
  }

  private plan(d: Record<string, unknown>): Record<string, unknown> {
    const from = this.coin(d.coin_from as string | number);
    const to = this.coin(d.coin_to as string | number);
    const targets = ['receive_amount', 'spend_amount'].filter((k) => d[k] != null).length + (d.spend_max === true ? 1 : 0);
    if (targets !== 1) throw new NodeError('Requires one of receive_amount, spend_amount or spend_max');
    if (d.receive_amount == null) throw new NodeError('This pretend node plans by receive_amount only');
    let left = toUnits(String(d.receive_amount), from.decimals);
    const maxBids = Number(d.max_bids ?? 15);
    const book = this.offers
      .filter((o) => o.from === from && o.to === to && !o.revoked && o.expireAt > this.now && o.amount > 0n)
      .sort((a, b) => (a.rate < b.rate ? -1 : a.rate > b.rate ? 1 : 0));
    const legs: Record<string, unknown>[] = [];
    const excluded: Record<string, unknown>[] = [];
    let receive = 0n;
    let spend = 0n;
    for (const o of book) {
      if (o.own) {
        excluded.push({ offer_id: o.id, amount: fromUnits(o.amount, from.decimals), rate: fromUnits(o.rate, to.decimals), cost: '0', reason: 'own offer', own: true });
        continue;
      }
      if (left === 0n || legs.length >= maxBids) break;
      const take = left < o.amount ? left : o.amount;
      if (take < o.minBid) continue;
      const cost = this.cost(o, take);
      legs.push({ offer_id: o.id, amount: fromUnits(take, from.decimals), rate: fromUnits(o.rate, to.decimals), cost: fromUnits(cost, to.decimals), own: false });
      left -= take;
      receive += take;
      spend += cost;
    }
    const one = 10n ** BigInt(from.decimals);
    const avg = receive > 0n ? (spend * one) / receive : 0n;
    return {
      coin_from: from.name,
      coin_to: to.name,
      legs,
      excluded,
      num_bids: legs.length,
      total_receive: fromUnits(receive, from.decimals),
      fees: '0',
      net_receive: fromUnits(receive, from.decimals),
      total_spend: fromUnits(spend, to.decimals),
      avg_rate: fromUnits(avg, to.decimals),
      market_rate: null,
      limit_rate: null,
      pct_vs_market: null,
      mode: 'receive',
      unfilled: fromUnits(left, from.decimals),
      exhaustive: true,
    };
  }

  private bulk(d: Record<string, unknown>): Record<string, unknown> {
    const legs = d.legs;
    if (!Array.isArray(legs) || legs.length === 0) throw new NodeError('Requires a list of legs');
    const planId = typeof d.plan_id === 'string' && d.plan_id ? d.plan_id : randomBytes(16).toString('hex');
    const first = this.offers.find((o) => o.id === (legs[0] as { offer_id?: string }).offer_id);
    let target = 0n;
    if (first) for (const l of legs as { amount: string }[]) target += toUnits(String(l.amount), first.from.decimals);
    const placed: Record<string, unknown>[] = [];
    const failed: Record<string, unknown>[] = [];
    for (const l of legs as { offer_id: string; amount: string }[]) {
      try {
        const bid = this.newBid(l.offer_id, String(l.amount), planId, target);
        placed.push({ offer_id: l.offer_id, bid_id: bid.id, amount: String(l.amount), rate: fromUnits(bid.offer.rate, bid.offer.to.decimals) });
      } catch (e) {
        failed.push({ offer_id: l.offer_id, amount: String(l.amount), error: (e as Error).message });
      }
    }
    return { placed, failed, plan_id: planId };
  }

  private withdraw(ticker: string, d: Record<string, unknown>): Record<string, unknown> {
    const c = this.coin(ticker);
    const address = d.address;
    if (typeof address !== 'string' || !address) throw new NodeError('Missing address');
    const have = this.balances.get(c.ticker) ?? 0n;
    let amount: bigint;
    if (c.ticker === 'XMR') {
      if (typeof d.sweepall !== 'boolean') throw new NodeError('Missing sweepall');
      amount = d.sweepall ? have : toUnits(String(d.value), c.decimals);
    } else {
      if (typeof d.subfee !== 'boolean') throw new NodeError('Missing subfee');
      amount = toUnits(String(d.value), c.decimals);
    }
    if (amount === 0n || amount > have) throw new NodeError('Insufficient funds');
    this.balances.set(c.ticker, have - amount);
    const txid = randomBytes(32).toString('hex');
    this.withdrawals.push({ ticker: c.ticker, body: d, txid });
    return { txid };
  }

  private json(path: string[], method: string, d: Record<string, unknown>): unknown {
    const route = path[0] ?? '';
    if (route === 'coins') {
      const coins: Record<string, unknown>[] = MOCK_COINS.map((c) => ({ id: c.id, ticker: c.ticker, name: c.name, active: true, decimal_places: c.decimals, min_amount: '0.00001', max_amount: '21000000' }));
      if (this.mweb) coins.push({ id: 15, ticker: 'LTC', name: 'Litecoin MWEB', active: false, decimal_places: 8, min_amount: '0.00001', max_amount: '21000000', variant: 'MWEB' });
      return coins;
    }
    if (route === 'unlock') {
      if (d.password !== this.walletPassword) throw new NodeError('Invalid password');
      this.locked = false;
      return { success: true };
    }
    if (route === 'lock') {
      this.locked = true;
      return { success: true };
    }
    if (route === 'walletbalances') {
      const mweb = { id: 15, name: 'Litecoin MWEB', balance: '0.0', pending: '0.0', ticker: 'LTC', symbol: 'LTC', connection_type: 'electrum', have_data: false, updating: false, locked: this.locked };
      const all: Record<string, unknown>[] = MOCK_COINS.map((c) => ({
        id: c.id,
        name: c.name,
        balance: fromUnits(this.balances.get(c.ticker) ?? 0n, c.decimals),
        pending: (this.pending.get(c.ticker) ?? 0n) > 0n ? fromUnits(this.pending.get(c.ticker)!, c.decimals) : '0.0',
        ticker: c.ticker,
        symbol: c.ticker === 'BTCB2' ? 'XBT' : c.ticker,
        connection_type: 'rpc',
        have_data: true,
        updating: false,
        locked: this.locked,
      }));
      return this.mweb ? [...all, mweb] : all;
    }
    if (route === 'coinprices') {
      const rates: Record<string, string> = {};
      for (const t of String(d.coins ?? '').split(',')) if (this.prices[t]) rates[t] = this.prices[t];
      return { currency: 'USD', source: 'pretend', rates };
    }
    if (route === 'offers' || route === 'sentoffers') {
      if (this.locked) return { error: 'Wallet must be unlocked to view offers. Please unlock your Bitcoin wallet.', locked: true };
      if (path[1] === 'new') {
        if (method !== 'POST') throw new NodeError('POST required');
        return { offer_id: this.newOffer(d).id };
      }
      if (path[1]) return this.offers.filter((o) => o.id === path[1]).map((o) => this.offerJson(o));
      let book = this.offers.filter((o) => (route === 'sentoffers' ? o.own : true));
      if (d.coin_from != null && Number(d.coin_from) !== -1) book = book.filter((o) => o.from === this.coin(d.coin_from as number));
      if (d.coin_to != null && Number(d.coin_to) !== -1) book = book.filter((o) => o.to === this.coin(d.coin_to as number));
      if (d.sort_by === 'rate') book = [...book].sort((a, b) => (a.rate < b.rate ? -1 : a.rate > b.rate ? 1 : 0));
      if (d.sort_dir === 'desc') book = [...book].reverse();
      if (d.limit != null) book = book.slice(0, Number(d.limit));
      return book.map((o) => this.offerJson(o));
    }
    if (route === 'revokeoffer') {
      this.requireOpen('Bitcoin');
      const offer = this.offers.find((o) => o.id === path[1] && o.own);
      if (!offer) throw new NodeError('Offer not found');
      offer.revoked = true;
      return { revoked_offer: offer.id };
    }
    if (route === 'automationstrategies') {
      this.requireOpen('Bitcoin');
      return this.strategies;
    }
    if (route === 'sentbids') {
      if (this.locked) return { error: 'Wallet must be unlocked to view bids. Please unlock your Bitcoin wallet.', locked: true };
      const mine = this.bids.filter((b) => !b.received).reverse();
      const limit = d.limit == null ? mine.length : Number(d.limit);
      return mine.slice(Number(d.offset ?? 0), Number(d.offset ?? 0) + limit).map((b) => this.bidJson(b));
    }
    if (route === 'wallets') {
      this.requireOpen('Bitcoin');
      const c = this.coin(path[1] ?? '');
      if (path[2] === 'withdraw') {
        if (method !== 'POST') throw new NodeError('POST required');
        return this.withdraw(c.ticker, d);
      }
      if (path[2] === 'nextdepositaddr') {
        this.addresses.set(c.ticker, (this.addresses.get(c.ticker) ?? 1) + 1);
        return this.depositAddress(c);
      }
      if (path[2]) throw new NodeError('Unknown command');
      return {
        deposit_address: this.depositAddress(c),
        balance: fromUnits(this.balances.get(c.ticker) ?? 0n, c.decimals),
        unconfirmed: fromUnits(this.pending.get(c.ticker) ?? 0n, c.decimals),
        expected_seed: true,
        encrypted: true,
        locked: false,
        connection_type: 'rpc',
      };
    }
    if (route === 'bids') {
      this.requireOpen('Bitcoin');
      if (path[1] === 'new') return { bid_id: this.newBid(String(d.offer_id ?? ''), String(d.amount_from ?? ''), null, null).id };
      if (path[1] === 'plan') return this.plan(d);
      if (path[1] === 'bulk') return this.bulk(d);
      if (!path[1]) {
        // The bids on one offer, or every bid someone else placed on this node's offers, newest first
        const got = this.bids.filter((b) => (d.offer_id != null ? b.offer.id === d.offer_id : b.received)).reverse();
        const limit = d.limit == null ? got.length : Number(d.limit);
        return got.slice(Number(d.offset ?? 0), Number(d.offset ?? 0) + limit).map((b) => this.bidJson(b));
      }
      const bid = this.bids.find((b) => b.id === path[1]);
      if (!bid) return { error: 'Unknown bid id' };
      if (d.accept != null) this.accept(bid);
      else if (d.abandon != null) {
        if (/locked/i.test(bid.states[bid.states.length - 1][1])) throw new NodeError('Cannot abandon a bid with coins locked');
        this.now += 1;
        bid.states.push([this.now, 'Abandoned']);
      }
      if (path[2] === 'states') {
        return d.with_events != null ? bid.states.map(([at, s]) => [at, 'state', s]).concat([[bid.createdAt, 'event', 'Bid sent']]) : bid.states;
      }
      return this.bidJson(bid);
    }
    throw new NodeError('Unknown method');
  }

  async handle(req: MockRequest): Promise<MockResponse> {
    this.seen.push(req);
    const url = new URL(req.path, 'http://pretend');
    const parts = url.pathname.split('/').filter(Boolean);
    const type = Object.entries(req.headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
    const isJson = type.includes('application/json');
    const cookie = Object.entries(req.headers).find(([k]) => k.toLowerCase() === 'cookie')?.[1] ?? '';
    const session = /(?:^|;\s*)basicswap_session_id=([^;]+)/.exec(cookie)?.[1] ?? null;
    const signedIn = session != null && this.sessions.has(session);
    const out = (status: number, o: unknown): MockResponse => ({ status, body: typeof o === 'string' ? o : JSON.stringify(o) });

    // Signing in asked for in JSON: at /login, as BasicSwap's http_server.py has it, or under /json on other builds
    const jsonSignIn = this.signInUnderJson ? parts[0] === 'json' && parts[1] === 'login' : parts[0] === 'login' && parts.length === 1 && isJson;
    if (jsonSignIn && req.method === 'POST') {
      let password: unknown = null;
      try {
        password = (JSON.parse(req.body) as { password?: unknown }).password;
      } catch {
        password = null;
      }
      if (password !== this.password) return out(401, { error: 'Invalid password' });
      const id = randomBytes(24).toString('base64url');
      this.sessions.add(id);
      return out(200, { success: true, session_id: id });
    }
    // The sign-in page, as a form
    if (parts[0] === 'login' && parts.length === 1) {
      if (req.method !== 'POST') return out(200, '<html>Login Required</html>');
      if (isJson) return out(401, '<html>Invalid password.</html>');
      const form = new URLSearchParams(req.body);
      if (form.get('password') !== this.password) return out(401, '<html>Invalid password.</html>');
      this.sessions.add(randomBytes(24).toString('base64url'));
      if (this.startosSignIn && form.get('unlock_wallets') === '1') this.locked = false;
      return out(302, '');
    }
    if (parts[0] !== 'json') return signedIn ? out(200, '<html>BasicSwap</html>') : out(302, '');

    if (!signedIn) return out(401, { error: 'Unauthorized' });
    if (req.method !== 'POST' && !GET_ALLOWED.has(parts[1] ?? '')) return out(405, { error: 'POST required' });
    try {
      let data: Record<string, unknown> = {};
      if (req.method === 'POST' && req.body !== '') data = JSON.parse(req.body) as Record<string, unknown>;
      else if (req.method === 'POST' && ['bids', 'sentbids'].includes(parts[1] ?? '') && parts.length > 2) throw new NodeError('No post data');
      // Every answer is JSON, a bare string included: a new address comes back in quotes
      return out(200, JSON.stringify(this.json(parts.slice(1), req.method, data)));
    } catch (e) {
      // The node turns anything a handler throws into { error }, with status 200
      return out(200, { error: e instanceof Error ? e.message : String(e) });
    }
  }
}
