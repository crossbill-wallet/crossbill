import { useEffect, useState } from 'react';
import { formatHashrate, formatUptime, HOT_CHIP_C, type Miner, type MinerAction } from '../core/kdbox';
import { miningError } from '../app/mining';
import { ShrikeNative } from '../app/native';
import { isServer } from '../app/target';
import { Chevron, Field, Screen, Sheet, openLink, useApp, useNav } from './kit';

const DASHBOARD_URL = 'https://github.com/crossbill-wallet/kdbox-dashboard';

const STATE_LABEL: Record<string, string> = { mining: 'Mining', fault: 'Safety stop', stopped: 'Stopped', offline: 'Offline', idle: 'Not mining', pending: 'Checking' };

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

function pillClass(state: string): string {
  return state === 'mining' ? 'pill eye' : state === 'fault' || state === 'offline' ? 'pill ember' : 'pill';
}

/** The Mining tab: the person's KD Box miners, through their own KD Box Dashboard. */
export function MiningTab() {
  const app = useApp();
  const nav = useNav();
  const mining = app.mining;
  const s = mining.state;
  const [open, setOpen] = useState<string | null>(null);
  const [, tick] = useState(0);

  useEffect(() => {
    if (!mining.paired) return;
    void mining.refresh();
    // The dashboard reads the miners every ten seconds; fifteen here is plenty, and only while on screen
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void mining.refresh();
    }, 15_000);
    const clock = setInterval(() => tick((x) => x + 1), 5_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void mining.refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      clearInterval(clock);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [mining, mining.paired]);

  if (!mining.paired) {
    return (
      <Screen title="Mining" back={false}>
        <p style={{ marginTop: 0 }}>
          See your Goldshell KD Box miners here, converted to mine XBT, with their hashrate, temperatures and safety stops, and stop or resume them. Crossbill reads them through your own KD Box Dashboard
          {isServer ? ', on this Start9 or through Tor' : ', through Tor, from anywhere'}. The dashboard keeps the miners’ passwords; this {isServer ? 'server' : 'iPhone'} gets a key to it, which you can remove
          there at any time.
        </p>
        <button className="btn primary" onClick={() => nav.push({ name: 'mining-pair' })}>
          Pair with your dashboard
        </button>
        <p className="note" style={{ marginTop: 18 }}>
          No dashboard yet? Install <strong>KD Box Dashboard</strong> from the Crossbill registry on your Start9 (0.2.0 or later), add your miners in it, then choose <strong>Pair Crossbill</strong> there.
        </p>
        <button className="row setting" onClick={() => void openLink(DASHBOARD_URL)}>
          <div className="main">
            <div className="title">About the KD Box Dashboard</div>
            <div className="meta">What it shows, what it runs on a miner, and how to set it up</div>
          </div>
          <span className="go" aria-hidden>
            <Chevron dir="right" />
          </span>
        </button>
      </Screen>
    );
  }

  const st = s.status;
  const sum = st?.summary;
  const [rate, unit] = formatHashrate(sum ? sum.hashrateGhs : null);
  const trouble = sum ? sum.fault.length + sum.offline.length + sum.idle.length : 0;
  const where = isServer ? '' : (s.link?.last ?? '').includes('.onion') ? 'Through Tor' : '';
  const sub: string[] = [];
  if (sum) {
    sub.push(`${sum.mining} of ${sum.miners} mining`);
    if (sum.stopped.length) sub.push(`${sum.stopped.length} stopped`);
    if (trouble) sub.push(`${trouble} need${trouble === 1 ? 's' : ''} a look`);
  }
  const hot = sum?.hottestC ?? null;
  const sel = open ? st?.miners.find((m) => m.id === open) ?? null : null;

  return (
    <div className="screen">
      <section className="band">
        <div className="top">
          <button className="wallet-name" onClick={() => nav.push({ name: 'mining-settings' })} aria-label="KD Box Dashboard. Mining settings">
            <span className="name">KD Box Dashboard</span>
            <Chevron dir="right" />
          </button>
          <button className="blockh" onClick={() => void mining.refresh()} aria-label="Read the miners now">
            {s.loading ? 'Checking' : where}
          </button>
        </div>
        <div className="status-slot" role="status" aria-live="polite">
          {s.loading && !st && (
            <div className="status busy on">
              <span className="spinner" />
              <span className="msg">Reaching your dashboard</span>
            </div>
          )}
        </div>
        <div className="balance" aria-label={sum ? `Total hashrate ${rate} ${unit}` : 'Total hashrate not read yet'}>
          {sum ? rate : '...'}
          <small>{sum ? unit : 'TH/s'}</small>
        </div>
        <div className="sub">{sum ? `Total hashrate, ${sub.join(', ')}` : s.error ? 'Not read yet' : ' '}</div>
        <div className="sub replay-line">
          <span className={`glint ${sum ? (trouble || (hot != null && hot >= HOT_CHIP_C) ? 'warn' : 'on') : ''}`} />
          <span className="clip">
            {hot != null ? `Hottest chip ${Math.round(hot)} C on ${sum!.hottestMiner}` : sum ? 'No temperature read yet' : ' '}
            {s.updatedAt ? `, ${ago(s.updatedAt)}` : ''}
          </span>
        </div>
      </section>

      <main className="body">
        {s.needsPairing ? (
          <div className="banner error">
            {s.needsPairing}{' '}
            <button className="btn link" onClick={() => nav.push({ name: 'mining-pair' })}>
              Pair again
            </button>
          </div>
        ) : (
          s.error && <div className="banner error">{st ? `Showing the last reading. ${s.error}` : s.error}</div>
        )}
        {st?.demo && <div className="banner">The dashboard is running in demo mode: these miners are made up.</div>}
        {st && st.miners.length === 0 && (
          <div className="empty">
            <strong>No miners yet</strong>
            Add your KD Boxes in the dashboard, by their IP address and SSH password. They show here within a few seconds.
          </div>
        )}
        {st && st.miners.length > 0 && (
          <ul className="list flush">
            {st.miners.map((m) => (
              <MinerRow key={m.id} m={m} onOpen={() => setOpen(m.id)} />
            ))}
          </ul>
        )}
        <p className="note" style={{ marginTop: 18 }}>
          Each miner’s own watchdog stops it when it overheats; this tab shows what that watchdog reports. Check fans and airflow in person before clearing a safety stop.
        </p>
      </main>
      {sel && <MinerSheet m={sel} onClose={() => setOpen(null)} />}
    </div>
  );
}

