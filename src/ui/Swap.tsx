// Swap on DEX: the person's own BasicSwap, opened from the Market tab's button. These screens read the node
// (src/app/swap.ts): the order book, the node's own bids and their timelines, and its wallets. Bidding, Smart Buy
// and withdrawals come in the next step and are not here yet.
//
// The area sits one level down from the tabs, so it has rules of its own: the tab bar stays up on its first screen,
// every way out asks "Leave Swap on DEX?" first, a swipe from the left edge goes back one screen, and the screen
// the person was on is kept for when they return (the controller keeps it; these screens only show it).
//
// Targets are larger here than elsewhere in the app: rows are 72 points and buttons 56, with room between them.

import { useEffect, useState, type ReactNode } from 'react';
import { bsxBidCompleted, bsxBidSettled, bsxShownTicker, bsxTrim, type BsxBalance, type BsxBid, type BsxOffer, type BsxTimelineEntry, type BsxWallet } from '../core/basicswap';
import { swapError, type SwapSection } from '../app/swap';
import { ShrikeNative } from '../app/native';
import { isServer } from '../app/target';
import { Chevron, Field, Qr, Screen, copyText, timeAgo, useApp, useNav, type TabName } from './kit';

/** Where the leave box sends the person when they came by the back link or a swipe, not a tab. */
const BACK = 'back';

const SECTIONS: { id: SwapSection; label: string }[] = [
  { id: 'buy', label: 'Buy' },
  { id: 'activity', label: 'Activity' },
  { id: 'wallets', label: 'Wallets' },
];

/** The coins whose icons ship with the app (public/coins, from BasicSwap), by the node's ticker. */
const ICONS: ReadonlySet<string> = new Set(['BTC', 'BTCB2', 'XMR', 'LTC', 'ETH', 'USDC_ARC']);

function CoinIcon({ ticker }: { ticker: string }) {
  if (ICONS.has(ticker)) return <img className="swap-coin" src={`./coins/${ticker}.png`} alt="" />;
  return (
    <span className="swap-coin letters" aria-hidden>
      {bsxShownTicker(ticker).slice(0, 4)}
    </span>
  );
}

function usd(amount: string, price: string | undefined): string | null {
  if (!price) return null;
  const v = Number(amount) * Number(price);
  if (!Number.isFinite(v)) return null;
  return v.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

/** Seconds from now as "2 h 10 min", "45 min" or "under a minute". */
function timeLeft(unix: number | null): string {
  if (unix == null) return 'Not given';
  const s = unix - Math.floor(Date.now() / 1000);
  if (s <= 0) return 'Expired';
  if (s < 60) return 'Under a minute';
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  return h ? `${h} h ${m % 60} min` : `${m} min`;
}

function clock(unix: number): string {
  return new Date(unix * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** The "Swap on DEX" button under the Market tab's chart. */
export function SwapButton() {
  const nav = useNav();
  // The StartOS build gets Swap on DEX once its server can carry the requests
  if (isServer) return null;
  return (
    <button className="btn primary swap-open" onClick={() => nav.push({ name: 'swap' })}>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M4 8h13l-3-3M20 16H7l3 3" />
      </svg>
      Swap on DEX
    </button>
  );
}

/**
 * A swipe from the screen's left edge to the right goes back, as the back link does. It starts at the edge so it
 * never competes with a sideways drag inside a screen, and it stands down while a box is up.
 */
function useSwipeBack(onBack: () => void, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let start: { x: number; y: number; at: number } | null = null;
    const down = (e: TouchEvent) => {
      const t = e.touches[0];
      start = e.touches.length === 1 && t && t.clientX <= 28 ? { x: t.clientX, y: t.clientY, at: Date.now() } : null;
    };
    const up = (e: TouchEvent) => {
      const t = e.changedTouches[0];
      const s = start;
      start = null;
      if (!s || !t) return;
      const dx = t.clientX - s.x;
      const dy = t.clientY - s.y;
      if (dx < 70 || dx < Math.abs(dy) * 2 || Date.now() - s.at > 700) return;
      onBack();
    };
    const cancel = () => {
      start = null;
    };
    document.addEventListener('touchstart', down, { passive: true });
    document.addEventListener('touchend', up, { passive: true });
    document.addEventListener('touchcancel', cancel, { passive: true });
    return () => {
      document.removeEventListener('touchstart', down);
      document.removeEventListener('touchend', up);
      document.removeEventListener('touchcancel', cancel);
    };
  }, [onBack, enabled]);
}

/** The band at the top of every Swap on DEX screen: the way back, the title and one line under it. */
function SwapBand({ back, onBack, title, sub, children }: { back: string; onBack: () => void; title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <section className="band swap-band">
      <button className="swap-back" onClick={onBack}>
        <Chevron /> {back}
      </button>
      <h1>{title}</h1>
      {sub != null && <div className="sub">{sub}</div>}
      {children}
    </section>
  );
}

/** "Leave Swap on DEX?", for every way out. Stay is the larger, first answer. */
function LeaveBox({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onStay();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onStay]);
  return (
    <div className="scrim swap-leave-scrim">
      <div className="swap-leave" role="dialog" aria-modal="true" aria-labelledby="swap-leave-title">
        <h2 id="swap-leave-title">Leave Swap on DEX?</h2>
        <p>Your place is kept for when you come back. Swaps already placed keep running on your server.</p>
        <button className="btn primary" onClick={onStay} autoFocus>
          Stay
        </button>
        <button className="btn secondary" onClick={onLeave}>
          Leave
        </button>
      </div>
    </div>
  );
}

