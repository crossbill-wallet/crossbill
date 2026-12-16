// Swap on DEX: the person's own BasicSwap, opened from the Market tab's button. These screens read the node
// (src/app/swap.ts): the order book, the node's own bids and their timelines, its wallets, and the offers it has
// put on the book itself with the bids other people placed on them. They also move coins, or commit them: a bid on
// one offer, a Smart Buy across several, a withdrawal from any wallet, an offer of the person's own, and the yes
// to a bid on one. Each of those ends on a last look, where the two-factor code (when it is on) and Face ID stand
// between the person and the node.
//
// The area sits one level down from the tabs, so it has rules of its own: the tab bar stays up on its first screen,
// every way out asks "Leave Swap on DEX?" first, a swipe from the left edge goes back one screen, and the screen
// the person was on is kept for when they return (the controller keeps it; these screens only show it).
//
// Targets are larger here than elsewhere in the app: rows are 72 points and buttons 56, with room between them.
//
// A coin is always shown the way the Wallets tab shows it: its picture, its name and what BasicSwap's wallet holds.
// That goes for the two coins of a buy as well, so nobody picks a coin to pay with that the wallet doesn't have.

import { useEffect, useState, type ReactNode } from 'react';
import {
  bsxAmount,
  bsxBidCompleted,
  bsxBidSettled,
  bsxOfferStatus,
  bsxShownTicker,
  bsxTrim,
  type BsxBalance,
  type BsxCoin,
  type BsxOffer,
  type BsxOfferMode,
  type BsxOfferStatus,
  type BsxTimelineEntry,
  type BsxWallet,
} from '../core/basicswap';
import { SWAP_OFFER_HOURS, swapError, type SwapBid, type SwapSection, type SwapSpend } from '../app/swap';
import { ShrikeNative } from '../app/native';
import { isServer } from '../app/target';
import { Chevron, Field, Qr, Screen, SecondFactorField, Sheet, Toggle, codeReady, copyText, useApp, useNav, type TabName } from './kit';

/** Where the leave box sends the person when they came by the back link or a swipe, not a tab. */
const BACK = 'back';

