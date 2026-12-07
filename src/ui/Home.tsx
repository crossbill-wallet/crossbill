import { useEffect, useRef, useState } from 'react';
import { isOptedIn } from '../core/replay';
import { formatAmount, unitLabel } from '../core/units';
import { formatPrice, formatUsd } from '../core/price';
import { coinbaseMaturityAt } from '../core/network';
import { SKINS } from '../app/look';
import type { WalletRuntime } from '../app/model';
import { Address, Amount, Chevron, Sheet, Snowflake, shortAddress, useApp, useMoney, useNav, Field } from './kit';

type Tab = 'activity' | 'coins' | 'mined' | 'addresses';

const TAB_NAMES: Record<Tab, string> = { activity: 'Activity', coins: 'Coins', mined: 'Mined', addresses: 'Addresses' };

/** About how long until a mined coin is spendable: ten minutes a block. */
function untilMature(blocks: number): string {
  if (blocks <= 0) return 'spendable at the next block';
  const hours = (blocks * 10) / 60;
  if (hours < 1) return `spendable in about ${blocks * 10} minutes`;
  if (hours < 48) return `spendable in about ${Math.round(hours)} hour${Math.round(hours) === 1 ? '' : 's'}`;
  return `spendable in about ${Math.round(hours / 24)} days`;
}

/** The list last looked at, so coming back from a transaction or a send lands on the same one. */
let lastTab: Tab = 'activity';