/** Swap on DEX, whichever of its screens the person is on. */
export function SwapArea() {
  const app = useApp();
  const nav = useNav();
  const swap = app.swap;
  const s = swap.state;
  const place = swap.place;
  const paired = swap.paired;

  useEffect(() => {
    if (!paired) return;
    void swap.refresh();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void swap.refresh();
    }, 30_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void swap.refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [swap, paired]);

  // Back closes one screen; from the first screen it is a way out, so it asks
  const goBack = () => {
    if (!swap.back()) swap.askToLeave(BACK);
  };
  useSwipeBack(goBack, paired && s.leaving == null);

  if (!paired) {
    return (
      <Screen title="Swap on DEX">
        <p style={{ marginTop: 0 }}>
          Trade XBT with other people from inside Crossbill, through your own BasicSwap on your Start9. BasicSwap holds the coins and runs each swap; Crossbill shows its order book, your swaps and its wallets, through Tor,
          from anywhere.
        </p>
        <button className="btn primary" onClick={() => nav.push({ name: 'swap-pair' })}>
          Pair BasicSwap
        </button>
        <p className="note" style={{ marginTop: 18 }}>
          No BasicSwap yet? Install it on your Start9 first, start it, and let its wallets finish connecting.
        </p>
      </Screen>
    );
  }

  let screen: ReactNode;
  if (place.screen === 'offers') screen = <OffersScreen onBack={goBack} />;
  else if (place.screen === 'offer') screen = <OfferScreen id={place.id} onBack={goBack} />;
  else if (place.screen === 'bid') screen = <BidScreen id={place.id} onBack={goBack} />;
  else if (place.screen === 'wallet') screen = <WalletScreen ticker={place.ticker} onBack={goBack} />;
  else screen = <HomeScreen onBack={goBack} />;

  return (
    <>
      {screen}
      {s.leaving != null && (
        <LeaveBox
          onStay={() => swap.stay()}
          onLeave={() => {
            const to = swap.leave();
            if (to == null) return;
            if (to === BACK) nav.pop();
            else nav.reset({ name: to as TabName });
          }}
        />
      )}
    </>
  );
}