function MinerRow({ m, onOpen }: { m: Miner; onOpen: () => void }) {
  const s = m.status;
  const [rate, unit] = formatHashrate(s.state === 'mining' ? s.hashNow : null);
  const tmax = s.temps.length ? Math.max(...s.temps) : null;
  const meta =
    s.state === 'offline'
      ? s.error || 'No answer'
      : s.state === 'fault'
        ? `Safety stop: ${s.fault}`
        : s.state === 'pending'
          ? 'Being read'
          : [tmax != null ? `${Math.round(tmax)} C` : null, s.state === 'mining' ? `up ${formatUptime(s.elapsed)}` : null, m.host].filter(Boolean).join(', ');
  return (
    <li>
      <button className="row" onClick={onOpen}>
        <div className="main">
          <div className="title with-pills">
            <span className="clip">{m.name}</span>
            <span className={pillClass(s.state)}>{STATE_LABEL[s.state] ?? s.state}</span>
          </div>
          <div className={`meta${s.state === 'fault' || s.state === 'offline' || (tmax != null && tmax >= HOT_CHIP_C) ? ' hot' : ''}`}>{meta}</div>
        </div>
        <div className="amt">{s.state === 'mining' ? `${rate} ${unit}` : ''}</div>
      </button>
    </li>
  );
}

const ACTION_WORDS: Record<MinerAction, { button: string; ask: string; done: string }> = {
  stop: { button: 'Stop mining', ask: 'Stop mining on this box? It keeps running, idle, until you resume it.', done: 'Stopping' },
  resume: { button: 'Resume mining', ask: '', done: 'Resuming' },
  clear: {
    button: 'Clear safety stop and restart',
    ask: 'Clear the safety stop and restart? Do this only after checking the box’s fans and airflow in person.',
    done: 'Restarting',
  },
};

