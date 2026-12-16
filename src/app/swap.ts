// Swap on DEX: the person's own BasicSwap (src/core/basicswap.ts), opened from the Market tab. Crossbill pairs
// with it by its address and website password, keeps the password in the Keychain (the server's vault on StartOS),
// and from then on asks the node for its order book, its bids and its wallets, and for the offers it has put on
// the book itself with the bids other people placed on them. The node holds the keys and runs the swaps; nothing
// here does.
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
  bsxAcceptAll,
  bsxAmount,
  bsxBidWaits,
  bsxMoreThan,
  bsxOfferStatus,
  bsxTimes,
  bsxTrim,
  bsxUncertain,
  isOnionAddress,
  parseBsxAddress,
  type BsxBalance,
  type BsxBid,
  type BsxCoin,
  type BsxHttpRequest,
  type BsxHttpResponse,
  type BsxOffer,
  type BsxOfferMode,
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
/** How many of the node's own offers are read: the newest, whether they are up or over. */
const OFFERS_AT_MOST = 50;

/** How long a new offer can stay on the order book, in hours. The first is what BasicSwap's own page starts on. */
export const SWAP_OFFER_HOURS: readonly number[] = [1, 6, 12, 24, 48];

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

export type SwapSection = 'buy' | 'offer' | 'activity' | 'wallets';

/** A screen of Swap on DEX. The first is always home; the rest are opened from it and closed back to it. */
export type SwapPlace =
  | { screen: 'home' }
  | { screen: 'offers' }
  | { screen: 'offer'; id: string }
  | { screen: 'bid'; id: string }
  | { screen: 'wallet'; ticker: string }
  | { screen: 'plan' }
  | { screen: 'withdraw'; ticker: string }
  | { screen: 'terms' }
  | { screen: 'myoffers' }
  | { screen: 'myoffer'; id: string }
  | { screen: 'confirm'; what: SwapSpend };

/** Something that moves coins, as the person set it up and is about to confirm. */
export type SwapSpend =
  | { kind: 'bid'; offerId: string; amount: string }
  | { kind: 'plan' }
  | { kind: 'withdraw'; ticker: string; address: string; amount: string; feeFromAmount: boolean; all: boolean }
  | { kind: 'offer'; terms: SwapOfferTerms };

/** The two coins of an offer: what BasicSwap's wallet sends, and what it gets. By the node's numbers for them. */
export interface SwapOfferPair {
  send: number;
  get: number;
}

/** An offer as the person set it up, before it is posted. Amounts are as typed. */
export interface SwapOfferTerms extends SwapOfferPair {
  /** How much one swap sends */
  amount: string;
  /** The coin to get, for one of the coin to send */
  rate: string;
  /** The least a bid can ask for. Empty leaves it to BasicSwap. */
  minBid: string;
  mode: BsxOfferMode;
  /** Fixed total: all that may be sold across its swaps */
  total: string;
  /** Standing: what the wallet keeps whatever is bid. Empty for nothing. */
  reserve: string;
  /** How long it stays up: one of SWAP_OFFER_HOURS */
  hours: number;
  /** BasicSwap accepts matching bids by itself. Otherwise each one waits for the person. */
  auto: boolean;
}

/** A swap in Activity: a bid of this node's own, or one someone else placed on one of its offers. */
export interface SwapBid extends BsxBid {
  received: boolean;
}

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
 * Something sent whose answer never came: a bid, a withdrawal, an offer, the acceptance of a bid. BasicSwap takes
 * no request id, so it can't be asked about or sent again safely by the app: the person looks, and decides.
 */