/** What stands between the person and the node right now, if anything: a changed password, a failure, closed wallets. */
function Notices() {
  const app = useApp();
  const nav = useNav();
  const swap = app.swap;
  const s = swap.state;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [askWallet, setAskWallet] = useState(false);
  const [walletPassword, setWalletPassword] = useState('');

  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      if (askWallet) await swap.openWalletsWith(walletPassword);
      else if (!(await swap.openWallets())) setAskWallet(true);
      setWalletPassword('');
    } catch (e) {
      setError(swapError(e));
    } finally {
      setBusy(false);
    }
  };

  if (s.needsPairing) {
    return (
      <div className="banner error">
        {s.needsPairing}
        <button className="btn secondary swap-gap" onClick={() => nav.push({ name: 'swap-pair' })}>
          Pair again
        </button>
      </div>
    );
  }
  return (
    <>
      {s.error && <div className="banner error">{s.updatedAt ? `Showing the last reading. ${s.error}` : s.error}</div>}
      {s.walletsOpen === false && (
        <div className="banner">
          <strong>BasicSwap’s wallets are closed.</strong> That happens after it restarts. Offers and swaps show once they are open.
          {askWallet && (
            <Field label="Wallet password" htmlFor="swap-wallet-pw" hint="This BasicSwap asks for its wallet password, not the website one. Crossbill uses it once and doesn’t keep it.">
              <input id="swap-wallet-pw" className="input" type="password" autoComplete="off" value={walletPassword} onChange={(e) => setWalletPassword(e.target.value)} />
            </Field>
          )}
          <button className="btn primary swap-gap" disabled={busy || (askWallet && !walletPassword)} onClick={() => void open()}>
            {busy ? 'Opening the wallets' : 'Open the wallets'}
          </button>
          {error && <div className="error swap-gap">{error}</div>}
        </div>
      )}
    </>
  );
}

function HomeScreen({ onBack }: { onBack: () => void }) {
  const app = useApp();
  const swap = app.swap;
  const s = swap.state;
  const status = s.loading && !s.updatedAt ? 'Reaching your BasicSwap through Tor' : s.error ? 'Not reached just now' : s.walletsOpen === false ? 'Connected, wallets closed' : s.updatedAt ? 'Connected through Tor' : ' ';
  return (
    <div className="screen">
      <SwapBand back="Market" onBack={onBack} title="Swap on DEX">
        <div className="status-slot" role="status" aria-live="polite">
          <div className={`status on${s.loading && !s.updatedAt ? ' busy' : ''}`}>
            {s.loading && !s.updatedAt ? <span className="spinner" /> : <span className={`glint ${s.error || s.walletsOpen === false ? 'warn' : s.updatedAt ? 'on' : ''}`} />}
            <span className="msg">{status}</span>
          </div>
        </div>
      </SwapBand>
      <main className="body">
        <Notices />
        <div className="segmented swap-seg" role="group" aria-label="Swap on DEX sections">
          {SECTIONS.map((x) => (
            <button key={x.id} aria-pressed={s.section === x.id} onClick={() => swap.setSection(x.id)}>
              {x.label}
            </button>
          ))}
        </div>
        {s.section === 'buy' && <BuySection />}
        {s.section === 'activity' && <ActivitySection />}
        {s.section === 'wallets' && <WalletsSection />}
      </main>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------- Buy

function BuySection() {
  const app = useApp();
  const swap = app.swap;
  const s = swap.state;
  const coins = s.coins.filter((c) => c.active);
  const receive = swap.coin(s.pair.receive);
  const pay = swap.coin(s.pair.pay);
  const best = s.offers[0];
  return (
    <>
      <Field label="I want to buy" htmlFor="swap-receive">
        <select id="swap-receive" className="input swap-pick" value={s.pair.receive} onChange={(e) => void swap.setPair({ receive: Number(e.target.value), pay: s.pair.pay })}>
          {coins
            .filter((c) => c.id !== s.pair.pay)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.shown})
              </option>
            ))}
        </select>
      </Field>
      <Field label="Pay with" htmlFor="swap-pay">
        <select id="swap-pay" className="input swap-pick" value={s.pair.pay} onChange={(e) => void swap.setPair({ receive: s.pair.receive, pay: Number(e.target.value) })}>
          {coins
            .filter((c) => c.id !== s.pair.receive)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.shown})
              </option>
            ))}
        </select>
      </Field>
      {s.walletsOpen !== false && (
        <>
          <p className="note swap-summary">
            {s.offers.length === 0
              ? s.loading
                ? 'Reading the order book'
                : `No one is offering ${receive?.shown ?? 'that'} for ${pay?.shown ?? 'that'} right now.`
              : `${s.offers.length} ${s.offers.length === 1 ? 'offer' : 'offers'}, from ${best.rate} ${pay?.shown ?? ''} for one ${receive?.shown ?? ''}.`}
          </p>
          <button className="btn secondary swap-wide" disabled={s.offers.length === 0} onClick={() => swap.open({ screen: 'offers' })}>
            Browse offers
          </button>
        </>
      )}
    </>
  );
}