export function Home() {
  const app = useApp();
  const nav = useNav();
  const w = app.active!;
  const [chosen, setTabState] = useState<Tab>(lastTab);
  const setTab = (t: Tab) => {
    lastTab = t;
    setTabState(t);
  };
  const [switcher, setSwitcher] = useState(false);
  const snap = w.snapshot;
  // Mined shows only while the wallet has coins still maturing. When the last one matures it goes, and Coins shows
  const hasMined = (snap?.utxos ?? []).some((u) => u.immature);
  const tabs: Tab[] = hasMined ? ['activity', 'coins', 'mined', 'addresses'] : ['activity', 'coins', 'addresses'];
  const tab: Tab = chosen === 'mined' && !hasMined ? 'coins' : chosen;
  const mined = tab === 'mined';
  const unit = app.settings.unit;
  const on = isOptedIn(app.replayDecision());
  // Dollars or coins, here and in the lists below; the price stays under a minute old while dollars show
  const money = useMoney();
  const usd = money.usd;
  const ticker = money.ticker;

  const bal = snap?.balance ?? { confirmed: 0, unconfirmed: 0, immature: 0 };
  // On Mined, the balance and the lines under it count the maturing coins alone, which can't be spent yet
  const shown = mined ? bal.immature : bal.confirmed;
  const sub: string[] = [];
  if (usd) {
    if (ticker) sub.push(`At ${formatPrice(ticker.last)} per XBT${app.settings.network !== 'mainnet' ? ', the mainnet price' : ''}`);
    else sub.push(app.price.loading ? 'Getting the XBT price' : app.price.error ? 'Price unavailable, see Market. Tap to show coins' : 'Getting the XBT price');
    if (!mined && ticker && bal.unconfirmed) sub.push(`${bal.unconfirmed > 0 ? '+' : '-'}${formatUsd(Math.abs(bal.unconfirmed), ticker.last)} unconfirmed`);
  } else if (!mined) {
    if (bal.unconfirmed) sub.push(`${formatAmount(bal.unconfirmed, unit, { sign: true })} ${unitLabel(unit)} unconfirmed`);
    if (bal.immature) sub.push(`${formatAmount(bal.immature, unit)} ${unitLabel(unit)} mined, still maturing`);
  }
  if (mined) sub.unshift('Mined, still maturing');
  const fresh = app.newSkin ? SKINS.find((s) => s.id === app.newSkin) : undefined;

  return (
    <div className="screen">
      <section className="band">
        <div className="top flip">
          <BlockHeight />
          <button className="wallet-name" onClick={() => setSwitcher(true)} aria-haspopup="dialog">
            <span className="name">{w.config.name}</span>
            <Chevron dir="down" />
          </button>
        </div>
        <StatusBanner />
        <button
          className={`balance${usd ? ' usd' : ''}`}
          onClick={money.toggle}
          aria-label={`${mined ? 'Mined coins still maturing' : 'Balance'} in ${usd ? 'US dollars. Tap to show it in coins' : `${unitLabel(unit)}${app.settings.prices ? '. Tap to show it in US dollars' : ''}`}`}
        >
          {usd ? (ticker ? formatUsd(shown, ticker.last) : '$ ...') : formatAmount(shown, unit)}
          <small>{usd ? 'USD' : unitLabel(unit)}</small>
        </button>
        <div className="sub">{sub.join(', ') || (snap ? ' ' : 'Not synced yet')}</div>
        <div className="sub replay-line">
          <span className={`glint ${app.node ? (on ? 'on' : 'warn') : ''}`} />
          <span className="clip">{app.node ? (on ? 'Sends are replay protected' : 'Sends are not replay protected') : 'Replay status shows once connected'}</span>
        </div>
        <div className="actions">
          <button onClick={() => nav.push({ name: 'receive' })}>Receive</button>
          <button onClick={() => nav.push({ name: 'send' })}>Send</button>
        </div>
      </section>

      {fresh && (
        <div className="unlock-banner" data-skin={fresh.id}>
          <span className="swatch" aria-hidden />
          <span className="text">
            <strong>{fresh.name} skin opened.</strong> Try it in Settings, Appearance and widgets.
          </span>
          <button
            className="btn small secondary"
            onClick={() => {
              app.dismissNewSkin();
              nav.push({ name: 'appearance' });
            }}
          >
            Look
          </button>
          <button className="close" aria-label="Dismiss" onClick={() => app.dismissNewSkin()}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
              <path d="M2 2l10 10M12 2 2 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      )}

      <nav className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {TAB_NAMES[t]}
          </button>
        ))}
      </nav>

      {app.node && app.sendBlocker() && (
        <div style={{ padding: '14px var(--pad) 0' }}>
          <div className="banner">{app.sendBlocker()}</div>
        </div>
      )}

      {tab === 'activity' && <Activity w={w} />}
      {tab === 'coins' && <Coins w={w} />}
      {tab === 'mined' && <Coins w={w} mined />}
      {tab === 'addresses' && <Addresses w={w} />}

      {switcher && (
        <Sheet title="Wallets" onClose={() => setSwitcher(false)}>
          {app.networkWallets().map((x) => (
            <button
              key={x.config.id}
              className="choice"
              role="radio"
              aria-checked={x.config.id === w.config.id}
              onClick={() => {
                app.selectWallet(x.config.id);
                setSwitcher(false);
              }}
            >
              <span className="dot" />
              <span>
                <span className="what">{x.config.name}</span>
                <div className="why">
                  <Amount sats={(x.snapshot?.balance.confirmed ?? 0) + (x.snapshot?.balance.unconfirmed ?? 0)} unit={unit} />
                </div>
              </span>
            </button>
          ))}
          <button
            className="btn secondary"
            style={{ width: '100%', marginTop: 6 }}
            onClick={() => {
              setSwitcher(false);
              nav.push({ name: 'add-wallet' });
            }}
          >
            Add a wallet
          </button>
        </Sheet>
      )}
    </div>
  );
}

/** The node's current block, and nothing else. Tapping it checks for new blocks now. */
function BlockHeight() {
  const app = useApp();
  const h = app.node?.blocks;
  return (
    <button className="blockh" onClick={() => void app.refresh()} aria-label={h != null ? `Block ${h.toLocaleString('en-US')}. Check for new blocks` : 'Check for new blocks'}>
      {h != null ? `Block ${h.toLocaleString('en-US')}` : ''}
    </button>
  );
}

type Status = { kind: 'busy' | 'error'; message: string; progress?: number };

function statusOf(app: ReturnType<typeof useApp>): Status | null {
  const c = app.conn;
  if (c.phase === 'error') return { kind: 'error', message: c.message ?? 'Can’t reach your node' };
  if (c.phase === 'tor' || c.phase === 'connecting' || c.phase === 'syncing' || c.phase === 'importing') {
    return { kind: 'busy', message: c.message ?? 'Connecting', progress: c.progress };
  }
  return null;
}

/**
 * Connection and sync progress, in a slot of fixed height under the wallet name, so nothing below it moves.
 * Routine work that finishes within a moment never shows, and once shown the banner stays long enough to read.
 */