function MinerSheet({ m, onClose }: { m: Miner; onClose: () => void }) {
  const app = useApp();
  const s = m.status;
  const [asking, setAsking] = useState<MinerAction | null>(null);
  const [busy, setBusy] = useState<MinerAction | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rate, unit] = formatHashrate(s.hashNow);
  const [avg, avgUnit] = formatHashrate(s.hashAvg);
  const shares = (s.accepted ?? 0) + (s.rejected ?? 0);
  const tmax = s.temps.length ? Math.max(...s.temps) : null;

  const run = async (action: MinerAction) => {
    setAsking(null);
    setBusy(action);
    setError(null);
    setNote(null);
    try {
      await app.mining.act(m.id, action);
      setNote(`${ACTION_WORDS[action].done}. The box answers within a minute; a resumed box takes about two minutes to start hashing.`);
    } catch (e) {
      setError(miningError(e));
    } finally {
      setBusy(null);
    }
  };

  const actions: MinerAction[] = s.state === 'mining' || s.state === 'idle' ? ['stop'] : s.state === 'stopped' ? ['resume'] : s.state === 'fault' ? ['clear'] : [];

  return (
    <Sheet title={m.name} onClose={onClose}>
      <div className="big-amount">
        {s.state === 'mining' ? (
          <>
            {rate} <small>{unit}</small>
          </>
        ) : (
          STATE_LABEL[s.state] ?? s.state
        )}
      </div>
      {s.state === 'fault' && <div className="banner error">Safety stop: {s.fault}. Check the fans and airflow before restarting.</div>}
      {s.state === 'offline' && <div className="banner error">{s.error || 'The dashboard can’t reach this box.'} If its IP address changed, edit it in the dashboard.</div>}
      {s.state === 'idle' && <div className="banner">The BLAKE2b miner isn’t answering. It may still be starting: a boot takes about two minutes.</div>}
      {s.state !== 'offline' && s.state !== 'pending' && (
        <dl className="facts">
          {s.state === 'mining' && (
            <div>
              <dt>Average hashrate</dt>
              <dd className="mono">{`${avg} ${avgUnit}`}</dd>
            </div>
          )}
          <div>
            <dt>Shares accepted</dt>
            <dd className="mono">
              {s.accepted != null ? s.accepted.toLocaleString('en-US') : '-'}
              {shares ? `, ${(((s.rejected ?? 0) / shares) * 100).toFixed(1)}% rejected` : ''}
            </dd>
          </div>
          <div>
            <dt>Hardware errors</dt>
            <dd className="mono">{s.hwErrors != null ? s.hwErrors.toLocaleString('en-US') : '-'}</dd>
          </div>
          <div>
            <dt>Chip temperatures</dt>
            <dd className={`mono${tmax != null && tmax >= HOT_CHIP_C ? ' hot' : ''}`}>{s.temps.length ? `${s.temps.map((t) => Math.round(t)).join(' / ')} C` : '-'}</dd>
          </div>
          <div>
            <dt>Fans</dt>
            <dd className="mono">{s.fans.length ? `${s.fans.map((f) => Math.round(f)).join(' / ')} RPM` : '-'}</dd>
          </div>
          <div>
            <dt>Up for</dt>
            <dd className="mono">{formatUptime(s.elapsed)}</dd>
          </div>
          {s.pool && (
            <div>
              <dt>Pool</dt>
              <dd className="mono wrap">{s.pool}</dd>
            </div>
          )}
          {s.worker && (
            <div>
              <dt>Worker</dt>
              <dd className="mono wrap">{s.worker}</dd>
            </div>
          )}
          <div>
            <dt>Address on your network</dt>
            <dd className="mono">{m.host}</dd>
          </div>
        </dl>
      )}
      {s.checked != null && <p className="note">Read by the dashboard {ago(s.checked)}.</p>}
      {note && <div className="banner">{note}</div>}
      {error && <div className="banner error">{error}</div>}
      <div style={{ display: 'grid', gap: 10 }}>
        {asking ? (
          <>
            <p style={{ margin: 0 }}>{ACTION_WORDS[asking].ask}</p>
            <button className={`btn ${asking === 'stop' ? 'danger' : 'primary'}`} onClick={() => void run(asking)}>
              {ACTION_WORDS[asking].button}
            </button>
            <button className="btn secondary" onClick={() => setAsking(null)}>
              Cancel
            </button>
          </>
        ) : (
          actions.map((a) => (
            <button key={a} className={`btn ${a === 'resume' ? 'primary' : 'secondary'}`} disabled={busy != null} onClick={() => (ACTION_WORDS[a].ask ? setAsking(a) : void run(a))}>
              {busy === a ? `${ACTION_WORDS[a].done}...` : ACTION_WORDS[a].button}
            </button>
          ))
        )}
      </div>
    </Sheet>
  );
}