function OfferCard({ o, onOpen }: { o: BsxOffer; onOpen: () => void }) {
  const swap = useApp().swap;
  const get = swap.coin(o.coinFrom)?.shown ?? o.coinFrom;
  const pay = swap.coin(o.coinTo)?.shown ?? o.coinTo;
  return (
    <button className="swap-card" onClick={onOpen}>
      <span className="line">
        <span className="title mono">
          {bsxTrim(o.amountFrom)} {get}
        </span>
        <span className="go" aria-hidden>
          <Chevron dir="right" />
        </span>
      </span>
      <span className="meta">
        <span className="mono">{o.rate}</span> {pay} for one {get}
      </span>
      <span className="meta">
        Up to <span className="mono">{bsxTrim(o.amountTo)}</span> {pay} in all
      </span>
    </button>
  );
}

function OffersScreen({ onBack }: { onBack: () => void }) {
  const swap = useApp().swap;
  const s = swap.state;
  const receive = swap.coin(s.pair.receive);
  const pay = swap.coin(s.pair.pay);
  return (
    <div className="screen">
      <SwapBand back="Buy" onBack={onBack} title="Offers" sub={`${receive?.shown ?? ''} paid with ${pay?.shown ?? ''}, cheapest first`} />
      <main className="body">
        {s.offers.length === 0 ? (
          <div className="empty">
            <strong>No offers right now</strong>
            The order book changes as people post and take offers. Check again in a while.
          </div>
        ) : (
          s.offers.map((o) => <OfferCard key={o.id} o={o} onOpen={() => swap.open({ screen: 'offer', id: o.id })} />)
        )}
      </main>
    </div>
  );
}

function OfferScreen({ id, onBack }: { id: string; onBack: () => void }) {
  const swap = useApp().swap;
  const [offer, setOffer] = useState<BsxOffer | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    swap.offer(id).then(
      (o) => alive && setOffer(o),
      (e) => alive && setError(swapError(e)),
    );
    return () => {
      alive = false;
    };
  }, [swap, id]);
  const get = offer ? (swap.coin(offer.coinFrom)?.shown ?? offer.coinFrom) : '';
  const pay = offer ? (swap.coin(offer.coinTo)?.shown ?? offer.coinTo) : '';
  return (
    <div className="screen">
      <SwapBand back="Offers" onBack={onBack} title={offer ? `Offer for ${get}` : 'Offer'} sub={offer ? `Pay with ${pay}` : ' '} />
      <main className="body">
        {error && <div className="banner error">{error}</div>}
        {offer === null && (
          <div className="empty">
            <strong>This offer is gone</strong>
            It was taken, withdrawn or ran out of time.
          </div>
        )}
        {offer && (
          <dl className="facts swap-facts">
            <div>
              <dt>Rate</dt>
              <dd className="mono">
                {offer.rate} {pay}
              </dd>
            </div>
            <div>
              <dt>Available</dt>
              <dd className="mono">
                {bsxTrim(offer.minBid)} to {bsxTrim(offer.amountFrom)} {get}
              </dd>
            </div>
            <div>
              <dt>All of it costs</dt>
              <dd className="mono">
                {bsxTrim(offer.amountTo)} {pay}
              </dd>
            </div>
            <div>
              <dt>Runs out in</dt>
              <dd>{timeLeft(offer.expireAt)}</dd>
            </div>
            <div>
              <dt>Accepts bids</dt>
              <dd>{offer.autoAccept ? 'By itself' : 'When its maker looks'}</dd>
            </div>
          </dl>
        )}
      </main>
    </div>
  );
}