function StatusBanner() {
  const app = useApp();
  const raw = statusOf(app);
  const key = raw ? `${raw.kind}|${raw.message}|${raw.progress ?? ''}` : '';
  const [shown, setShown] = useState<Status | null>(null);
  const [visible, setVisible] = useState(false);
  const [details, setDetails] = useState(false);
  const shownAt = useRef(0);
  // When the current stretch of work began, so progress updates don't keep pushing the banner back
  const busySince = useRef<number | null>(null);

  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      if (!visible) shownAt.current = Date.now();
      setShown(raw);
      setVisible(true);
    };
    if (raw) {
      if (busySince.current == null) busySince.current = Date.now();
      const wait = raw.kind === 'error' || visible ? 0 : Math.max(0, 700 - (Date.now() - busySince.current));
      if (wait === 0) show();
      else t = setTimeout(show, wait);
    } else {
      busySince.current = null;
      if (visible) t = setTimeout(() => setVisible(false), Math.max(0, 900 - (Date.now() - shownAt.current)));
    }
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const s = shown;
  return (
    <div className="status-slot" role="status" aria-live="polite">
      {s && (
        <button
          className={`status ${s.kind}${visible ? ' on' : ''}`}
          tabIndex={visible ? 0 : -1}
          aria-hidden={!visible}
          onClick={() => (s.kind === 'error' ? setDetails(true) : undefined)}
        >
          {s.kind === 'error' ? <span className="mark" /> : <span className="spinner" />}
          <span className="msg">{s.kind === 'error' ? 'Can’t reach your node' : s.message}</span>
          {s.kind === 'error' ? <span className="aside">Details</span> : s.progress != null ? <span className="aside">{s.progress}%</span> : null}
          {s.kind === 'busy' && s.progress != null && (
            <span className="bar">
              <span style={{ width: `${s.progress}%` }} />
            </span>
          )}
        </button>
      )}
      {details && s?.kind === 'error' && (
        <Sheet title="Can’t reach your node" onClose={() => setDetails(false)}>
          <p style={{ marginTop: 0, overflowWrap: 'anywhere' }}>{app.conn.phase === 'error' ? app.conn.message : s.message}</p>
          <p className="note">Your balance and history are from the last time the app reached your node. Sending waits until it answers again.</p>
          <button
            className="btn primary"
            onClick={() => {
              setDetails(false);
              void app.connect();
            }}
          >
            Try again
          </button>
        </Sheet>
      )}
    </div>
  );
}

/** How many transactions Activity shows at first, and how many more each Load more adds. */
const ACTIVITY_PAGE = 10;

function Activity({ w }: { w: WalletRuntime }) {
  const app = useApp();
  const nav = useNav();
  const money = useMoney();
  const [shown, setShown] = useState(ACTIVITY_PAGE);
  useEffect(() => setShown(ACTIVITY_PAGE), [w.config.id]);
  const txs = w.snapshot?.txs ?? [];
  if (!txs.length) {
    return (
      <div className="empty">
        <strong>No transactions yet</strong>
        {w.snapshot ? 'Receive to an address of this wallet and it shows up here once your node sees it.' : 'Connecting to your node to read this wallet’s history.'}
      </div>
    );
  }
  return (
    <>
    <ul className="list">
      {txs.slice(0, shown).map((t) => {
        const label = app.txLabel(w, t);
        // No date: only whether it has settled, until six confirmations
        const status = t.confirmations === 0 ? 'Unconfirmed' : t.confirmations < 6 ? `${t.confirmations} confirmation${t.confirmations > 1 ? 's' : ''}` : '';
        const raisable = t.confirmations === 0 && t.replaceable && t.allInputsMine && !t.outputs.some((o) => o.spentBy);
        return (
          <li key={t.txid}>
            <button className="row" onClick={() => nav.push({ name: 'tx', txid: t.txid })}>
              <div className="main">
                <div className="title">{label ?? (t.coinbase ? 'Mined' : t.net >= 0 ? 'Received' : 'Sent')}</div>
                {status && (
                  <div className="meta">
                    {status}
                    {raisable ? ', fee can be raised' : ''}
                  </div>
                )}
              </div>
              <div className={`amt ${t.net < 0 ? 'out' : 'in'}`}>{money.text(t.net, { sign: true })}</div>
            </button>
          </li>
        );
      })}
    </ul>
    {txs.length > shown && (
      <div className="load-more">
        <button className="btn secondary" onClick={() => setShown(shown + ACTIVITY_PAGE)}>
          Load more transactions
        </button>
      </div>
    )}
    </>
  );
}

