// Swap on DEX: the person's own BasicSwap (src/core/basicswap.ts), opened from the Market tab. Crossbill pairs
// with it by its address and website password, keeps the password in the Keychain (the server's vault on StartOS),
// and from then on asks the node for its order book, its bids and its wallets. The node holds the keys and runs
// the swaps; nothing here does.
//
// BasicSwap has one password and no narrower key, so this password can do all that BasicSwap's own page can.
// It is read from the Keychain only to sign in, and it is forgotten in memory whenever the app locks.
//
// This file also remembers where the person was in Swap on DEX and what they had typed, in memory only, so that
// leaving for another tab and coming back returns to the same screen. That, too, is forgotten when the app locks.
//
// Everything the controller needs from the rest of the app comes through SwapHost, so the tests run it against a
// pretend node (tools/bsx-mock) with no iPhone behind it.

import {
  BsxClient,
  BsxError,
  bsxAmount,
  bsxMoreThan,
  bsxUncertain,
  isOnionAddress,
  parseBsxAddress,
  type BsxBalance,
  type BsxBid,
  type BsxCoin,
  type BsxHttpRequest,
  type BsxHttpResponse,
  type BsxOffer,
  type BsxPlaced,
  type BsxPlan,
  type BsxTimelineEntry,
  type BsxWallet,
} from '../core/basicswap';

export const SWAP_FILE = 'swap.json';
/** What was being sent when the app last had no answer: a note for the person, nothing that can be sent again */
export const SWAP_UNSURE_FILE = 'swap-unsure.json';

/** A buy plan older than this is planned again before it can be confirmed: the book moves. */
export const SWAP_PLAN_FRESH_MS = 90_000;
/** BasicSwap's website password, in the Keychain (in the server's vault on StartOS) */
export const SWAP_PASSWORD_KEY = 'swap.password';

/** Extra time a call gets through Tor, for its extra hops. */
const TOR_SLACK_MS = 30_000;

/** The node's numbers for the pair Swap on DEX opens on: buy XBT, pay with BTC. */
export const SWAP_XBT = 22;
export const SWAP_BTC = 2;

/** How many swaps Activity shows before "Load more", and how many each tap adds. */
export const SWAP_ACTIVITY_PAGE = 10;
/** The fewest swaps asked of the node at a time, so a few taps of "Load more" need no second reading. */
const BIDS_AT_LEAST = 50;

/** XBT leads every list of coins here, then the rest in the node's own order. */
function xbtFirst<T extends { id: number }>(list: T[]): T[] {
  return [...list.filter((c) => c.id === SWAP_XBT), ...list.filter((c) => c.id !== SWAP_XBT)];
}

/** What the app keeps about the paired BasicSwap. No secret: the password is in the Keychain. */
export interface SwapLink {
  /** Scheme and host, as parseBsxAddress gives it */
  base: string;
  pairedAt: number;
}

export type SwapSection = 'buy' | 'activity' | 'wallets';

/** A screen of Swap on DEX. The first is always home; the rest are opened from it and closed back to it. */
export type SwapPlace =
  | { screen: 'home' }
  | { screen: 'offers' }
  | { screen: 'offer'; id: string }
  | { screen: 'bid'; id: string }
  | { screen: 'wallet'; ticker: string }
  | { screen: 'plan' }
  | { screen: 'withdraw'; ticker: string }
  | { screen: 'confirm'; what: SwapSpend };

/** Something that moves coins, as the person set it up and is about to confirm. */
export type SwapSpend =
  | { kind: 'bid'; offerId: string; amount: string }
  | { kind: 'plan' }
  | { kind: 'withdraw'; ticker: string; address: string; amount: string; feeFromAmount: boolean; all: boolean };

/** A Smart Buy plan and what it was asked for. */
export interface SwapPlanned {
  pair: SwapPair;
  /** What the person asked to receive */
  receive: string;
  plan: BsxPlan;
  /** unix ms */
  at: number;
}

/**
 * A bid or a withdrawal whose answer never came. BasicSwap takes no request id, so it can't be asked about or sent
 * again safely by the app: the person looks, and decides.
 */