// -------------------------------------------------------------------------------------------------- Activity

function bidPill(state: string): string {
  if (bsxBidCompleted(state)) return 'pill eye';
  return bsxBidSettled(state) || /^(error|failed)/i.test(state) ? 'pill ember' : 'pill';
}

function BidCard({ b, onOpen }: { b: BsxBid; onOpen: () => void }) {
  const swap = useApp().swap;
  const get = swap.coin(b.coinFrom)?.shown ?? b.coinFrom;
  const pay = swap.coin(b.coinTo)?.shown ?? b.coinTo;
  return (
    <button className="swap-card" onClick={onOpen}>
      <span className="line">
        <span className="title">
          Buying <span className="mono">{bsxTrim(b.amountFrom)}</span> {get}
        </span>
        <span className={bidPill(b.state)}>{b.state}</span>
      </span>
      <span className="meta">
        Paying <span className="mono">{bsxTrim(b.amountTo)}</span> {pay}
      </span>
      {b.createdAt != null && <span className="meta">{timeAgo(b.createdAt)}</span>}
    </button>
  );
}

function ActivitySection() {
  const swap = useApp().swap;
  const s = swap.state;
  if (s.walletsOpen === false) return null;
  if (s.bids.length === 0) {
    return (
      <div className="empty">
        <strong>No swaps yet</strong>
        Bids you place, and the swaps they become, show here with each step as it happens.
      </div>
    );
  }
  return (
    <>
      {s.bids.map((b) => (
        <BidCard key={b.id} b={b} onOpen={() => swap.open({ screen: 'bid', id: b.id })} />
      ))}
    </>
  );
}

/** The node words each state as "Bid Accepted", "Bid Sent": on a screen that is all about one bid, the word adds nothing. */
function stepText(e: BsxTimelineEntry): string {
  return e.kind === 'state' ? e.text.replace(/^Bid\s+/, '') : e.text;
}

function BidScreen({ id, onBack }: { id: string; onBack: () => void }) {
  const swap = useApp().swap;
  const bid = swap.state.bids.find((b) => b.id === id) ?? null;
  const state = bid?.state ?? '';
  const [line, setLine] = useState<BsxTimelineEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Read again whenever the bid's state moves, so the timeline follows the swap while this screen is open
  useEffect(() => {
    let alive = true;
    swap.timeline(id).then(
      (l) => alive && (setLine(l), setError(null)),
      (e) => alive && setError(swapError(e)),
    );
    return () => {
      alive = false;
    };
  }, [swap, id, state]);
  const get = bid ? (swap.coin(bid.coinFrom)?.shown ?? bid.coinFrom) : '';
  const pay = bid ? (swap.coin(bid.coinTo)?.shown ?? bid.coinTo) : '';
  return (
    <div className="screen">
      <SwapBand back="Activity" onBack={onBack} title={bid ? `Buying ${bsxTrim(bid.amountFrom)} ${get}` : 'Swap'} sub={bid ? `Paying ${bsxTrim(bid.amountTo)} ${pay}` : ' '} />
      <main className="body">
        {bid && (
          <div className="swap-state">
            <span>{bsxBidSettled(bid.state) ? 'Finished' : 'Under way'}</span>
            <span className={bidPill(bid.state)}>{bid.state}</span>
          </div>
        )}
        {error && <div className="banner error">{error}</div>}
        {!line && !error && (
          <div className="status busy on">
            <span className="spinner" />
            <span className="msg">Reading the swap’s steps</span>
          </div>
        )}
        {line && (
          <ol className="swap-steps">
            {line.map((e, i) => (
              <li key={`${e.at}-${i}`} className={e.kind}>
                <span className="dot" aria-hidden />
                <span className="what">{stepText(e)}</span>
                <span className="when mono">{clock(e.at)}</span>
              </li>
            ))}
          </ol>
        )}
      </main>
    </div>
  );
}