const SECTIONS: { id: SwapSection; label: string }[] = [
  { id: 'buy', label: 'Buy' },
  { id: 'offer', label: 'Offer' },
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

/** What one of BasicSwap's wallets holds, with its worth in dollars under it. An empty wallet reads as a quiet 0. */
function Held({ w, price }: { w: BsxBalance; price: string | undefined }) {
  const none = w.haveData && bsxAmount(w.balance) == null;
  const dollars = none ? null : usd(w.balance, price);
  return (
    <div className={`swap-amount${none ? ' none' : ''}`}>
      <div className="mono">
        {w.haveData ? bsxTrim(w.balance) : '...'} {w.shown}
      </div>
      {dollars && w.haveData && <div className="meta mono">{dollars}</div>}
    </div>
  );
}

function Tick() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
      <path d="M4.5 11.5l4.2 4.2 8.8-9.4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * One coin of a trade, and the sheet it is chosen from. The button and each row of the sheet show the coin as the
 * Wallets tab does. `exclude` is the trade's other coin, which can't be chosen twice.
 */
function CoinPicker({ id, label, value, exclude, paying, hint, onPick }: { id: string; label: string; value: number; exclude: number; paying?: boolean; hint?: ReactNode; onPick: (id: number) => void }) {
  const swap = useApp().swap;
  const s = swap.state;
  const [open, setOpen] = useState(false);
  const chosen = swap.coin(value);
  const held = (c: BsxCoin) => s.balances.find((b) => b.id === c.id) ?? null;
  const mine = chosen ? held(chosen) : null;
  const coins = s.coins.filter((c) => c.active && c.id !== exclude);
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <button id={id} type="button" className="swap-coin-pick" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {chosen && <CoinIcon ticker={chosen.ticker} />}
        <span className="main">{chosen?.name ?? 'Choose a coin'}</span>
        {chosen && mine && <Held w={mine} price={s.prices[chosen.ticker]} />}
        <span className="go" aria-hidden>
          <Chevron dir="down" />
        </span>
      </button>
      {open && (
        <Sheet title={label} onClose={() => setOpen(false)}>
          <div className="swap-rows">
            {coins.map((c) => {
              const w = held(c);
              const on = c.id === value;
              return (
                <button
                  key={c.id}
                  className={`row${on ? ' chosen' : ''}`}
                  aria-pressed={on}
                  onClick={() => {
                    setOpen(false);
                    if (!on) onPick(c.id);
                  }}
                >
                  <CoinIcon ticker={c.ticker} />
                  <div className="main">
                    <div className="title">{c.name}</div>
                  </div>
                  {w && <Held w={w} price={s.prices[c.ticker]} />}
                  <span className="tick">{on && <Tick />}</span>
                </button>
              );
            })}
          </div>
          <p className="note">
            Amounts are what each BasicSwap wallet holds now.{paying ? ' An empty wallet can’t pay for a swap: deposit to it under Wallets first.' : ''}
          </p>
        </Sheet>
      )}
    </Field>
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

/** How long ago, in words: "Just now", "5 minutes ago", "3 hours ago", "Yesterday", "4 days ago", then the date. */
function since(unix: number): string {
  const s = Math.floor(Date.now() / 1000) - unix;
  if (s < 60) return 'Just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} ${m === 1 ? 'minute' : 'minutes'} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
  const d = Math.floor(h / 24);
  if (d === 1) return 'Yesterday';
  if (d < 7) return `${d} days ago`;
  return new Date(unix * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** Time still to run, in words: "42 minutes", "5 hours", "under a minute". Null once it is up, or when not given. */
function left(unix: number | null): string | null {
  if (unix == null) return null;
  const s = unix - Math.floor(Date.now() / 1000);
  if (s <= 0) return null;
  if (s < 60) return 'under a minute';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} ${m === 1 ? 'minute' : 'minutes'}`;
  const h = Math.floor(m / 60);
  return `${h} ${h === 1 ? 'hour' : 'hours'}`;
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "Came in 2 minutes ago", or "Came in on" a date for a bid that is old. */
function cameIn(unix: number): string {
  const when = since(unix);
  return when.includes(',') ? `Came in on ${when}` : `Came in ${when.charAt(0).toLowerCase()}${when.slice(1)}`;
}

/** A value that is a figure, with or without its coin: those are set in the mono face, and words are not. */
function isFigure(text: string): boolean {
  return /^[\d.,]+( [A-Z0-9]{2,8})?$/.test(text);
}

/** About what `amount` costs at `rate`, for showing beside a field. The node works out the exact figure. */
function about(amount: string, rate: string): string | null {
  const a = bsxAmount(amount);
  if (!a) return null;
  const v = Number(a) * Number(rate);
  return Number.isFinite(v) ? bsxTrim(v.toFixed(8)) : null;
}

/** The coins BasicSwap sends whole ("sweep") instead of taking the fee from an amount. */
const SWEEPERS: ReadonlySet<string> = new Set(['XMR', 'WOW']);

function clock(unix: number): string {
  return new Date(unix * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** The "Swap on DEX" button under the Market tab's chart. */
export function SwapButton() {
  const nav = useNav();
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
          Trade XBT with other people from inside Crossbill, through your own BasicSwap on your Start9. BasicSwap holds the coins and runs each swap; Crossbill shows its order book, your swaps and its wallets, through Tor
          {isServer ? '' : ', from anywhere'}.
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
  else if (place.screen === 'plan') screen = <PlanScreen onBack={goBack} />;
  else if (place.screen === 'withdraw') screen = <WithdrawScreen ticker={place.ticker} onBack={goBack} />;
  else if (place.screen === 'terms') screen = <TermsScreen onBack={goBack} />;
  else if (place.screen === 'myoffers') screen = <MyOffersScreen onBack={goBack} />;
  else if (place.screen === 'myoffer') screen = <MyOfferScreen id={place.id} onBack={goBack} />;
  else if (place.screen === 'confirm') screen = <ConfirmScreen what={place.what} onBack={goBack} />;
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
      {s.unsure && (
        <div className="banner error">
          <strong>No answer came back for {s.unsure.what}.</strong> It was sent at {clock(Math.floor(s.unsure.at / 1000))} and may or may not have gone through. Look{' '}
          {s.unsure.kind === 'withdraw' ? 'in the wallet' : s.unsure.kind === 'offer' ? 'under Offer, in Your offers,' : 'in Activity'} before trying again. Crossbill won’t send it a second time.
          <button className="btn secondary swap-gap" onClick={() => void swap.clearUnsure()}>
            I’ve checked
          </button>
        </div>
      )}
      {s.notice && (
        <div className="banner swap-notice" role="status">
          <span>{s.notice}</span>
          <button className="btn secondary" onClick={() => swap.clearNotice()}>
            OK
          </button>
        </div>
      )}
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
  const waiting = swap.waiting.length;
  return (
    <div className="screen">
      <SwapBand back="Market" onBack={onBack} title="Swap on DEX">
        <div className="status-slot swap-status" role="status" aria-live="polite">
          <div className={`status on${s.loading && !s.updatedAt ? ' busy' : ''}`}>
            {s.loading && !s.updatedAt ? <span className="spinner" /> : <span className={`glint ${s.error || s.walletsOpen === false ? 'warn' : s.updatedAt ? 'on' : ''}`} />}
            <span className="msg">{status}</span>
          </div>
          <Incoming />
        </div>
      </SwapBand>
      <main className="body">
        <Notices />
        <div className="segmented swap-seg four" role="group" aria-label="Swap on DEX sections">
          {SECTIONS.map((x) => (
            <button key={x.id} aria-pressed={s.section === x.id} onClick={() => swap.setSection(x.id)}>
              {x.label}
              {x.id === 'activity' && waiting > 0 && <span className="swap-dot" role="img" aria-label={waiting === 1 ? ', 1 bid waiting for you' : `, ${waiting} bids waiting for you`} />}
            </button>
          ))}
        </div>
        {s.section === 'buy' && <BuySection />}
        {s.section === 'offer' && <OfferSection />}
        {s.section === 'activity' && <ActivitySection />}
        {s.section === 'wallets' && <WalletsSection />}
      </main>
    </div>
  );
}

/**
 * Coins on their way into one of BasicSwap's wallets, beside the connection's status for as long as they are
 * unconfirmed. A tap goes to Wallets, where the row says the same.
 */
function Incoming() {
  const swap = useApp().swap;
  const coming = swap.incoming;
  if (coming.length === 0) return null;
  const one = coming.length === 1 ? coming[0] : null;
  const words = one ? `Incoming ${bsxTrim(one.pending)} ${one.shown}` : `Incoming to ${coming.length} wallets`;
  return (
    <button className="status on swap-incoming" aria-label={`${words}. Show the wallets`} onClick={() => swap.setSection('wallets')}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
        <path d="M7 1.5v10M2.8 7.6 7 11.8l4.2-4.2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="msg">
        {one ? (
          <>
            Incoming <span className="mono">{bsxTrim(one.pending)}</span> {one.shown}
          </>
        ) : (
          words
        )}
      </span>
    </button>
  );
}

// ------------------------------------------------------------------------------------------------------- Buy

function BuySection() {
  const app = useApp();
  const swap = app.swap;
  const s = swap.state;
  const receive = swap.coin(s.pair.receive);
  const pay = swap.coin(s.pair.pay);
  const paying = s.balances.find((b) => b.id === s.pair.pay) ?? null;
  const best = s.offers[0];
  const amount = swap.draft('buy.amount');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cost = best ? about(amount, best.rate) : null;
  const plan = async () => {
    setBusy(true);
    setError(null);
    try {
      await swap.plan(amount);
      swap.open({ screen: 'plan' });
    } catch (e) {
      setError(swapError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="swap-fields">
      <CoinPicker id="swap-receive" label="I want to buy" value={s.pair.receive} exclude={s.pair.pay} onPick={(id) => void swap.setPair({ receive: id, pay: s.pair.pay })} />
      <CoinPicker
        id="swap-pay"
        label="Pay with"
        paying
        value={s.pair.pay}
        exclude={s.pair.receive}
        hint={paying && paying.haveData && bsxAmount(paying.balance) == null ? `This wallet is empty. Deposit ${paying.shown} under Wallets before you buy.` : undefined}
        onPick={(id) => void swap.setPair({ receive: s.pair.receive, pay: id })}
      />
      {s.walletsOpen !== false && (
        <>
          <Field label={`How much ${receive?.shown ?? ''}`} htmlFor="swap-amount" hint={cost ? `About ${cost} ${pay?.shown ?? ''} at the best rate now` : undefined}>
            <input id="swap-amount" className="input mono swap-big" inputMode="decimal" autoComplete="off" placeholder="0" value={amount} onChange={(e) => swap.setDraft('buy.amount', e.target.value)} />
          </Field>
          {error && <div className="banner error">{error}</div>}
          <button className="btn primary swap-wide" disabled={busy || !bsxAmount(amount) || s.offers.length === 0} onClick={() => void plan()}>
            {busy ? 'Planning' : 'Smart Buy'}
          </button>
          <button className="btn secondary swap-wide swap-gap" disabled={s.offers.length === 0} onClick={() => swap.open({ screen: 'offers' })}>
            Offer Order Book
          </button>
          <p className="note swap-summary">
            {s.offers.length === 0
              ? s.loading
                ? 'Reading the order book'
                : `No one is offering ${receive?.shown ?? 'that'} for ${pay?.shown ?? 'that'} right now.`
              : `${s.offers.length} ${s.offers.length === 1 ? 'offer' : 'offers'}, from ${best.rate} ${pay?.shown ?? ''} for one ${receive?.shown ?? ''}.`}
          </p>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------ Offer

/** A few choices side by side, one of them on: how an offer is filled, how long it stays up, who accepts its bids. */
function Choice<T extends string | number>({ label, options, value, onChange }: { label: string; options: { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="segmented swap-seg in-form" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const OFFER_MODES: { id: BsxOfferMode; label: string }[] = [
  { id: 'one_time', label: 'One-time' },
  { id: 'fixed_total', label: 'Fixed total' },
  { id: 'standing', label: 'Standing' },
];

/** How an offer is filled, in a few words, for the last look and for an offer's own screen. */
function filledWords(mode: BsxOfferMode, total: string | null, send: string): string {
  if (mode === 'one_time') return 'Once, then it closes';
  if (mode === 'fixed_total') return total ? `Until ${bsxTrim(total)} ${send} is sold` : 'Until its total is sold';
  return 'Again and again';
}

function hoursWords(hours: number): string {
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

/**
 * Step 1 of an offer of the person's own: the coin BasicSwap's wallet sends, how much, the coin it gets and the
 * rate. Under the form, the way to the offers already made.
 */
function OfferSection() {
  const swap = useApp().swap;
  const s = swap.state;
  const t = swap.offerDraft;
  const send = swap.coin(t.send);
  const get = swap.coin(t.get);
  const held = s.balances.find((b) => b.id === t.send) ?? null;
  const [problem, setProblem] = useState<string | null>(null);
  const empty = held != null && held.haveData && bsxAmount(held.balance) == null;
  const all = held != null && !empty && bsxAmount(t.amount) != null && bsxTrim(bsxAmount(t.amount)!) === bsxTrim(held.balance);
  const gets = swap.offerGets(t);
  const best = swap.competing[0];
  const market = swap.marketRate();
  const up = swap.offersUp;
  const waiting = swap.waiting.length;
  const set = (field: string, value: string) => {
    swap.setDraft(field, value);
    setProblem(null);
  };
  const next = () => {
    const why = swap.offerTradeProblem(t);
    setProblem(why);
    if (!why) swap.open({ screen: 'terms' });
  };
  return (
    <div className="swap-fields">
      <CoinPicker
        id="swap-send"
        label="You send"
        paying
        value={t.send}
        exclude={t.get}
        hint={empty ? `This wallet is empty. Deposit ${send?.shown ?? ''} under Wallets before you offer it.` : undefined}
        onPick={(id) => {
          setProblem(null);
          void swap.setOfferPair({ send: id, get: t.get });
        }}
      />
      {s.walletsOpen !== false && (
        <Field label={`How much ${send?.shown ?? ''}`} htmlFor="swap-offer-amount" hint={all ? 'A swap’s network fee comes on top. Leave a little in the wallet, or BasicSwap turns the offer away.' : undefined}>
          <div className="swap-with-max">
            <input id="swap-offer-amount" className="input mono swap-big" inputMode="decimal" autoComplete="off" placeholder="0" value={t.amount} onChange={(e) => set('offer.amount', e.target.value)} />
            <button className="btn secondary" disabled={!held || empty} onClick={() => held && set('offer.amount', bsxTrim(held.balance))}>
              Max
            </button>
          </div>
        </Field>
      )}
      <CoinPicker
        id="swap-get"
        label="You get"
        value={t.get}
        exclude={t.send}
        onPick={(id) => {
          setProblem(null);
          void swap.setOfferPair({ send: t.send, get: id });
        }}
      />
      {s.walletsOpen !== false && (
        <>
          <Field
            label={`Rate, in ${get?.shown ?? ''} for one ${send?.shown ?? ''}`}
            htmlFor="swap-offer-rate"
            hint={
              gets && bsxAmount(gets) ? (
                <>
                  You get {gets} {get?.shown} in all.{best ? ` Cheapest on the book now: ${bsxTrim(best.rate)}.` : ''}
                </>
              ) : best ? (
                `Cheapest on the book now: ${bsxTrim(best.rate)}.`
              ) : undefined
            }
          >
            <div className="swap-with-max">
              <input id="swap-offer-rate" className="input mono swap-big" inputMode="decimal" autoComplete="off" placeholder="0" value={t.rate} onChange={(e) => set('offer.rate', e.target.value)} />
              <button className="btn secondary wide" disabled={!market} onClick={() => market && set('offer.rate', market)}>
                Market rate
              </button>
            </div>
          </Field>
          {problem && <div className="banner error">{problem}</div>}
          <button className="btn primary swap-wide" disabled={!bsxAmount(t.amount) || !bsxAmount(t.rate)} onClick={next}>
            Continue
          </button>
          <button className="btn secondary swap-wide swap-gap" onClick={() => swap.open({ screen: 'myoffers' })}>
            Your offers
          </button>
          <p className="note swap-summary">
            {up === 0 ? 'None of your offers is up.' : `${up} ${up === 1 ? 'offer' : 'offers'} up.`}
            {waiting > 0 ? ` ${waiting} ${waiting === 1 ? 'bid is' : 'bids are'} waiting for you.` : ''}
          </p>
        </>
      )}
    </div>
  );
}

/** Step 2 of an offer: the terms BasicSwap's own page asks for, with its own choices already made. */
function TermsScreen({ onBack }: { onBack: () => void }) {
  const swap = useApp().swap;
  const t = swap.offerDraft;
  const send = swap.coin(t.send)?.shown ?? '';
  const get = swap.coin(t.get)?.shown ?? '';
  const amount = bsxAmount(t.amount);
  const gets = swap.offerGets(t);
  const [problem, setProblem] = useState<string | null>(null);
  const next = useTwoFactorWords();
  const set = (field: string, value: string) => {
    swap.setDraft(field, value);
    setProblem(null);
  };
  const review = () => {
    const why = swap.offerProblem(t);
    setProblem(why);
    if (!why) swap.open({ screen: 'confirm', what: { kind: 'offer', terms: t } });
  };
  const filled =
    t.mode === 'one_time'
      ? 'Filled once, then it closes, whether the bid takes all of it or a part.'
      : t.mode === 'fixed_total'
        ? `Each swap sends up to ${amount ?? ''} ${send}. It closes once the total is sold.`
        : 'Stays open and can be filled again and again, until its time is up or you revoke it.';
  return (
    <div className="screen">
      <SwapBand back="Offer" onBack={onBack} title="Offer terms" sub={amount && gets ? `Selling ${amount} ${send} for ${gets} ${get}. Step 2 of 3` : 'Step 2 of 3'} />
      <main className="body swap-fields">
        <Field label={`Smallest bid, in ${send}`} htmlFor="swap-offer-min" hint="Bids for less than this are turned away. Leave empty to let BasicSwap choose.">
          <input id="swap-offer-min" className="input mono swap-big" inputMode="decimal" autoComplete="off" placeholder="Automatic" value={t.minBid} onChange={(e) => set('offer.min', e.target.value)} />
        </Field>
        <Field label="How often can it be filled?" hint={filled}>
          <Choice label="How often can it be filled?" options={OFFER_MODES} value={t.mode} onChange={(v) => set('offer.mode', v === 'one_time' ? '' : v)} />
        </Field>
        {t.mode === 'fixed_total' && (
          <Field label={`Total to sell, in ${send}`} htmlFor="swap-offer-total">
            <input id="swap-offer-total" className="input mono swap-big" inputMode="decimal" autoComplete="off" placeholder="0" value={t.total} onChange={(e) => set('offer.total', e.target.value)} />
          </Field>
        )}
        {t.mode === 'standing' && (
          <Field label={`Minimum wallet reserve, in ${send}`} htmlFor="swap-offer-reserve" hint="BasicSwap takes the offer down before the wallet holds less than this.">
            <input id="swap-offer-reserve" className="input mono swap-big" inputMode="decimal" autoComplete="off" placeholder="None" value={t.reserve} onChange={(e) => set('offer.reserve', e.target.value)} />
          </Field>
        )}
        <Field label="Stays up for">
          <Choice label="Stays up for" options={SWAP_OFFER_HOURS.map((h) => ({ id: h, label: `${h} h` }))} value={t.hours} onChange={(h) => set('offer.hours', h === SWAP_OFFER_HOURS[0] ? '' : String(h))} />
        </Field>
        <Field label="Bids" hint={t.auto ? 'A matching bid starts the swap without asking you again.' : 'Each bid waits for you under Activity, and ends by itself if you leave it.'}>
          <Choice
            label="Bids"
            options={[
              { id: 'auto', label: 'Accept automatically' },
              { id: 'each', label: 'I accept each one' },
            ]}
            value={t.auto ? 'auto' : 'each'}
            onChange={(v) => set('offer.bids', v === 'each' ? 'each' : '')}
          />
        </Field>
        {problem && <div className="banner error">{problem}</div>}
        <button className="btn primary swap-wide" onClick={review}>
          Review offer
        </button>
        <p className="note swap-gap">Next: a last look, then {next}.</p>
      </main>
    </div>
  );
}

/** Where one of the person's offers stands, as a pill. */
function offerPill(status: BsxOfferStatus): { cls: string; word: string } {
  if (status === 'up') return { cls: 'pill eye', word: 'Up' };
  if (status === 'swapping') return { cls: 'pill', word: 'In a swap' };
  if (status === 'filled') return { cls: 'pill', word: 'Filled' };
  if (status === 'ended') return { cls: 'pill', word: 'Ended' };
  return { cls: 'pill ember', word: 'Revoked' };
}

function MyOfferCard({ o, onOpen }: { o: BsxOffer; onOpen: () => void }) {
  const swap = useApp().swap;
  const send = swap.coin(o.coinFrom)?.shown ?? o.coinFrom;
  const get = swap.coin(o.coinTo)?.shown ?? o.coinTo;
  const status = bsxOfferStatus(o);
  const pill = offerPill(status);
  const bids = swap.bidsOn(o.id);
  let last: string;
  if (status === 'up') {
    const time = left(o.expireAt);
    const said = bids.waiting > 0 ? `${bids.waiting} ${bids.waiting === 1 ? 'bid' : 'bids'} waiting for you` : bids.count > 0 ? `${bids.count} ${bids.count === 1 ? 'bid' : 'bids'}` : bids.all ? 'No bids yet' : '';
    last = [time ? `${capital(time)} left` : '', said].filter(Boolean).join('. ');
  } else {
    last = [o.createdAt != null ? since(o.createdAt) : '', status === 'ended' && bids.all && bids.count === 0 ? 'No bids' : ''].filter(Boolean).join('. ');
  }
  return (
    <button className="swap-card" onClick={onOpen}>
      <span className="line">
        <span className="title">
          Selling <span className="mono">{bsxTrim(o.amountFrom)}</span> {send}
        </span>
        <span className={pill.cls}>{pill.word}</span>
      </span>
      <span className="meta">
        <span className="mono">{bsxTrim(o.rate)}</span> {get} for one {send}
      </span>
      {last && <span className="meta">{last}</span>}
    </button>
  );
}

/** The offers the person's BasicSwap has put on the order book, newest first: the ones up and the ones over. */
function MyOffersScreen({ onBack }: { onBack: () => void }) {
  const swap = useApp().swap;
  const s = swap.state;
  return (
    <div className="screen">
      <SwapBand back="Offer" onBack={onBack} title="Your offers" sub="Newest first" />
      <main className="body">
        {s.myOffers.length === 0 ? (
          s.loading && !s.updatedAt ? (
            <div className="status busy on">
              <span className="spinner" />
              <span className="msg">Reading your offers</span>
            </div>
          ) : (
            <div className="empty">
              <strong>No offers yet</strong>
              Offers you post show here, with the bids people place on them.
            </div>
          )
        ) : (
          s.myOffers.map((o) => <MyOfferCard key={o.id} o={o} onOpen={() => swap.open({ screen: 'myoffer', id: o.id })} />)
        )}
      </main>
    </div>
  );
}

/** One of the person's offers: where it stands, its terms, the bids on it, and the way to take it off the book. */
function MyOfferScreen({ id, onBack }: { id: string; onBack: () => void }) {
  const swap = useApp().swap;
  const s = swap.state;
  const live = s.myOffers.find((o) => o.id === id) ?? null;
  const [read, setRead] = useState<BsxOffer | null | undefined>(undefined);
  const [bids, setBids] = useState<SwapBid[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  // An offer too old to be among the ones in hand is read by itself, once
  useEffect(() => {
    if (live) return;
    let alive = true;
    swap.myOffer(id).then(
      (o) => alive && setRead(o),
      (e) => alive && setError(swapError(e)),
    );
    return () => {
      alive = false;
    };
  }, [swap, id, live]);
  // Its bids are read again with every reading of the node, so one that comes in shows while this screen is open
  useEffect(() => {
    let alive = true;
    swap.offerBids(id).then(
      (b) => alive && (setBids(b), setError(null)),
      (e) => alive && setError(swapError(e)),
    );
    return () => {
      alive = false;
    };
  }, [swap, id, s.updatedAt]);
  const offer = live ?? read ?? null;
  const send = offer ? (swap.coin(offer.coinFrom)?.shown ?? offer.coinFrom) : '';
  const get = offer ? (swap.coin(offer.coinTo)?.shown ?? offer.coinTo) : '';
  const status = offer ? bsxOfferStatus(offer) : null;
  const time = offer ? left(offer.expireAt) : null;
  const stands =
    status === 'up' ? (time ? `${capital(time)} left` : 'On the order book') : status === 'swapping' ? 'All of it is in a swap' : status === 'filled' ? 'Sold' : status === 'ended' ? 'Ran out of time' : 'Taken off the order book';
  const revoke = async () => {
    setBusy(true);
    setRevokeError(null);
    try {
      await swap.revokeOffer(id);
      setAsking(false);
    } catch (e) {
      setRevokeError(swapError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="screen">
      <SwapBand back="Your offers" onBack={onBack} title="Your offer" sub={offer ? `Selling ${bsxTrim(offer.amountFrom)} ${send} for ${get}` : ' '} />
      <main className="body">
        {error && <div className="banner error">{error}</div>}
        {!offer && read === undefined && !error && (
          <div className="status busy on">
            <span className="spinner" />
            <span className="msg">Reading this offer</span>
          </div>
        )}
        {!offer && read === null && (
          <div className="empty">
            <strong>This offer isn’t on your BasicSwap</strong>
            It may have been cleared away there.
          </div>
        )}
        {offer && status && (
          <>
            <div className="swap-state">
              <span>{stands}</span>
              <span className={offerPill(status).cls}>{offerPill(status).word}</span>
            </div>
            <dl className="facts swap-facts">
              <div>
                <dt>{offer.mode && offer.mode !== 'one_time' ? 'Each swap sends' : 'You send'}</dt>
                <dd className="mono">
                  {bsxTrim(offer.amountFrom)} {send}
                </dd>
              </div>
              <div>
                <dt>{offer.mode && offer.mode !== 'one_time' ? 'Each swap gets' : 'You get'}</dt>
                <dd className="mono">
                  {bsxTrim(offer.amountTo)} {get}
                </dd>
              </div>
              <div>
                <dt>Rate</dt>
                <dd className="mono">
                  {bsxTrim(offer.rate)} {get}
                </dd>
              </div>
              <div>
                <dt>Smallest bid</dt>
                <dd className="mono">
                  {bsxTrim(offer.minBid)} {send}
                </dd>
              </div>
              {offer.mode && (
                <div>
                  <dt>Filled</dt>
                  <dd>{filledWords(offer.mode, offer.total, send)}</dd>
                </div>
              )}
              {offer.mode === 'fixed_total' && offer.remaining != null && (
                <div>
                  <dt>Left to sell</dt>
                  <dd className="mono">
                    {bsxTrim(offer.remaining)} {send}
                  </dd>
                </div>
              )}
              <div>
                <dt>Bids</dt>
                <dd>{offer.autoAccept ? 'Accepted automatically' : 'You accept each one'}</dd>
              </div>
            </dl>
            <h2 className="swap-h" style={{ marginTop: 20 }}>
              Bids on this offer
            </h2>
            {!bids && !error && (
              <div className="status busy on">
                <span className="spinner" />
                <span className="msg">Reading its bids</span>
              </div>
            )}
            {bids && bids.length === 0 && <p className="note">{status === 'up' ? 'No bids yet.' : 'No bids came in.'}</p>}
            {bids?.map((b) => {
              const waits = swap.waits(b);
              const ends = waits ? left(b.expireAt) : null;
              return (
                <button key={b.id} className="swap-card" onClick={() => swap.open({ screen: 'bid', id: b.id })}>
                  <span className="line">
                    <span className="title">
                      Bid for <span className="mono">{bsxTrim(b.amountFrom)}</span> {send}
                    </span>
                    {waits ? <span className="pill wait">Waiting for you</span> : <span className={bidPill(b.state)}>{b.state}</span>}
                  </span>
                  <span className="meta">
                    Pays <span className="mono">{bsxTrim(b.amountTo)}</span> {get}
                  </span>
                  {b.createdAt != null && (
                    <span className="meta">
                      {cameIn(b.createdAt)}
                      {ends ? `. Ends in ${ends}` : ''}
                    </span>
                  )}
                </button>
              );
            })}
            {(status === 'up' || status === 'swapping') && !offer.revoked && (
              <div className="swap-apart">
                {revokeError && <div className="banner error">{revokeError}</div>}
                {asking ? (
                  <>
                    <p>Revoke this offer? It leaves the order book and takes no more bids. Swaps already under way carry on.</p>
                    <button className="btn danger swap-wide" disabled={busy} onClick={() => void revoke()}>
                      {busy ? 'Revoking' : 'Revoke the offer'}
                    </button>
                    <button className="btn secondary swap-wide swap-gap" disabled={busy} onClick={() => setAsking(false)}>
                      Keep it up
                    </button>
                  </>
                ) : (
                  <>
                    <button className="btn danger swap-wide" onClick={() => setAsking(true)}>
                      Revoke offer
                    </button>
                    <p className="note swap-gap">Revoking takes the offer off the order book. Swaps already under way carry on.</p>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </main>
    </div>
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
      <SwapBand back="Buy" onBack={onBack} title="Offer Order Book" sub={`${receive?.shown ?? ''} paid with ${pay?.shown ?? ''}, cheapest first`} />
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
  const field = `bid.${id}`;
  const amount = swap.draft(field);
  const [problem, setProblem] = useState<string | null>(null);
  const next = useTwoFactorWords();
  const cost = offer ? about(amount, offer.rate) : null;
  const review = () => {
    if (!offer) return;
    const why = swap.bidProblem(offer, amount);
    setProblem(why);
    if (!why) swap.open({ screen: 'confirm', what: { kind: 'bid', offerId: id, amount: bsxAmount(amount)! } });
  };
  return (
    <div className="screen">
      <SwapBand back="Order Book" onBack={onBack} title={offer ? `Offer for ${get}` : 'Offer'} sub={offer ? `Pay with ${pay}` : ' '} />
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
        {offer && !offer.expired && (
          <>
            <Field label={`Amount of ${get} to buy`} htmlFor="swap-bid" error={problem} hint={cost ? `You pay about ${cost} ${pay}` : undefined}>
              <div className="swap-with-max">
                <input
                  id="swap-bid"
                  className="input mono swap-big"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0"
                  value={amount}
                  onChange={(e) => {
                    swap.setDraft(field, e.target.value);
                    setProblem(null);
                  }}
                />
                <button className="btn secondary" onClick={() => swap.setDraft(field, bsxTrim(offer.amountFrom))}>
                  Max
                </button>
              </div>
            </Field>
            <button className="btn primary swap-wide" disabled={!bsxAmount(amount)} onClick={review}>
              Review bid
            </button>
            <p className="note swap-gap">Next: a last look, then {next}.</p>
          </>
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

/**
 * One swap. A bid carries its offer's coins the offer's way round, so for a bid of the person's own the first coin
 * is the one they buy, and for a bid on their offer it is the one they sell.
 */
function BidCard({ b, onOpen }: { b: SwapBid; onOpen: () => void }) {
  const swap = useApp().swap;
  const first = swap.coin(b.coinFrom)?.shown ?? b.coinFrom;
  const second = swap.coin(b.coinTo)?.shown ?? b.coinTo;
  return (
    <button className="swap-card" onClick={onOpen}>
      <span className="line">
        <span className="title">
          {b.received ? 'Selling' : 'Buying'} <span className="mono">{bsxTrim(b.amountFrom)}</span> {first}
        </span>
        {swap.waits(b) ? <span className="pill wait">Waiting for you</span> : <span className={bidPill(b.state)}>{b.state}</span>}
      </span>
      <span className="meta">
        {b.received ? 'Receiving' : 'Paying'} <span className="mono">{bsxTrim(b.amountTo)}</span> {second}
      </span>
      {b.createdAt != null && <span className="meta">{since(b.createdAt)}</span>}
    </button>
  );
}

function ActivitySection() {
  const swap = useApp().swap;
  const s = swap.state;
  const [busy, setBusy] = useState(false);
  if (s.walletsOpen === false) return null;
  if (s.bids.length === 0) {
    return (
      <div className="empty">
        <strong>No swaps yet</strong>
        Bids you place, bids on your offers, and the swaps they become show here with each step as it happens.
      </div>
    );
  }
  const shown = s.bids.slice(0, s.activityShown);
  const more = async () => {
    setBusy(true);
    try {
      await swap.showMoreActivity();
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {shown.map((b) => (
        <BidCard key={b.id} b={b} onOpen={() => swap.open({ screen: 'bid', id: b.id })} />
      ))}
      {swap.moreActivity && (
        <>
          <button className="btn secondary swap-wide" disabled={busy} onClick={() => void more()}>
            {busy ? 'Loading' : 'Load more'}
          </button>
          <p className="note swap-gap" style={{ textAlign: 'center' }}>
            Showing the {shown.length} newest.
          </p>
        </>
      )}
    </>
  );
}

/** The node words each state as "Bid Accepted", "Bid Sent": on a screen that is all about one bid, the word adds nothing. */
function stepText(e: BsxTimelineEntry): string {
  return e.kind === 'state' ? e.text.replace(/^Bid\s+/, '') : e.text;
}

function BidScreen({ id, onBack }: { id: string; onBack: () => void }) {
  const swap = useApp().swap;
  const bid = swap.bid(id);
  const state = bid?.state ?? '';
  // Where the person came from is where the back link says it goes
  const before = swap.state.places[swap.state.places.length - 2];
  const back = before?.screen === 'myoffer' ? 'Your offer' : 'Activity';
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
  const first = bid ? (swap.coin(bid.coinFrom)?.shown ?? bid.coinFrom) : '';
  const second = bid ? (swap.coin(bid.coinTo)?.shown ?? bid.coinTo) : '';
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [abandonError, setAbandonError] = useState<string | null>(null);
  const abandon = async () => {
    setBusy(true);
    setAbandonError(null);
    try {
      await swap.abandon(id);
      setAsking(false);
    } catch (e) {
      if ((e as Error).message !== 'Cancelled') setAbandonError(swapError(e));
    } finally {
      setBusy(false);
    }
  };
  // A bid on the person's offer that nobody has accepted has no steps yet: what it has is a yes to give
  if (bid && swap.waits(bid)) return <AcceptBid bid={bid} back={back} onBack={onBack} />;
  return (
    <div className="screen">
      <SwapBand
        back={back}
        onBack={onBack}
        title={bid ? `${bid.received ? 'Selling' : 'Buying'} ${bsxTrim(bid.amountFrom)} ${first}` : 'Swap'}
        sub={bid ? `${bid.received ? 'Receiving' : 'Paying'} ${bsxTrim(bid.amountTo)} ${second}` : ' '}
      />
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
        {bid && !bsxBidSettled(bid.state) && (
          <div className="swap-apart">
            {abandonError && <div className="banner error">{abandonError}</div>}
            {asking ? (
              <>
                <p>Abandon this swap? BasicSwap stops working on it. If coins are already locked for it, BasicSwap refuses, because giving up then could lose them.</p>
                <button className="btn danger" disabled={busy} onClick={() => void abandon()}>
                  {busy ? 'Abandoning' : 'Abandon the swap'}
                </button>
                <button className="btn secondary swap-wide swap-gap" disabled={busy} onClick={() => setAsking(false)}>
                  Keep it running
                </button>
              </>
            ) : (
              <>
                <p className="note">A swap finishes or refunds by itself. Abandon one only when it is stuck before any coins are locked.</p>
                <button className="btn danger" onClick={() => setAsking(true)}>
                  Abandon this swap
                </button>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

/**
 * A bid someone placed on one of the person's offers, waiting for their yes. Accepting starts the swap and commits
 * the coins it sends, so the button stands behind the two-factor code (when it is on) and Face ID, as a bid of
 * their own does.
 */
function AcceptBid({ bid, back, onBack }: { bid: SwapBid; back: string; onBack: () => void }) {
  const app = useApp();
  const swap = app.swap;
  const s = swap.state;
  const needCode = app.settings.twoFactor;
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = swap.coin(bid.coinFrom)?.shown ?? bid.coinFrom;
  const get = swap.coin(bid.coinTo)?.shown ?? bid.coinTo;
  const amount = bsxTrim(bid.amountFrom);
  const ends = left(bid.expireAt);
  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await swap.acceptBid({ bidId: bid.id, code: needCode ? code : undefined });
      swap.finish('activity', out.kind === 'done' ? 'Bid accepted. The swap’s steps show here as they happen.' : '');
    } catch (e) {
      if ((e as Error).message !== 'Cancelled') setError(swapError(e));
      setCode('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="screen">
      <SwapBand back={back} onBack={onBack} title="Bid on your offer" sub={bid.createdAt != null ? cameIn(bid.createdAt) : ' '} />
      <main className="body">
        <div className="swap-state">
          <span>{ends ? `Ends in ${ends}` : 'Waiting'}</span>
          <span className="pill wait">Waiting for you</span>
        </div>
        <dl className="facts swap-facts">
          <div>
            <dt>You send</dt>
            <dd className="mono">
              {amount} {send}
            </dd>
          </div>
          <div>
            <dt>You get</dt>
            <dd className="mono">
              {bsxTrim(bid.amountTo)} {get}
            </dd>
          </div>
          <div>
            <dt>Rate</dt>
            <dd className="mono">
              {bsxTrim(bid.rate)} {get}
            </dd>
          </div>
        </dl>
        {/^auto accept failed$/i.test(bid.state.trim()) && <div className="banner">BasicSwap tried to accept this bid by itself and couldn’t. You can still accept it here.</div>}
        <div className="banner">
          Accepting starts the swap. Your {amount} {send} is locked until the swap completes or is refunded.
        </div>
        {needCode && <SecondFactorField value={code} onChange={setCode} id="swap-accept-otp" />}
        {error && <div className="banner error">{error}</div>}
        {s.spendingOff && (
          <div className="banner">Swap spending is off for Crossbill on your Start9, so a bid can’t be accepted from here yet. In StartOS, open Crossbill, then Actions, and turn on Swap spending. Then come back to this screen.</div>
        )}
        <button className="btn primary swap-wide" disabled={busy || s.spendingOff || (needCode && !codeReady(code))} onClick={() => void accept()}>
          {busy ? 'Sending to your BasicSwap' : needCode || isServer ? 'Accept bid' : 'Accept bid with Face ID'}
        </button>
        <p className="note swap-gap" style={{ textAlign: 'center' }}>
          Leave it alone and the bid ends by itself.
        </p>
      </main>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- Smart Buy

/** Step 2 of a Smart Buy: the plan the node made, before anything is placed. */
function PlanScreen({ onBack }: { onBack: () => void }) {
  const swap = useApp().swap;
  const p = swap.state.planned;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [redone, setRedone] = useState(false);
  const receive = p?.receive ?? '';
  // Coming back to a plan after a while (from another tab, say): the book has moved, so it is planned again
  useEffect(() => {
    if (!receive || swap.planFresh()) return;
    let alive = true;
    setBusy(true);
    swap.plan(receive).then(
      () => alive && (setRedone(true), setBusy(false)),
      (e) => alive && (setError(swapError(e)), setBusy(false)),
    );
    return () => {
      alive = false;
    };
  }, [swap, receive]);
  if (!p) {
    return (
      <div className="screen">
        <SwapBand back="Buy" onBack={onBack} title="Your buy plan" sub=" " />
        <main className="body">
          <div className="empty">
            <strong>No plan to show</strong>
            Go back to Buy, enter an amount and plan the buy again.
          </div>
        </main>
      </div>
    );
  }
  const get = swap.coin(p.pair.receive)?.shown ?? '';
  const pay = swap.coin(p.pair.pay)?.shown ?? '';
  const plan = p.plan;
  const short = bsxAmount(plan.unfilled) != null;
  return (
    <div className="screen">
      <SwapBand back="Buy" onBack={onBack} title="Your buy plan" sub="Step 2 of 3" />
      <main className="body">
        {error && <div className="banner error">{error}</div>}
        {redone && <div className="banner">Planned again just now, since offers come and go.</div>}
        {short && (
          <div className="banner">
            The offers out now can fill {bsxTrim(plan.totalReceive)} {get} of the {bsxTrim(p.receive)} you asked for.
          </div>
        )}
        <dl className="facts swap-facts">
          <div>
            <dt>You receive</dt>
            <dd className="mono">
              {bsxTrim(plan.netReceive || plan.totalReceive)} {get}
            </dd>
          </div>
          <div>
            <dt>You pay</dt>
            <dd className="mono">
              {bsxTrim(plan.totalSpend)} {pay}
            </dd>
          </div>
          <div>
            <dt>Average rate</dt>
            <dd className="mono">
              {bsxTrim(plan.avgRate)} {pay}
            </dd>
          </div>
          {plan.pctVsMarket != null && (
            <div>
              <dt>Against the market</dt>
              <dd>{plan.pctVsMarket === 0 ? 'The same' : `${Math.abs(plan.pctVsMarket).toFixed(1)}% ${plan.pctVsMarket > 0 ? 'above' : 'below'}`}</dd>
            </div>
          )}
          {bsxAmount(plan.fees) != null && (
            <div>
              <dt>Fees, already taken off</dt>
              <dd className="mono">
                {bsxTrim(plan.fees)} {get}
              </dd>
            </div>
          )}
        </dl>
        <h2 className="swap-h">
          {plan.legs.length === 1 ? 'One offer fills this buy' : `${plan.legs.length} offers fill this buy`}
        </h2>
        <ol className="swap-steps swap-legs">
          {plan.legs.map((l, i) => (
            <li key={l.offerId}>
              <span className="what">
                <span className="mono">{bsxTrim(l.amount)}</span> {get}
                <span className="leg-meta">
                  Offer {i + 1} of {plan.legs.length}, at <span className="mono">{bsxTrim(l.rate)}</span> {pay}
                </span>
              </span>
            </li>
          ))}
        </ol>
        <p className="note swap-gap">Each offer becomes its own swap. If one falls through, the others still complete, and you can buy the rest again.</p>
        <button className="btn primary swap-wide" disabled={busy} onClick={() => swap.open({ screen: 'confirm', what: { kind: 'plan' } })}>
          {busy ? 'Planning again' : 'Continue to confirm'}
        </button>
      </main>
    </div>
  );
}

// --------------------------------------------------------------------------------------------------- Wallets

function WalletRow({ w, price, onOpen }: { w: BsxBalance; price: string | undefined; onOpen: () => void }) {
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
      <Held w={w} price={price} />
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
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState(false);
  // A fresh address from the node. The picture and the text above the buttons change to it
  const another = async () => {
    setMaking(true);
    setError(null);
    try {
      const address = await swap.newAddress(ticker);
      setWallet((w) => (w ? { ...w, depositAddress: address } : w));
      setCopied(false);
      setMade(true);
      setTimeout(() => setMade(false), 2000);
    } catch (e) {
      setError(swapError(e));
    } finally {
      setMaking(false);
    }
  };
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
                <div className="swap-two flat">
                  <button
                    className="btn secondary"
                    onClick={async () => {
                      setCopied(await copyText(wallet.depositAddress));
                      setTimeout(() => setCopied(false), 2000);
                    }}
                  >
                    {copied ? 'Copied' : 'Copy address'}
                  </button>
                  <button className="btn secondary" disabled={making} onClick={() => void another()}>
                    {making ? 'Making one' : made ? 'New address made' : 'New address'}
                  </button>
                </div>
                <p className="note">
                  This address belongs to BasicSwap’s {shown} wallet on your server, not to a Crossbill wallet. A new address doesn’t retire the old ones: coins sent to any of them arrive.
                </p>
              </>
            ) : (
              <p className="note">BasicSwap gave no address for this wallet yet.</p>
            )}
            {bsxTrim(wallet.unconfirmed) !== '0' && (
              <p className="note">
                <span className="mono">{bsxTrim(wallet.unconfirmed)}</span> {shown} is on its way and not confirmed yet.
              </p>
            )}
            <div className="swap-apart">
              <h2 className="swap-h">Send {shown} out of BasicSwap</h2>
              <button className="btn secondary swap-wide" disabled={bsxAmount(wallet.balance) == null} onClick={() => swap.open({ screen: 'withdraw', ticker })}>
                Withdraw
              </button>
              {bsxAmount(wallet.balance) == null && <p className="note swap-gap">This wallet is empty.</p>}
            </div>
          </>
        )}
      </main>
    </div>
  );
}

/** Setting up a withdrawal: where to, how much, and who pays the fee. Nothing is sent from this screen. */
function WithdrawScreen({ ticker, onBack }: { ticker: string; onBack: () => void }) {
  const swap = useApp().swap;
  const held = swap.state.balances.find((b) => b.ticker === ticker) ?? null;
  const shown = held?.shown ?? bsxShownTicker(ticker);
  const sweeper = SWEEPERS.has(ticker);
  const key = `withdraw.${ticker}`;
  const address = swap.draft(`${key}.address`);
  const amount = swap.draft(`${key}.amount`);
  const all = swap.draft(`${key}.all`) === '1';
  const feeFromAmount = swap.draft(`${key}.fee`) === '1';
  const [problem, setProblem] = useState<string | null>(null);
  const next = useTwoFactorWords();
  const balance = held ? bsxTrim(held.balance) : '';
  const review = () => {
    const w = { ticker, address, amount, all };
    const why = swap.withdrawProblem(w);
    setProblem(why);
    if (!why) swap.open({ screen: 'confirm', what: { kind: 'withdraw', ticker, address: address.trim(), amount: all ? '' : bsxAmount(amount)!, feeFromAmount: !sweeper && feeFromAmount, all } });
  };
  const max = () => {
    if (!held) return;
    if (sweeper) {
      swap.setDraft(`${key}.all`, '1');
      swap.setDraft(`${key}.amount`, '');
    } else {
      // The whole balance can only leave if the fee comes out of it
      swap.setDraft(`${key}.amount`, balance);
      swap.setDraft(`${key}.fee`, '1');
    }
    setProblem(null);
  };
  return (
    <div className="screen">
      <SwapBand back={held?.name ?? shown} onBack={onBack} title={`Withdraw ${shown}`} sub={balance ? `Balance ${balance} ${shown}` : ' '} />
      <main className="body">
        <Field label="To address" htmlFor="swap-to">
          <input
            id="swap-to"
            className="input mono"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="off"
            placeholder={`${shown} address`}
            value={address}
            onChange={(e) => {
              swap.setDraft(`${key}.address`, e.target.value);
              setProblem(null);
            }}
          />
        </Field>
        <div className="swap-two">
          <button
            className="btn secondary"
            onClick={async () => {
              const r = await ShrikeNative.scanQr({ title: `Scan a ${shown} address` }).catch(() => ({ value: null }));
              // A payment code may carry a scheme and an amount: only the address is taken
              if (r.value) swap.setDraft(`${key}.address`, r.value.trim().replace(/^[a-z0-9]+:/i, '').split('?')[0]);
            }}
          >
            Scan code
          </button>
          <button
            className="btn secondary"
            onClick={async () => {
              try {
                swap.setDraft(`${key}.address`, (await navigator.clipboard.readText()).trim());
              } catch {
                setProblem('Crossbill couldn’t read the clipboard. Paste the address into the box.');
              }
            }}
          >
            Paste
          </button>
        </div>
        <Field label="Amount" htmlFor="swap-out" error={problem}>
          <div className="swap-with-max">
            <input
              id="swap-out"
              className="input mono swap-big"
              inputMode="decimal"
              autoComplete="off"
              placeholder={all ? 'Everything' : '0'}
              value={all ? '' : amount}
              onChange={(e) => {
                swap.setDraft(`${key}.all`, '');
                swap.setDraft(`${key}.amount`, e.target.value);
                setProblem(null);
              }}
            />
            <button className="btn secondary" onClick={max}>
              Max
            </button>
          </div>
        </Field>
        {sweeper ? (
          all && <p className="note">Everything in this wallet is sent, less the network fee.</p>
        ) : (
          <Toggle label="Take the fee from the amount" detail="The address receives a little less, and the wallet pays nothing on top." checked={feeFromAmount} onChange={(v) => swap.setDraft(`${key}.fee`, v ? '1' : '')} />
        )}
        <button className="btn primary swap-wide swap-gap" disabled={!address.trim() || (!all && !bsxAmount(amount))} onClick={review}>
          Review withdrawal
        </button>
        <p className="note swap-gap">Next: a last look, then {next}.</p>
      </main>
    </div>
  );
}

// --------------------------------------------------------------------------------------------------- Confirm

/** What stands between the person and the node on the confirm screen, in words. */
function useTwoFactorWords(): string {
  const app = useApp();
  if (isServer) return app.settings.twoFactor ? 'your two-factor code' : 'one more tap';
  return app.settings.twoFactor ? 'your two-factor code and Face ID' : 'Face ID';
}

/**
 * The last look before coins move, or before an offer that can commit them goes on the order book: what, how
 * much, where to. One button, behind the code and Face ID.
 */
function ConfirmScreen({ what, onBack }: { what: SwapSpend; onBack: () => void }) {
  const app = useApp();
  const swap = app.swap;
  const s = swap.state;
  const needCode = app.settings.twoFactor;
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offer, setOffer] = useState<BsxOffer | null>(null);
  const bidOffer = what.kind === 'bid' ? what.offerId : null;
  useEffect(() => {
    if (!bidOffer) return;
    let alive = true;
    swap.offer(bidOffer).then(
      (o) => alive && setOffer(o),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [swap, bidOffer]);

  const planned = s.planned;
  const stale = what.kind === 'plan' && (!planned || !swap.planFresh());
  const rows: [string, string][] = [];
  let title = 'Confirm';
  let back = 'Back';
  let warning: string | null = null;
  if (what.kind === 'bid') {
    const get = offer ? (swap.coin(offer.coinFrom)?.shown ?? offer.coinFrom) : '';
    const pay = offer ? (swap.coin(offer.coinTo)?.shown ?? offer.coinTo) : '';
    title = 'Confirm your bid';
    back = 'Offer';
    rows.push(['You receive', `${what.amount} ${get}`]);
    if (offer) {
      const cost = about(what.amount, offer.rate);
      if (cost) rows.push(['You pay about', `${cost} ${pay}`]);
      rows.push(['Rate', `${bsxTrim(offer.rate)} ${pay}`]);
    }
  } else if (what.kind === 'plan') {
    title = 'Confirm your buy';
    back = 'Plan';
    if (planned) {
      const get = swap.coin(planned.pair.receive)?.shown ?? '';
      const pay = swap.coin(planned.pair.pay)?.shown ?? '';
      rows.push(['You receive', `${bsxTrim(planned.plan.netReceive || planned.plan.totalReceive)} ${get}`]);
      rows.push(['You pay', `${bsxTrim(planned.plan.totalSpend)} ${pay}`]);
      rows.push(['Offers', String(planned.plan.legs.length)]);
    }
  } else if (what.kind === 'offer') {
    const t = what.terms;
    const send = swap.coin(t.send)?.shown ?? '';
    const get = swap.coin(t.get)?.shown ?? '';
    const amount = bsxAmount(t.amount) ?? '';
    const each = t.mode !== 'one_time';
    title = 'Confirm your offer';
    back = 'Terms';
    rows.push([each ? 'Each swap sends' : 'You send', `${amount} ${send}`]);
    rows.push([each ? 'Each swap gets' : 'You get', `${swap.offerGets(t) ?? ''} ${get}`]);
    rows.push(['Rate', `${bsxAmount(t.rate) ?? ''} ${get}`]);
    rows.push(['Smallest bid', bsxAmount(t.minBid) ? `${bsxAmount(t.minBid)} ${send}` : 'Automatic']);
    rows.push(['Filled', filledWords(t.mode, bsxAmount(t.total), send)]);
    if (t.mode === 'standing' && bsxAmount(t.reserve)) rows.push(['Wallet keeps', `${bsxAmount(t.reserve)} ${send}`]);
    rows.push(['Stays up for', hoursWords(t.hours)]);
    rows.push(['Bids', t.auto ? 'Accepted automatically' : 'You accept each one']);
    warning = t.auto
      ? `Once it is posted, anyone on the network can bid. With bids accepted automatically, a matching bid locks your ${amount} ${send} into a swap without asking you again.`
      : 'Once it is posted, anyone on the network can bid. Each bid then waits for you to accept it, under Activity.';
  } else {
    const shown = swap.coin(what.ticker)?.shown ?? bsxShownTicker(what.ticker);
    title = `Confirm sending ${shown}`;
    back = 'Withdraw';
    rows.push(['Amount', what.all ? `Everything in the ${shown} wallet` : `${what.amount} ${shown}`]);
    rows.push(['To', what.address]);
    if (!what.all) rows.push(['Fee', what.feeFromAmount ? 'Taken from the amount' : 'Paid on top']);
    warning =
      what.ticker === 'BTC' || what.ticker === 'BTCB2'
        ? `Check that this is a ${shown} address. XBT and BTC addresses look the same, and coins sent to the other chain’s address can be hard or impossible to get back.`
        : `Check the address against where it came from. A withdrawal can’t be taken back.`;
  }

  const confirm = async () => {
    setBusy(true);
    setError(null);
    const c = needCode ? code : undefined;
    try {
      if (what.kind === 'bid') {
        const out = await swap.placeBid({ offerId: what.offerId, amount: what.amount, code: c });
        swap.setDraft(`bid.${what.offerId}`, '');
        swap.finish('activity', out.kind === 'done' ? 'Bid placed. Its steps show here as they happen.' : '');
      } else if (what.kind === 'plan') {
        const out = await swap.placePlan(c);
        swap.setDraft('buy.amount', '');
        let said = '';
        if (out.kind === 'done') {
          const ok = out.result.placed.length;
          const bad = out.result.failed;
          said = bad.length === 0 ? `${ok} ${ok === 1 ? 'bid' : 'bids'} placed.` : `${ok} of ${ok + bad.length} bids placed. The rest didn’t go through: ${bad[0].error}`;
        }
        swap.finish('activity', said);
      } else if (what.kind === 'offer') {
        const out = await swap.postOffer({ ...what.terms, code: c });
        swap.finish('offer', out.kind === 'done' ? 'Offer posted. It is on the order book now, under Your offers.' : '');
      } else {
        const out = await swap.withdraw({ ...what, code: c });
        for (const f of ['address', 'amount', 'all', 'fee']) swap.setDraft(`withdraw.${what.ticker}.${f}`, '');
        swap.finish('wallets', out.kind === 'done' ? `Sent. Transaction ${out.result.slice(0, 12)}…` : '');
      }
    } catch (e) {
      if ((e as Error).message !== 'Cancelled') setError(swapError(e));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  // An offer's last look names a few things in words; those read as words, and figures keep the mono face
  const face = (k: string, v: string) => (k === 'To' ? 'mono wrap' : what.kind !== 'offer' || isFigure(v) ? 'mono' : undefined);
  const posts = what.kind === 'offer';
  return (
    <div className="screen">
      <SwapBand back={back} onBack={onBack} title={title} sub={what.kind === 'plan' || posts ? 'Step 3 of 3' : ' '} />
      <main className="body">
        {stale ? (
          <>
            <div className="banner">This plan is more than a minute old, and offers come and go. Go back and it is planned again.</div>
            <button className="btn primary swap-wide" onClick={onBack}>
              Back to the plan
            </button>
          </>
        ) : (
          <>
            <dl className="facts swap-facts">
              {rows.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd className={face(k, v)}>{v}</dd>
                </div>
              ))}
            </dl>
            {warning && <div className="banner">{warning}</div>}
            {needCode && <SecondFactorField value={code} onChange={setCode} id="swap-otp" />}
            {error && <div className="banner error">{error}</div>}
            {s.spendingOff && (
              <div className="banner">Swap spending is off for Crossbill on your Start9, so this can’t be sent from here yet. In StartOS, open Crossbill, then Actions, and turn on Swap spending. Then come back to this screen.</div>
            )}
            <button className="btn primary swap-wide" disabled={busy || s.spendingOff || (needCode && !codeReady(code))} onClick={() => void confirm()}>
              {busy ? 'Sending to your BasicSwap' : posts ? (needCode || isServer ? 'Post offer' : 'Post offer with Face ID') : needCode || isServer ? 'Confirm' : 'Confirm with Face ID'}
            </button>
            <p className="note swap-gap" style={{ textAlign: 'center' }}>
              {isServer ? (needCode ? 'After the code, your BasicSwap ' : 'Your BasicSwap ') : needCode ? 'After the code, Face ID confirms it’s you. Then your BasicSwap ' : 'Face ID confirms it’s you. Then your BasicSwap '}
              {posts ? 'posts the offer.' : 'does the rest.'}
            </p>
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
        {isServer
          ? 'This password can do everything on your BasicSwap, including withdrawals. It stays on your Crossbill server, which passes on only what Swap on DEX asks, and bids and withdrawals only while Swap spending is on in Crossbill’s actions on StartOS.'
          : 'This password can do everything on your BasicSwap, including withdrawals. It stays in this iPhone’s Keychain and is sent only to the address above, through Tor.'}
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
      <p className="note">
        Crossbill keeps BasicSwap’s website password {isServer ? 'on this server' : 'in this iPhone’s Keychain'}. BasicSwap keeps no list of paired apps, so to cut this {isServer ? 'server' : 'iPhone'} off, change that password in
        StartOS: BasicSwap, Actions, Rotate website password.
      </p>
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