export interface SwapUnsure {
  kind: 'bid' | 'plan' | 'withdraw';
  /** In words: "a bid for 0.25 XBT" */
  what: string;
  /** unix ms */
  at: number;
}

export type SwapOutcome<T> = { kind: 'done'; result: T } | { kind: 'unsure'; unsure: SwapUnsure };

export interface SwapPair {
  /** The coin to receive, by the node's number for it */
  receive: number;
  /** The coin to pay */
  pay: number;
}

export interface SwapState {
  link: SwapLink | null;
  coins: BsxCoin[];
  balances: BsxBalance[];
  /** US dollars for one coin, by the node's ticker */
  prices: Record<string, string>;
  pair: SwapPair;
  /** The order book for `pair`, cheapest first */
  offers: BsxOffer[];
  /** The node's own bids and swaps, newest first */
  bids: BsxBid[];
  /** How many of them Activity shows: ten, and ten more for each "Load more" */
  activityShown: number;
  /** Whether the node's wallets are open. Null until the node has said. */
  walletsOpen: boolean | null;
  /** The StartOS server's Swap spending switch is off: bids and withdrawals would be refused there */
  spendingOff: boolean;
  loading: boolean;
  /** Why the last reading failed, in words */
  error: string | null;
  /** The node no longer takes the password this app holds: pairing again is the way out */
  needsPairing: string | null;
  /** unix ms of the last good reading */
  updatedAt: number;
  /** Home's section */
  section: SwapSection;
  /** The screens open, home first */
  places: SwapPlace[];
  /** Set while the "Leave Swap on DEX?" box is up: where the person was heading */
  leaving: string | null;
  /** The Smart Buy plan on the table, if any */
  planned: SwapPlanned | null;
  /** A bid or withdrawal with no answer yet, to be checked by eye */
  unsure: SwapUnsure | null;
  /** What just happened, said once on the first screen */
  notice: string | null;
}

/** What the controller needs from the rest of the app. */
export interface SwapHost {
  /** Sends one request and never follows a redirect; through Tor when `tor`. Throws when nothing came back. */
  http(req: BsxHttpRequest, tor: boolean): Promise<BsxHttpResponse>;
  vaultGet(key: string): Promise<string | null>;
  vaultSet(key: string, value: string): Promise<void>;
  vaultDelete(key: string): Promise<void>;
  readJson<T>(name: string): Promise<T | null>;
  writeJson(name: string, value: unknown): Promise<void>;
  removeJson(name: string): Promise<void>;
  /** The embedded Tor exists here: the iPhone app */
  torAvailable(): boolean;
  /** Starts Tor, or reopens what iOS took back while the app was suspended */
  ensureTor(): Promise<void>;
  /** Requests are carried by the Crossbill server, which reaches any address itself: the StartOS build */
  viaServer(): boolean;
  /**
   * Whether the Crossbill server passes bids and withdrawals on: its Swap spending switch, set in StartOS. Only the
   * StartOS build has one; where this is absent, nothing stands between the app and the node.
   */
  spendingAllowed?(): Promise<boolean>;
  /** The duress PIN opened the app: Swap on DEX shows nothing paired in this session */
  inDecoy(): boolean;
  /** Face ID, or the app PIN when Face ID doesn't confirm it's you. Throws "Cancelled" */
  confirmPresence(reason: string): Promise<void>;
  /** Uses up a two-factor code when two-factor is on; nothing otherwise */
  checkSecondFactor(code: string | undefined): Promise<void>;
  changed(): void;
  now(): number;
}

/** A Swap on DEX error in words for the screens. */
export function swapError(e: unknown): string {
  if (e instanceof Error) {
    if (/Tor is not connected/i.test(e.message)) return 'Tor isn’t connected yet. Try again in a moment.';
    return e.message;
  }
  return String(e);
}

const HOME: SwapPlace = { screen: 'home' };

function emptyState(): SwapState {
  return {
    link: null,
    coins: [],
    balances: [],
    prices: {},
    pair: { receive: SWAP_XBT, pay: SWAP_BTC },
    offers: [],
    bids: [],
    activityShown: SWAP_ACTIVITY_PAGE,
    walletsOpen: null,
    spendingOff: false,
    loading: false,
    error: null,
    needsPairing: null,
    updatedAt: 0,
    section: 'buy',
    places: [HOME],
    leaving: null,
    planned: null,
    unsure: null,
    notice: null,
  };
}