// --------------------------------------------------------------------------------------------------- Wallets

function WalletRow({ w, price, onOpen }: { w: BsxBalance; price: string | undefined; onOpen: () => void }) {
  const dollars = usd(w.balance, price);
  return (
    <button className="row" onClick={onOpen}>
      <CoinIcon ticker={w.ticker} />
      <div className="main">
        <div className="title">{w.name}</div>
        {bsxTrim(w.pending) !== '0' && (
          <div className="meta">
            <span className="mono">{bsxTrim(w.pending)}</span> on its way
          </div>
        )}
      </div>
      <div className="swap-amount">
        <div className="mono">
          {w.haveData ? bsxTrim(w.balance) : '...'} {w.shown}
        </div>
        {dollars && w.haveData && <div className="meta mono">{dollars}</div>}
      </div>
      <span className="go" aria-hidden>
        <Chevron dir="right" />
      </span>
    </button>
  );
}

function WalletsSection() {
  const swap = useApp().swap;
  const s = swap.state;
  if (s.balances.length === 0) {
    return s.loading ? (
      <div className="status busy on">
        <span className="spinner" />
        <span className="msg">Reading BasicSwap’s wallets</span>
      </div>
    ) : null;
  }
  return (
    <div className="swap-rows">
      {s.balances.map((w) => (
        <WalletRow key={w.id} w={w} price={s.prices[w.ticker]} onOpen={() => swap.open({ screen: 'wallet', ticker: w.ticker })} />
      ))}
    </div>
  );
}

function WalletScreen({ ticker, onBack }: { ticker: string; onBack: () => void }) {
  const swap = useApp().swap;
  const s = swap.state;
  const held = s.balances.find((b) => b.ticker === ticker) ?? null;
  const shown = held?.shown ?? bsxShownTicker(ticker);
  const [wallet, setWallet] = useState<BsxWallet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let alive = true;
    swap.wallet(ticker).then(
      (w) => alive && setWallet(w),
      (e) => alive && setError(swapError(e)),
    );
    return () => {
      alive = false;
    };
  }, [swap, ticker]);
  const balance = bsxTrim(wallet?.balance ?? held?.balance ?? '');
  const dollars = balance ? usd(balance, s.prices[ticker]) : null;
  return (
    <div className="screen">
      <SwapBand back="Wallets" onBack={onBack} title={held?.name ?? shown} sub={balance ? `${balance} ${shown}${dollars ? `, ${dollars}` : ''}` : ' '} />
      <main className="body">
        {error && <div className="banner error">{error}</div>}
        {!wallet && !error && (
          <div className="status busy on">
            <span className="spinner" />
            <span className="msg">Reading this wallet</span>
          </div>
        )}
        {wallet && (
          <>
            <h2 className="swap-h">Receive {shown} into BasicSwap</h2>
            {wallet.depositAddress ? (
              <>
                <Qr text={wallet.depositAddress} />
                <p className="mono swap-address">{wallet.depositAddress}</p>
                <button
                  className="btn secondary swap-wide"
                  onClick={async () => {
                    setCopied(await copyText(wallet.depositAddress));
                    setTimeout(() => setCopied(false), 2000);
                  }}
                >
                  {copied ? 'Copied' : 'Copy address'}
                </button>
                <p className="note swap-gap">This address belongs to BasicSwap’s {shown} wallet on your server, not to a Crossbill wallet. Coins sent here can be swapped.</p>
              </>
            ) : (
              <p className="note">BasicSwap gave no address for this wallet yet.</p>
            )}
            {bsxTrim(wallet.unconfirmed) !== '0' && (
              <p className="note">
                <span className="mono">{bsxTrim(wallet.unconfirmed)}</span> {shown} is on its way and not confirmed yet.
              </p>
            )}
          </>
        )}
      </main>
    </div>
  );
}

// ------------------------------------------------------------------------------------- pairing, in Settings