/**
 * The wallet's coins, one per output. Coins lists what's live; Mined lists coinbase rewards still maturing, nearest
 * to spendable first, which don't count toward the balance until they are.
 */
function Coins({ w, mined = false }: { w: WalletRuntime; mined?: boolean }) {
  const app = useApp();
  const nav = useNav();
  const [open, setOpen] = useState<string | null>(null);
  const money = useMoney();
  const net = app.net;
  const left = (c: { height: number | null; confirmations: number }) => coinbaseMaturityAt(net, c.height) - c.confirmations;
  const coins = app
    .coins(w)
    .filter((c) => c.immature === mined)
    .sort((a, b) => (mined ? left(a) - left(b) : 0) || b.value - a.value);
  const activation = net.blake2bHeight;
  if (!coins.length) {
    return mined ? (
      <div className="empty">
        <strong>Nothing maturing</strong>
        Mining rewards wait here until the network lets them be spent, then move to Coins.
      </div>
    ) : (
      <div className="empty">
        <strong>No coins</strong>
        Coins this wallet can spend are listed here, one per output.
      </div>
    );
  }
  const sel = coins.find((c) => `${c.txid}:${c.vout}` === open);
  return (
    <>
      <ul className="list">
        {coins.map((c) => {
          const preFork = activation != null && c.height != null && c.height < activation;
          return (
            <li key={`${c.txid}:${c.vout}`}>
              <button className={`row${c.frozen ? ' frozen' : ''}`} onClick={() => setOpen(`${c.txid}:${c.vout}`)}>
                <div className="main">
                  <div className="title with-pills">
                    <span className="clip">{c.label ?? shortAddress(c.address)}</span>
                    {c.frozen && (
                      <span className="pill ice">
                        <Snowflake /> Frozen
                      </span>
                    )}
                    {c.immature && <span className="pill">Maturing</span>}
                    {preFork && <span className="pill ember">Pre-fork</span>}
                  </div>
                  <div className="meta">
                    {c.height == null
                      ? 'Unconfirmed'
                      : mined
                        ? `${c.confirmations.toLocaleString('en-US')} of ${coinbaseMaturityAt(net, c.height).toLocaleString('en-US')} confirmations, ${untilMature(left(c))}`
                        : `${c.confirmations.toLocaleString('en-US')} confirmation${c.confirmations === 1 ? '' : 's'}`}
                  </div>
                </div>
                <div className="amt">{money.text(c.value)}</div>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="note" style={{ padding: '14px var(--pad)' }}>
        {mined
          ? 'Mining rewards can be spent once they have enough confirmations. Until then they are left out of your balance and of sends, and the total above counts them alone. Each moves to Coins when it matures.'
          : 'Pre-fork coins also exist on the SHA256d chain until you spend them with a replay-protected signature. Sending them to yourself separates them.'}
      </p>
      {sel && <CoinSheet w={w} coin={sel} onClose={() => setOpen(null)} onSpend={() => nav.push({ name: 'send', coins: [`${sel.txid}:${sel.vout}`] })} />}
    </>
  );
}

function CoinSheet({ w, coin, onClose, onSpend }: { w: WalletRuntime; coin: ReturnType<ReturnType<typeof useApp>['coins']>[number]; onClose: () => void; onSpend: () => void }) {
  const app = useApp();
  const nav = useNav();
  const ref = `${coin.txid}:${coin.vout}`;
  const [label, setLabel] = useState(w.labels.get('output', ref) ?? '');
  return (
    <Sheet title="Coin" onClose={onClose}>
      <div className="big-amount">
        <Amount sats={coin.value} unit={app.settings.unit} />
      </div>
      {coin.immature && coin.height != null && (
        <p className="note" style={{ textAlign: 'center' }}>
          Mined, still maturing: {coin.confirmations.toLocaleString('en-US')} of {coinbaseMaturityAt(app.net, coin.height).toLocaleString('en-US')} confirmations,{' '}
          {untilMature(coinbaseMaturityAt(app.net, coin.height) - coin.confirmations)}.
        </p>
      )}
      {coin.frozen && (
        <div className="ice-note">
          <Snowflake size={16} /> Frozen. Sends leave this coin alone until you unfreeze it.
        </div>
      )}
      <div style={{ margin: '10px 0 16px' }}>
        <Address value={coin.address} size="sm" />
      </div>
      <Field label="Label" htmlFor="coin-label">
        <input id="coin-label" className="input" value={label} onChange={(e) => setLabel(e.target.value)} onBlur={() => void app.setLabel(w, 'output', ref, label)} placeholder="What this coin is" />
      </Field>
      <div style={{ display: 'grid', gap: 10 }}>
        <button className="btn primary" disabled={coin.frozen || coin.immature} onClick={onSpend}>
          Spend this coin
        </button>
        <button className="btn secondary" onClick={() => void app.setFrozen(w, coin.txid, coin.vout, !coin.frozen)}>
          {coin.frozen ? 'Unfreeze' : 'Freeze so it is never spent'}
        </button>
        <button
          className="btn quiet"
          onClick={() => {
            onClose();
            nav.push({ name: 'tx', txid: coin.txid });
          }}
        >
          View the transaction that created it
        </button>
      </div>
    </Sheet>
  );
}

function Addresses({ w }: { w: WalletRuntime }) {
  const app = useApp();
  const money = useMoney();
  const [chain, setChain] = useState<0 | 1>(0);
  const [open, setOpen] = useState<number | null>(null);
  const used = w.snapshot?.highestUsed[chain] ?? -1;
  const count = used + 1 + (chain === 0 ? w.config.gapLimit : 1);
  const received = new Map<string, number>();
  for (const t of w.snapshot?.txs ?? []) for (const o of t.outputs) if (o.mine?.chain === chain && o.address) received.set(o.address, (received.get(o.address) ?? 0) + o.value);
  const rows = Array.from({ length: count }, (_, i) => i);
  const sel = open != null ? app.addressAt(w, chain, open) : null;
  return (
    <>
      <div style={{ padding: '14px var(--pad) 6px' }}>
        <div className="segmented" role="group" aria-label="Address list">
          <button aria-pressed={chain === 0} onClick={() => setChain(0)}>
            Receive
          </button>
          <button aria-pressed={chain === 1} onClick={() => setChain(1)}>
            Change
          </button>
        </div>
      </div>
      <ul className="list">
        {rows.map((i) => {
          const a = app.addressAt(w, chain, i);
          const got = received.get(a);
          const label = w.labels.get('addr', a);
          return (
            <li key={i}>
              <button className="row" onClick={() => setOpen(i)}>
                <div className="main">
                  <div className="title" style={{ fontFamily: 'var(--mono)', fontWeight: 400, fontSize: 'var(--t-sm)' }}>
                    {shortAddress(a)}
                  </div>
                  <div className="meta">
                    {chain === 0 ? 'm/0/' : 'm/1/'}
                    {i}
                    {label ? `, ${label}` : ''}
                    {got == null ? ', unused' : ''}
                  </div>
                </div>
                {got != null && <div className="amt">{money.text(got)}</div>}
              </button>
            </li>
          );
        })}
      </ul>
      {sel != null && open != null && <AddressSheet w={w} address={sel} path={`m/${chain}/${open}`} onClose={() => setOpen(null)} />}
    </>
  );
}

function AddressSheet({ w, address, path, onClose }: { w: WalletRuntime; address: string; path: string; onClose: () => void }) {
  const app = useApp();
  const [label, setLabel] = useState(w.labels.get('addr', address) ?? '');
  const [copied, setCopied] = useState(false);
  return (
    <Sheet title={path} onClose={onClose}>
      <div style={{ marginBottom: 16 }}>
        <Address value={address} />
      </div>
      <Field label="Label" htmlFor="addr-label">
        <input id="addr-label" className="input" value={label} onChange={(e) => setLabel(e.target.value)} onBlur={() => void app.setLabel(w, 'addr', address, label)} placeholder="Who or what this address is for" />
      </Field>
      <button
        className="btn secondary"
        style={{ width: '100%' }}
        onClick={async () => {
          setCopied(await navigator.clipboard.writeText(address).then(() => true, () => false));
        }}
      >
        {copied ? 'Copied' : 'Copy address'}
      </button>
    </Sheet>
  );
}