export class SwapController {
  state: SwapState = emptyState();
  private readonly host: SwapHost;
  private client: BsxClient | null = null;
  private refreshing: Promise<void> | null = null;
  /** What the person typed and hasn't sent, by field. Memory only. */
  private drafts = new Map<string, string>();
  /** A bid or withdrawal is being approved or sent: no second one starts meanwhile */
  private sending = false;
  /** How many swaps the last reading asked the node for. Fewer came back: the node has no more. */
  private bidsAsked = 0;

  constructor(host: SwapHost) {
    this.host = host;
  }

  get paired(): boolean {
    return this.state.link != null && !this.host.inDecoy();
  }

  private set(patch: Partial<SwapState>): void {
    this.state = { ...this.state, ...patch };
    this.host.changed();
  }

  async init(): Promise<void> {
    const link = await this.host.readJson<SwapLink>(SWAP_FILE);
    const unsure = await this.host.readJson<SwapUnsure>(SWAP_UNSURE_FILE);
    const ok = link && parseBsxAddress(link.base) === link.base ? link : null;
    this.state = { ...this.state, link: ok, unsure: ok && unsure && typeof unsure.what === 'string' ? unsure : null };
  }

  // ------------------------------------------------------------------------------------------- transport

  /** The way requests to `base` travel: Tor for an onion on the iPhone, the server's own reach on StartOS. */
  private transport(base: string): (req: BsxHttpRequest) => Promise<BsxHttpResponse> {
    const tor = isOnionAddress(base) && !this.host.viaServer();
    return async (req) => {
      if (tor) {
        if (!this.host.torAvailable()) throw new Error('BasicSwap’s onion address needs Tor, which runs in the iPhone app only.');
        await this.host.ensureTor();
      }
      return this.host.http({ ...req, timeoutMs: req.timeoutMs + (tor ? TOR_SLACK_MS : 0) }, tor);
    };
  }