// ------------------------------------------------------------------------------------------- pairing

export function MiningPair() {
  const app = useApp();
  const nav = useNav();
  const mining = app.mining;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pair = async (raw: string) => {
    if (!raw.trim()) return;
    setBusy(true);
    setError(null);
    try {
      mining.readPairingCode(raw);
      await mining.pair(raw);
      nav.reset({ name: 'mining' });
    } catch (e) {
      setError(miningError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title="Pair with your dashboard">
      <ol className="prose" style={{ paddingLeft: 20, marginTop: 0 }}>
        <li>Open your KD Box Dashboard on another screen and sign in.</li>
        <li>
          Choose <strong>Pair Crossbill</strong> at the top of the page.
        </li>
        <li>Scan the code it shows. It works once, for ten minutes.</li>
      </ol>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, margin: '6px 0 18px' }}>
        <button
          className="btn primary"
          disabled={busy}
          onClick={async () => {
            const r = await ShrikeNative.scanQr({ title: 'Scan the pairing code' }).catch(() => ({ value: null }));
            if (r.value) {
              setText(r.value);
              void pair(r.value);
            }
          }}
        >
          Scan
        </button>
        <button
          className="btn secondary"
          disabled={busy}
          onClick={async () => {
            try {
              const t = await navigator.clipboard.readText();
              setText(t);
              void pair(t);
            } catch {
              setError('Crossbill couldn’t read the clipboard. Paste the code into the box below.');
            }
          }}
        >
          Paste
        </button>
      </div>
      <Field label="Or paste the code here" htmlFor="kd-code">
        <textarea id="kd-code" className="input mono" rows={3} value={text} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => setText(e.target.value)} placeholder="kdbox://pair?c=…" />
      </Field>
      {text.trim() && !busy && (
        <button className="btn secondary" onClick={() => void pair(text)}>
          Pair
        </button>
      )}
      {busy && (
        <div className="status busy on" style={{ marginTop: 14 }}>
          <span className="spinner" />
          <span className="msg">{isServer ? 'Reaching your dashboard' : 'Reaching your dashboard through Tor. The first time can take a minute.'}</span>
        </div>
      )}
      {error && (
        <div className="banner error" style={{ marginTop: 14 }}>
          {error}
        </div>
      )}
    </Screen>
  );
}

// ------------------------------------------------------------------------------------------- settings

export function MiningSettings() {
  const app = useApp();
  const nav = useNav();
  const mining = app.mining;
  const link = mining.state.link;
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!link) {
    return (
      <Screen title="Mining">
        <p style={{ marginTop: 0 }}>Crossbill isn’t paired with a KD Box Dashboard.</p>
        <button className="btn primary" onClick={() => nav.push({ name: 'mining-pair' })}>
          Pair with your dashboard
        </button>
      </Screen>
    );
  }
  return (
    <Screen title="Mining">
      <dl className="facts">
        <div>
          <dt>Paired</dt>
          <dd>{new Date(link.pairedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}</dd>
        </div>
        <div>
          <dt>Dashboard version</dt>
          <dd className="mono">{mining.state.status?.version || link.version || 'Not read yet'}</dd>
        </div>
        <div>
          <dt>Reached at</dt>
          <dd className="mono wrap">{isServer && !(link.last ?? '').includes('.onion') ? 'Inside this Start9' : link.last ?? link.urls[0] ?? 'Not reached yet'}</dd>
        </div>
      </dl>
      <p className="note">The dashboard lists this {isServer ? 'server' : 'iPhone'} under Crossbill Wallet, where Remove cuts it off at once.</p>
      <button className="btn secondary" onClick={() => nav.push({ name: 'mining-pair' })}>
        Pair again
      </button>
      <div style={{ height: 10 }} />
      {confirm ? (
        <>
          <p>Unpair? The Mining tab stops showing your miners until you pair again. The miners and the dashboard aren’t changed.</p>
          <button
            className="btn danger"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await mining.unpair();
              nav.reset({ name: 'mining' });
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
          Unpair from this dashboard
        </button>
      )}
    </Screen>
  );
}