/** Settings, Swap on DEX, Pair: the node's address and its website password. */
export function SwapPair() {
  const app = useApp();
  const nav = useNav();
  const swap = app.swap;
  const [address, setAddress] = useState(swap.state.link?.base ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pair = async () => {
    setBusy(true);
    setError(null);
    try {
      await swap.pair(address, password);
      setPassword('');
      nav.pop();
    } catch (e) {
      setError(swapError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title="Pair BasicSwap">
      <Field label="BasicSwap address" htmlFor="swap-address" hint="In StartOS: BasicSwap, Interfaces, the Tor address.">
        <input id="swap-address" className="input mono" value={address} autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="https://….onion" onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <div className="swap-two">
        <button
          className="btn secondary"
          disabled={busy}
          onClick={async () => {
            const r = await ShrikeNative.scanQr({ title: 'Scan BasicSwap’s address' }).catch(() => ({ value: null }));
            if (r.value) setAddress(r.value.trim());
          }}
        >
          Scan code
        </button>
        <button
          className="btn secondary"
          disabled={busy}
          onClick={async () => {
            try {
              setAddress((await navigator.clipboard.readText()).trim());
            } catch {
              setError('Crossbill couldn’t read the clipboard. Type or paste the address into the box.');
            }
          }}
        >
          Paste
        </button>
      </div>
      <Field label="Website password" htmlFor="swap-password" hint="In StartOS: BasicSwap, Actions, Show website password.">
        <input id="swap-password" className="input" type="password" autoComplete="off" autoCapitalize="none" autoCorrect="off" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <div className="banner">
        This password can do everything on your BasicSwap, including withdrawals. It stays in this iPhone’s Keychain and is sent only to the address above, through Tor.
      </div>
      <button className="btn primary" disabled={busy || !address.trim() || !password} onClick={() => void pair()}>
        {busy ? 'Connecting' : 'Connect'}
      </button>
      {busy && (
        <div className="status busy on swap-gap">
          <span className="spinner" />
          <span className="msg">Reaching your BasicSwap through Tor. The first time can take a minute.</span>
        </div>
      )}
      {error && <div className="banner error swap-gap">{error}</div>}
    </Screen>
  );
}

/** Settings, Swap on DEX: the pairing, and the way out of it. */
export function SwapSettings() {
  const app = useApp();
  const nav = useNav();
  const swap = app.swap;
  const link = swap.paired ? swap.state.link : null;
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!link) {
    return (
      <Screen title="Swap on DEX">
        <p style={{ marginTop: 0 }}>Crossbill isn’t paired with a BasicSwap.</p>
        <button className="btn primary" onClick={() => nav.push({ name: 'swap-pair' })}>
          Pair BasicSwap
        </button>
      </Screen>
    );
  }
  return (
    <Screen title="Swap on DEX">
      <dl className="facts">
        <div>
          <dt>Paired</dt>
          <dd>{new Date(link.pairedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}</dd>
        </div>
        <div>
          <dt>Reached at</dt>
          <dd className="mono wrap">{link.base}</dd>
        </div>
      </dl>
      <p className="note">Crossbill keeps BasicSwap’s website password in this iPhone’s Keychain. BasicSwap keeps no list of paired apps, so to cut this iPhone off, change that password in StartOS: BasicSwap, Actions, Rotate website password.</p>
      <button className="btn secondary" onClick={() => nav.push({ name: 'swap-pair' })}>
        Pair again
      </button>
      <div style={{ height: 10 }} />
      {confirm ? (
        <>
          <p>Unpair? Swap on DEX stops showing your BasicSwap until you pair again. BasicSwap, its wallets and its swaps aren’t changed.</p>
          <button
            className="btn danger"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await swap.unpair();
              nav.pop();
            }}
          >
            {busy ? 'Unpairing...' : 'Unpair'}
          </button>
          <div style={{ height: 10 }} />
          <button className="btn quiet" onClick={() => setConfirm(false)}>
            Cancel
          </button>
        </>
      ) : (
        <button className="btn quiet" onClick={() => setConfirm(true)}>
          Unpair from this BasicSwap
        </button>
      )}
    </Screen>
  );
}