  /**
   * Whether this build can reach `base`. BasicSwap is reached at its onion, where Tor vouches for the far end: by
   * the iPhone's own Tor, or on StartOS by the Crossbill server's. A home address would need StartOS's root
   * certificate pinned first, and BasicSwap's gateway answers no address inside the Start9, so neither is taken yet.
   */
  private reachable(base: string): string | null {
    if (isOnionAddress(base)) return null;
    if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base) && !this.host.torAvailable() && !this.host.viaServer()) return null;
    return 'Use the Tor address StartOS shows for BasicSwap, the one ending in .onion. It works at home and away.';
  }

  /** The client for the paired node, with the password read from the Keychain the first time. */
  private async linked(): Promise<BsxClient> {
    const link = this.state.link;
    if (!link || this.host.inDecoy()) throw new Error('Crossbill isn’t paired with a BasicSwap.');
    if (this.client) return this.client;
    let password: string | null;
    try {
      password = await this.host.vaultGet(SWAP_PASSWORD_KEY);
    } catch {
      throw new Error('Crossbill couldn’t read its BasicSwap password just now. Try again in a moment.');
    }
    if (!password) throw new BsxError(401, 'This app’s BasicSwap password is missing. Pair it again.', { badPassword: true });
    this.client = new BsxClient(link.base, this.transport(link.base), password);
    return this.client;
  }

  // ------------------------------------------------------------------------------------------- pairing

  /** Reads an address as typed, scanned or pasted, or says what's wrong with it. */
  readAddress(text: string): string {
    const base = parseBsxAddress(text);
    if (!base) throw new Error('That isn’t a BasicSwap address. In StartOS, open BasicSwap, then Interfaces, and copy the Tor address.');
    const why = this.reachable(base);
    if (why) throw new Error(why);
    return base;
  }

  /**
   * Pairs with the BasicSwap at `addressText`. The password is tried by signing in before anything is kept, so a
   * wrong address or password leaves nothing behind.
   */
  async pair(addressText: string, password: string): Promise<void> {
    if (this.host.inDecoy()) throw new Error('Swap on DEX isn’t available right now.');
    const base = this.readAddress(addressText);
    if (!password) throw new Error('Enter BasicSwap’s website password. In StartOS, open BasicSwap, then Actions, Show website password.');
    const client = new BsxClient(base, this.transport(base), password);
    await client.signIn();
    const coins = xbtFirst(await client.coins());
    if (coins.length === 0) throw new Error('That address answered, but not as BasicSwap does. Check the address.');
    await this.host.vaultSet(SWAP_PASSWORD_KEY, password);
    const link: SwapLink = { base, pairedAt: this.host.now() };
    await this.host.writeJson(SWAP_FILE, link);
    this.client = client;
    this.drafts.clear();
    this.set({ ...emptyState(), link, coins });
    void this.refresh();
  }

  /** Forgets the BasicSwap here. The node keeps no record of this app, so there is nothing to tell it. */
  async unpair(): Promise<void> {
    await this.host.vaultDelete(SWAP_PASSWORD_KEY).catch(() => undefined);
    await this.host.removeJson(SWAP_FILE);
    await this.host.removeJson(SWAP_UNSURE_FILE).catch(() => undefined);
    this.client = null;
    this.drafts.clear();
    this.set(emptyState());
  }

  /**
   * The app locked: the session and the password leave memory, and so do the place the person was in and what
   * they had typed. The pairing itself stays.
   */
  forgetSession(): void {
    this.client?.signOut();
    this.client = null;
    this.drafts.clear();
    this.state = { ...this.state, places: [HOME], section: 'buy', leaving: null, planned: null, notice: null, activityShown: SWAP_ACTIVITY_PAGE };
  }

  // ------------------------------------------------------------------------------------------- reading

  /** Turns a failure into what the screens show. A lock is not a failure: it has its own flag. */
  private failed(e: unknown): void {
    if (e instanceof BsxError && e.locked) {
      this.set({ loading: false, walletsOpen: false, error: null });
      return;
    }
    const bad = e instanceof BsxError && e.badPassword;
    if (bad) this.client = null;
    this.set({ loading: false, error: swapError(e), needsPairing: bad ? swapError(e) : this.state.needsPairing });
  }

  /** Asks the StartOS server whether its Swap spending switch is on. Not knowing counts as on: the server decides. */
  private async readSpending(): Promise<void> {
    if (!this.host.spendingAllowed) return;
    let off = false;
    try {
      off = !(await this.host.spendingAllowed());
    } catch {
      return;
    }
    if (off !== this.state.spendingOff) this.set({ spendingOff: off });
  }

  /** Reads the balances, prices, bids and the order book for the pair. Calls that overlap share one reading. */
  refresh(): Promise<void> {
    if (!this.paired) return Promise.resolve();
    if (this.refreshing) return this.refreshing;
    void this.readSpending();
    this.refreshing = this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    this.set({ loading: true });
    try {
      const client = await this.linked();
      const coins = this.state.coins.length ? this.state.coins : xbtFirst(await client.coins());
      // Balances answer while the wallets are closed; the rest answer with the lock error
      // A second face of a coin already listed (Litecoin's MWEB balance) has no wallet of its own to show
      const balances = xbtFirst((await client.balances()).filter((b) => coins.some((c) => c.id === b.id)));
      this.set({ coins, balances });
      const open = await client.walletsOpen();
      if (!open) {
        this.set({ loading: false, walletsOpen: false, error: null, needsPairing: null, updatedAt: this.host.now() });
        return;
      }
      const { receive, pay } = this.state.pair;
      const asked = this.bidsWanted();
      const [bids, offers, prices] = await Promise.all([
        client.myBids({ limit: asked }),
        client.offers({ coinFrom: receive, coinTo: pay }),
        client.prices(coins.filter((c) => c.active).map((c) => c.ticker)).catch(() => this.state.prices),
      ]);
      // The pair may have changed while the book was being read: keep the book only if it is still the one asked for
      const same = this.state.pair.receive === receive && this.state.pair.pay === pay;
      this.bidsAsked = asked;
      this.set({ bids, prices, ...(same ? { offers } : {}), walletsOpen: true, loading: false, error: null, needsPairing: null, updatedAt: this.host.now() });
    } catch (e) {
      this.failed(e);
    }
  }

  /** One more than Activity shows, so it knows whether "Load more" has anything to load. */
  private bidsWanted(): number {
    return Math.max(BIDS_AT_LEAST, this.state.activityShown + SWAP_ACTIVITY_PAGE) + 1;
  }

  /** Whether there are swaps beyond the ones Activity shows. */
  get moreActivity(): boolean {
    return this.state.bids.length > this.state.activityShown;
  }

  /** "Load more": ten more swaps show, read from the node when the ones in hand run out. */
  async showMoreActivity(): Promise<void> {
    const shown = this.state.activityShown + SWAP_ACTIVITY_PAGE;
    this.set({ activityShown: shown });
    // The node sent everything it had last time, or enough is in hand to show these and tell what follows
    if (this.state.bids.length < this.bidsAsked || this.state.bids.length > shown) return;
    try {
      const asked = this.bidsWanted();
      const bids = await (await this.linked()).myBids({ limit: asked });
      this.bidsAsked = asked;
      this.set({ bids });
    } catch (e) {
      this.failed(e);
    }
  }

  /** The wallets with coins on their way in: seen by the node, not confirmed yet. */
  get incoming(): BsxBalance[] {
    return this.state.balances.filter((b) => bsxAmount(b.pending) != null);
  }

  /** Chooses the pair to trade and reads its order book. */
  async setPair(pair: SwapPair): Promise<void> {
    if (pair.receive === pair.pay) return;
    if (pair.receive === this.state.pair.receive && pair.pay === this.state.pair.pay) return;
    this.set({ pair, offers: [], planned: null });
    if (!this.paired || this.state.walletsOpen === false) return;
    try {
      const client = await this.linked();
      const offers = await client.offers({ coinFrom: pair.receive, coinTo: pair.pay });
      if (this.state.pair.receive === pair.receive && this.state.pair.pay === pair.pay) this.set({ offers, error: null });
    } catch (e) {
      this.failed(e);
    }
  }

  /** One offer, from the book already read or fresh from the node. Null when it is gone. */
  async offer(id: string): Promise<BsxOffer | null> {
    const have = this.state.offers.find((o) => o.id === id);
    if (have) return have;
    return (await this.linked()).offer(id);
  }

  async timeline(bidId: string): Promise<BsxTimelineEntry[]> {
    return (await this.linked()).timeline(bidId);
  }

  async wallet(ticker: string): Promise<BsxWallet> {
    return (await this.linked()).wallet(ticker);
  }

  /** A fresh deposit address for one of the node's wallets. It moves nothing, so it asks for no approval. */
  async newAddress(ticker: string): Promise<string> {
    return (await this.linked()).newDepositAddress(ticker);
  }

  coin(key: number | string): BsxCoin | null {
    return this.state.coins.find((c) => c.id === key || c.ticker === key || c.name === key) ?? null;
  }

  // ------------------------------------------------------------------------------------- the wallets' lock

  /**
   * Opens the node's wallets with the password the app already holds, the way the StartOS package's own sign-in
   * page does. Resolves true when they opened. False means this BasicSwap wants its wallet password instead.
   */
  async openWallets(): Promise<boolean> {
    const client = await this.linked();
    await client.openWalletsBySigningIn();
    const open = await client.walletsOpen();
    this.set({ walletsOpen: open });
    if (open) void this.refresh();
    return open;
  }

  /** Opens the node's wallets with their own password, for a BasicSwap that isn't the StartOS package. */
  async openWalletsWith(walletPassword: string): Promise<void> {
    const client = await this.linked();
    await client.openWallets(walletPassword);
    this.set({ walletsOpen: true });
    void this.refresh();
  }

  // ------------------------------------------------------------------------------------------ moving coins

  /**
   * The two-factor code when it's on, then Face ID (or the app PIN), as a send from the wallet asks. Nothing is
   * sent to the node until both pass.
   */
  private async approve(reason: string, code: string | undefined): Promise<void> {
    if (!this.paired) throw new Error('Crossbill isn’t paired with a BasicSwap.');
    await this.host.checkSecondFactor(code);
    await this.host.confirmPresence(reason);
  }

  /**
   * One thing that moves coins, from approval to answer. It is noted on disk before it is sent and cleared when
   * the node answers either way; if no answer comes, the note stays as `unsure` and nothing is sent again.
   */
  private async spend<T>(kind: SwapUnsure['kind'], what: string, reason: string, code: string | undefined, run: (client: BsxClient) => Promise<T>): Promise<SwapOutcome<T>> {
    if (this.sending) throw new Error('Something else is being sent to your BasicSwap. Wait for it to finish.');
    if (this.state.unsure) throw new Error('An earlier bid or withdrawal has no answer yet. Check on it first, then clear the note at the top of Swap on DEX.');
    this.sending = true;
    try {
      await this.approve(reason, code);
      const client = await this.linked();
      const unsure: SwapUnsure = { kind, what, at: this.host.now() };
      await this.host.writeJson(SWAP_UNSURE_FILE, unsure);
      try {
        const result = await run(client);
        await this.host.removeJson(SWAP_UNSURE_FILE);
        void this.refresh();
        return { kind: 'done', result };
      } catch (e) {
        if (bsxUncertain(e)) {
          this.set({ unsure });
          void this.refresh();
          return { kind: 'unsure', unsure };
        }
        // The node answered, in its own words: nothing more will come of this attempt
        await this.host.removeJson(SWAP_UNSURE_FILE);
        if (e instanceof BsxError && e.locked) this.set({ walletsOpen: false });
        throw e;
      }
    } finally {
      this.sending = false;
    }
  }

  /** The person has looked at Activity or the wallet and knows how the unanswered bid or withdrawal ended. */
  async clearUnsure(): Promise<void> {
    await this.host.removeJson(SWAP_UNSURE_FILE);
    this.set({ unsure: null });
  }

  /** Why `amount` can't be bid on `o`, or null when it can. */
  bidProblem(o: BsxOffer, amount: string): string | null {
    const a = bsxAmount(amount);
    if (!a) return 'Enter an amount.';
    if (bsxMoreThan(o.minBid, a)) return `The least this offer takes is ${o.minBid}.`;
    if (bsxMoreThan(a, o.amountFrom)) return `This offer has ${o.amountFrom} to sell.`;
    return null;
  }

  /** One bid on one offer. */
  async placeBid(p: { offerId: string; amount: string; code?: string }): Promise<SwapOutcome<string>> {
    const offer = await this.offer(p.offerId);
    if (!offer) throw new Error('That offer is gone. It was taken, withdrawn or ran out of time.');
    const problem = this.bidProblem(offer, p.amount);
    if (problem) throw new Error(problem);
    const amount = bsxAmount(p.amount)!;
    const get = this.coin(offer.coinFrom)?.shown ?? offer.coinFrom;
    return this.spend('bid', `a bid for ${amount} ${get}`, `Bid for ${amount} ${get}`, p.code, (c) => c.placeBid(p.offerId, amount));
  }

  /** Plans a Smart Buy for the current pair. It moves nothing. */
  async plan(receive: string): Promise<SwapPlanned> {
    const amount = bsxAmount(receive);
    if (!amount) throw new Error('Enter how much you want to buy.');
    const pair = this.state.pair;
    const client = await this.linked();
    const plan = await client.plan({ coinFrom: pair.receive, coinTo: pair.pay, receive: amount });
    if (plan.legs.length === 0) throw new Error('No offers can fill that right now. Try a smaller amount, or look at the offers one by one.');
    const planned: SwapPlanned = { pair, receive: amount, plan, at: this.host.now() };
    this.set({ planned });
    return planned;
  }

  /** Whether the plan on the table is recent enough to confirm as it stands. */
  planFresh(): boolean {
    const p = this.state.planned;
    return p != null && this.host.now() - p.at < SWAP_PLAN_FRESH_MS;
  }

  dropPlan(): void {
    if (this.state.planned) this.set({ planned: null });
  }

  /** Places the bids of the plan on the table. Some can fail while others are placed: the answer lists both. */
  async placePlan(code?: string): Promise<SwapOutcome<BsxPlaced>> {
    const p = this.state.planned;
    if (!p) throw new Error('There is no buy plan to confirm. Plan the buy again.');
    if (!this.planFresh()) throw new Error('This plan is more than a minute old, and offers come and go. Plan the buy again.');
    const get = this.coin(p.pair.receive)?.shown ?? '';
    const out = await this.spend('plan', `a buy of ${p.plan.totalReceive} ${get} across ${p.plan.legs.length} offers`, `Buy ${p.plan.totalReceive} ${get}`, code, (c) => c.placePlan(p.plan.legs));
    this.set({ planned: null });
    return out;
  }

  /** Why this withdrawal can't be sent as set up, or null when it can. */
  withdrawProblem(w: { ticker: string; address: string; amount: string; all: boolean }): string | null {
    if (!w.address.trim() || /\s/.test(w.address.trim())) return 'Enter the address to send to.';
    if (w.all) return null;
    const a = bsxAmount(w.amount);
    if (!a) return 'Enter an amount.';
    const held = this.state.balances.find((b) => b.ticker === w.ticker);
    if (held && bsxMoreThan(a, held.balance)) return `This wallet holds ${held.balance}.`;
    return null;
  }

  /** Sends coins out of one of BasicSwap's wallets. Answers with the transaction id. */
  async withdraw(w: { ticker: string; address: string; amount: string; feeFromAmount: boolean; all: boolean; code?: string }): Promise<SwapOutcome<string>> {
    const problem = this.withdrawProblem(w);
    if (problem) throw new Error(problem);
    const shown = this.coin(w.ticker)?.shown ?? w.ticker;
    const amount = w.all ? 'all' : bsxAmount(w.amount)!;
    const what = w.all ? `a withdrawal of all the ${shown}` : `a withdrawal of ${amount} ${shown}`;
    return this.spend('withdraw', what, w.all ? `Send all the ${shown}` : `Send ${amount} ${shown}`, w.code, (c) =>
      c.withdraw({ ticker: w.ticker, address: w.address.trim(), amount: w.all ? undefined : amount, feeFromAmount: w.feeFromAmount, all: w.all }),
    );
  }

  /** Gives up a bid or swap, after Face ID. The node refuses when that would lose coins already locked. */
  async abandon(bidId: string): Promise<void> {
    if (!this.paired) throw new Error('Crossbill isn’t paired with a BasicSwap.');
    await this.host.confirmPresence('Abandon this swap');
    await (await this.linked()).abandonBid(bidId);
    void this.refresh();
  }

  /** After something was sent: back to the first screen, on the section that shows it, with a line saying so. */
  finish(section: SwapSection, notice: string): void {
    this.set({ places: [HOME], section, notice: notice || null });
  }

  clearNotice(): void {
    if (this.state.notice != null) this.set({ notice: null });
  }

  // --------------------------------------------------------------------------- where the person is, and typed

  get place(): SwapPlace {
    return this.state.places[this.state.places.length - 1];
  }

  setSection(section: SwapSection): void {
    if (section !== this.state.section) this.set({ section });
  }

  open(place: SwapPlace): void {
    if (place.screen === 'home') return;
    this.set({ places: [...this.state.places, place] });
  }

  /** Closes the top screen. False when home is on top: going back from there leaves Swap on DEX. */
  back(): boolean {
    if (this.state.places.length <= 1) return false;
    this.set({ places: this.state.places.slice(0, -1) });
    return true;
  }

  draft(field: string): string {
    return this.drafts.get(field) ?? '';
  }

  setDraft(field: string, value: string): void {
    if (value) this.drafts.set(field, value);
    else this.drafts.delete(field);
    this.host.changed();
  }

  /**
   * Every way out of Swap on DEX comes through here first: a tab, the back link, a swipe back from home. The box
   * goes up, and nothing else happens until the person answers it.
   */
  askToLeave(to: string): void {
    this.set({ leaving: to });
  }

  /** "Stay": the box goes down and the person is where they were. */
  stay(): void {
    if (this.state.leaving != null) this.set({ leaving: null });
  }

  /** "Leave": answers where the person was heading. Their place and what they typed stay for when they return. */
  leave(): string | null {
    const to = this.state.leaving;
    if (to != null) this.set({ leaving: null });
    return to;
  }
}