export interface SwapUnsure {
  kind: 'bid' | 'plan' | 'withdraw' | 'offer' | 'accept';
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
  /** The node's swaps, newest first: its own bids, and the bids other people placed on its offers */
  bids: SwapBid[];
  /** The node's own offers, newest first, whether they are up or over */
  myOffers: BsxOffer[];
  /** The two coins of the offer being set up */
  offerPair: SwapOfferPair;
  /** Other people's offers for those two coins, cheapest first, when they aren't the pair Buy is on */
  offerBook: BsxOffer[];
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
  /** Something sent that has no answer yet, to be checked by eye */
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

/** How many digits an amount has after its point. */
function places(amount: string): number {
  return amount.includes('.') ? amount.length - amount.indexOf('.') - 1 : 0;
}

function emptyState(): SwapState {
  return {
    link: null,
    coins: [],
    balances: [],
    prices: {},
    pair: { receive: SWAP_XBT, pay: SWAP_BTC },
    offers: [],
    bids: [],
    myOffers: [],
    offerPair: { send: SWAP_XBT, get: SWAP_BTC },
    offerBook: [],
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
  /** Something that moves coins is being approved or sent: no second one starts meanwhile */
  private sending = false;
  /** The node may hold swaps older than the ones in hand: the last reading came back as long as it was asked for */
  private bidsMore = false;
  /** The last reading holds every bid placed on this node's offers, so an offer with none in hand has none */
  private receivedAll = false;
  /** Bids read for one offer's own screen, by id, for the ones too old to be among the swaps in hand */
  private seenBids = new Map<string, SwapBid>();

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
    this.seenBids.clear();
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
    this.seenBids.clear();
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

  /**
   * Reads the balances, prices, swaps, the node's own offers and the order book for the pair. Calls that overlap
   * share one reading.
   */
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
      const { send, get } = this.state.offerPair;
      // The book a new offer competes with is read only while the person is setting one up, and only when it
      // isn't the book Buy reads anyway
      const other = this.state.section === 'offer' && !(send === receive && get === pay);
      const [bids, myOffers, offers, offerBook, prices] = await Promise.all([
        this.readBids(client),
        client.myOffers({ limit: OFFERS_AT_MOST }),
        client.offers({ coinFrom: receive, coinTo: pay }),
        other ? client.offers({ coinFrom: send, coinTo: get }) : null,
        client.prices(coins.filter((c) => c.active).map((c) => c.ticker)).catch(() => this.state.prices),
      ]);
      // A pair may have changed while its book was being read: keep a book only if it is still the one asked for
      const same = this.state.pair.receive === receive && this.state.pair.pay === pay;
      const sameOffer = this.state.offerPair.send === send && this.state.offerPair.get === get;
      this.set({
        bids,
        myOffers,
        prices,
        ...(same ? { offers } : {}),
        ...(offerBook && sameOffer ? { offerBook } : {}),
        walletsOpen: true,
        loading: false,
        error: null,
        needsPairing: null,
        updatedAt: this.host.now(),
      });
    } catch (e) {
      this.failed(e);
    }
  }

  /**
   * The node's swaps, newest first: its own bids and the bids on its offers, which it lists apart. The newest N
   * of each, put together and cut to N, are the newest N of both.
   */
  private async readBids(client: BsxClient): Promise<SwapBid[]> {
    const asked = this.bidsWanted();
    const [sent, received] = await Promise.all([client.myBids({ limit: asked }), client.receivedBids({ limit: asked })]);
    const seen = new Set<string>();
    const all: SwapBid[] = [];
    for (const [list, theirs] of [
      [sent, false],
      [received, true],
    ] as const) {
      for (const b of list) {
        if (seen.has(b.id)) continue;
        seen.add(b.id);
        all.push({ ...b, received: theirs });
      }
    }
    all.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    this.bidsMore = sent.length >= asked || received.length >= asked;
    this.receivedAll = received.length < asked;
    // Past the newest N, a list that was cut short would leave gaps among the other's older swaps
    return this.bidsMore ? all.slice(0, asked) : all;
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
    if (!this.bidsMore || this.state.bids.length > shown) return;
    try {
      this.set({ bids: await this.readBids(await this.linked()) });
    } catch (e) {
      this.failed(e);
    }
  }

  /** One swap: from the ones in hand, or one read earlier for its offer's own screen. */
  bid(id: string): SwapBid | null {
    return this.state.bids.find((b) => b.id === id) ?? this.seenBids.get(id) ?? null;
  }

  /** The bids on this node's offers that nobody has accepted yet and that still have time: they wait for the person. */
  get waiting(): SwapBid[] {
    const now = this.host.now() / 1000;
    return this.state.bids.filter((b) => b.received && bsxBidWaits(b, now));
  }

  /** Whether one bid waits for the person. */
  waits(b: SwapBid): boolean {
    return b.received && bsxBidWaits(b, this.host.now() / 1000);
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

  // ------------------------------------------------------------------------------- the node's own offers

  /** Chooses the two coins of the offer being set up, and reads what it would compete with. */
  async setOfferPair(pair: SwapOfferPair): Promise<void> {
    if (pair.send === pair.get) return;
    if (pair.send === this.state.offerPair.send && pair.get === this.state.offerPair.get) return;
    this.set({ offerPair: pair, offerBook: [] });
    await this.readOfferBook();
  }

  /** Reads other people's offers for the offer's two coins, unless Buy's own book is that already. */
  private async readOfferBook(): Promise<void> {
    const { send, get } = this.state.offerPair;
    if (send === this.state.pair.receive && get === this.state.pair.pay) return;
    if (!this.paired || this.state.walletsOpen === false) return;
    try {
      const offerBook = await (await this.linked()).offers({ coinFrom: send, coinTo: get });
      if (this.state.offerPair.send === send && this.state.offerPair.get === get) this.set({ offerBook, error: null });
    } catch (e) {
      this.failed(e);
    }
  }

  /** How many of this node's offers are on the order book now. */
  get offersUp(): number {
    return this.state.myOffers.filter((o) => bsxOfferStatus(o) === 'up').length;
  }

  /** What a new offer competes with: other people's offers of the same coin for the same coin, cheapest first. */
  get competing(): BsxOffer[] {
    const { send, get } = this.state.offerPair;
    return send === this.state.pair.receive && get === this.state.pair.pay ? this.state.offers : this.state.offerBook;
  }

  /**
   * A rate to start from: what the node's own price sources make one coin to send worth in the coin to get. A
   * suggestion to look at and change, so it is worked out to six figures and no finer. Null without both prices.
   */
  marketRate(): string | null {
    const send = this.coin(this.state.offerPair.send);
    const get = this.coin(this.state.offerPair.get);
    if (!send || !get) return null;
    const a = Number(this.state.prices[send.ticker]);
    const b = Number(this.state.prices[get.ticker]);
    if (!(a > 0) || !(b > 0)) return null;
    const rate = Number((a / b).toPrecision(6)).toFixed(Math.min(get.decimals, 8));
    return bsxAmount(rate) ? bsxTrim(rate) : null;
  }

  /** The offer being set up, from what the person has typed and chosen so far. Unset choices are BasicSwap's own. */
  get offerDraft(): SwapOfferTerms {
    const mode = this.draft('offer.mode');
    const hours = Number(this.draft('offer.hours'));
    return {
      ...this.state.offerPair,
      amount: this.draft('offer.amount'),
      rate: this.draft('offer.rate'),
      minBid: this.draft('offer.min'),
      mode: mode === 'fixed_total' || mode === 'standing' ? mode : 'one_time',
      total: this.draft('offer.total'),
      reserve: this.draft('offer.reserve'),
      hours: SWAP_OFFER_HOURS.includes(hours) ? hours : SWAP_OFFER_HOURS[0],
      auto: this.draft('offer.bids') !== 'each',
    };
  }

  /** What an offer brings in when all of one swap's amount is taken: amount times rate, as the node works it out. */
  offerGets(t: Pick<SwapOfferTerms, 'get' | 'amount' | 'rate'>): string | null {
    const get = this.coin(t.get);
    return get ? bsxTimes(t.amount, t.rate, get.decimals) : null;
  }

  /**
   * Why the first step of an offer can't go on: its two coins, how much, and the rate. Null when it can. Nothing
   * is asked of the person or the node to tell.
   */
  offerTradeProblem(t: Pick<SwapOfferTerms, 'send' | 'get' | 'amount' | 'rate'>): string | null {
    const send = this.coin(t.send);
    const get = this.coin(t.get);
    if (!send || !get || t.send === t.get) return 'Choose two different coins.';
    const amount = bsxAmount(t.amount);
    if (!amount) return 'Enter how much to send.';
    if (places(amount) > send.decimals) return `${send.shown} has ${send.decimals} decimal places at most.`;
    const held = this.state.balances.find((b) => b.id === t.send);
    if (held && held.haveData && bsxMoreThan(amount, held.balance)) return `This wallet holds ${bsxTrim(held.balance)}.`;
    const rate = bsxAmount(t.rate);
    if (!rate) return 'Enter a rate.';
    if (places(rate) > get.decimals) return `${get.shown} has ${get.decimals} decimal places at most.`;
    if (!bsxAmount(this.offerGets(t) ?? '')) return 'At that rate the offer brings in nothing.';
    return null;
  }

  /** Why these terms can't be posted, or null when they can: the first step's reasons, then the second's. */
  offerProblem(t: SwapOfferTerms): string | null {
    const trade = this.offerTradeProblem(t);
    if (trade) return trade;
    const amount = bsxAmount(t.amount)!;
    if (t.minBid.trim()) {
      const least = bsxAmount(t.minBid);
      if (!least) return 'The smallest bid isn’t an amount.';
      if (bsxMoreThan(least, amount)) return 'The smallest bid can’t be more than the offer sends.';
    }
    if (t.mode === 'fixed_total') {
      const total = bsxAmount(t.total);
      if (!total) return 'Enter the total to sell.';
      if (bsxMoreThan(amount, total)) return 'The total to sell can’t be less than one swap sends.';
    }
    if (t.mode === 'standing' && t.reserve.trim() && !bsxAmount(t.reserve)) return 'The wallet reserve isn’t an amount.';
    if (!SWAP_OFFER_HOURS.includes(t.hours)) return 'Choose how long the offer stays up.';
    return null;
  }

  /**
   * Puts an offer on the order book. Nothing moves until a bid on it is accepted, but with bids accepted by the
   * node itself that can be at once, so it asks for the same approval as a bid, and is sent once like one.
   */
  async postOffer(t: SwapOfferTerms & { code?: string }): Promise<SwapOutcome<string>> {
    const problem = this.offerProblem(t);
    if (problem) throw new Error(problem);
    const send = this.coin(t.send)!;
    const get = this.coin(t.get)!;
    const amount = bsxAmount(t.amount)!;
    // The rule is looked up before anything is approved, so a node without it says so first
    let strategyId: number | null = null;
    if (t.auto) {
      const rule = bsxAcceptAll(await (await this.linked()).strategies());
      if (!rule) throw new Error('Your BasicSwap has no “Accept All” rule to accept bids with. Choose “I accept each one” instead.');
      strategyId = rule.id;
    }
    const out = await this.spend('offer', `an offer of ${amount} ${send.shown} for ${get.shown}`, `Offer ${amount} ${send.shown} for ${get.shown}`, t.code, (c) =>
      c.postOffer({
        coinFrom: t.send,
        coinTo: t.get,
        amount,
        rate: bsxAmount(t.rate)!,
        minBid: bsxAmount(t.minBid) ?? undefined,
        mode: t.mode,
        total: t.mode === 'fixed_total' ? bsxAmount(t.total)! : undefined,
        reserve: t.mode === 'standing' ? (bsxAmount(t.reserve) ?? undefined) : undefined,
        validHours: t.hours,
        strategyId,
      }),
    );
    for (const f of ['amount', 'rate', 'min', 'mode', 'total', 'reserve', 'hours', 'bids']) this.drafts.delete(`offer.${f}`);
    return out;
  }

  /** One of this node's own offers: from the ones in hand, or fresh from the node. Null when the node has none such. */
  async myOffer(id: string): Promise<BsxOffer | null> {
    return this.state.myOffers.find((o) => o.id === id) ?? (await this.linked()).offer(id);
  }

  /** Every bid placed on one of this node's offers, newest first. */
  async offerBids(offerId: string): Promise<SwapBid[]> {
    const bids = (await (await this.linked()).receivedBids({ offerId })).map((b) => ({ ...b, received: true }));
    for (const b of bids) this.seenBids.set(b.id, b);
    return bids;
  }

  /**
   * How many bids one of this node's offers has among the swaps in hand, and how many of them wait. `all` says
   * the count is every bid there is, so "no bids" can be said of an offer with none.
   */
  bidsOn(offerId: string): { count: number; waiting: number; all: boolean } {
    const on = this.state.bids.filter((b) => b.received && b.offerId === offerId);
    return { count: on.length, waiting: on.filter((b) => this.waits(b)).length, all: this.receivedAll };
  }

  /**
   * Takes one of this node's offers off the order book. It moves no coins and only narrows what can happen, so it
   * asks for no approval. Swaps the offer already started carry on.
   */
  async revokeOffer(offerId: string): Promise<void> {
    if (!this.paired) throw new Error('Crossbill isn’t paired with a BasicSwap.');
    await (await this.linked()).revokeOffer(offerId);
    this.set({ myOffers: this.state.myOffers.map((o) => (o.id === offerId ? { ...o, revoked: true } : o)) });
    void this.refresh();
  }

  /**
   * Says yes to a bid someone placed on one of this node's offers. The swap starts and the coins it sends are
   * committed to it, so this is approved and sent once, like a bid of the node's own.
   */
  async acceptBid(p: { bidId: string; code?: string }): Promise<SwapOutcome<void>> {
    const bid = this.bid(p.bidId);
    if (!bid || !bid.received) throw new Error('That isn’t a bid on one of your offers. Look in Activity.');
    if (!this.waits(bid)) throw new Error('That bid is no longer waiting. It was accepted already, or it ran out of time.');
    const send = this.coin(bid.coinFrom)?.shown ?? bid.coinFrom;
    const amount = bsxTrim(bid.amountFrom);
    return this.spend('accept', `accepting a bid for ${amount} ${send}`, `Accept a bid for ${amount} ${send}`, p.code, (c) => c.acceptBid(p.bidId));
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
    if (this.state.unsure) throw new Error('Something sent earlier has no answer yet. Check on it first, then clear the note at the top of Swap on DEX.');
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

  /** The person has looked at Activity, the wallet or their offers and knows how what had no answer ended. */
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
    if (section === this.state.section) return;
    this.set({ section });
    if (section === 'offer') void this.readOfferBook();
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
