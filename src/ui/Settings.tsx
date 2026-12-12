import { useRef, useState } from 'react';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { SCRIPT_TYPE_INFO } from '../core/script';
import { DEFAULT_EXPLORER, normalizeExplorer } from '../core/explorer';
import { DECISION_TEXT, decisionSummary } from '../core/replay';
import { friendlyError, signerOf } from '../app/model';
import { KruxWalletSection } from './Krux';
import { NotificationSettings, notificationsSummary } from './Notifications';
import { isNative } from '../app/native';
import { isServer } from '../app/target';
import { FONTS, SKINS } from '../app/look';
import { APP_REPO, DONATION_ADDRESS } from '../app/links';
import {
  Address,
  Amount,
  Choice,
  Field,
  Qr,
  ReplayStatus,
  Row,
  Screen,
  ScreenshotWarning,
  SecondFactorField,
  Sheet,
  Toggle,
  codeReady,
  copyText,
  openLink,
  useApp,
  useNav,
  useScreenshotAlert,
} from './kit';

export type SettingsGroupId = 'wallets' | 'security' | 'node' | 'look' | 'notifications' | 'spending' | 'about';

/** The Settings tab: a short list of groups, each opening to its settings. */
export function Settings() {
  const app = useApp();
  const nav = useNav();
  const node = app.settings.node;
  const skin = SKINS.find((x) => x.id === app.skin)!;
  const wallets = app.networkWallets().length;
  const contacts = app.networkContacts().length;
  const open = (group: SettingsGroupId) => nav.push({ name: 'settings-group', group });
  return (
    <Screen title="Settings" back={false}>
      <Row title="Wallets" meta={`${wallets} wallet${wallets === 1 ? '' : 's'} on this ${isServer ? 'server' : 'iPhone'}`} onClick={() => open('wallets')} />
      <Row title="Contacts" meta={contacts ? `${contacts} saved address${contacts === 1 ? '' : 'es'}` : 'Addresses you send to again'} onClick={() => nav.push({ name: 'contacts' })} />
      <Row
        title="Security"
        meta={[app.settings.twoFactor ? 'Two-factor on' : 'Two-factor off', !isServer && (app.pinOn ? 'app PIN on' : 'app PIN off'), 'backup'].filter(Boolean).join(', ')}
        onClick={() => open('security')}
      />
      <Row title="Node and Lightning" meta={`${node ? (node.useTor ? 'Your node, through Tor' : 'Your node') : 'No node set up'}${app.lightning.paired ? ', Lightning paired' : ''}, block explorer, replay protection`} onClick={() => open('node')} />
      <Row title="Mining" meta={app.mining.paired ? 'Paired with your KD Box Dashboard' : 'Not paired with a KD Box Dashboard'} onClick={() => nav.push({ name: 'mining-settings' })} />
      {!isServer && <Row title="Swap on DEX" meta={app.swap.paired ? 'Paired with your BasicSwap' : 'Not paired with a BasicSwap'} onClick={() => nav.push({ name: 'swap-settings' })} />}
      <Row title={isServer ? 'Appearance' : 'Appearance and widgets'} meta={`${skin.name} skin, amounts in ${app.settings.balanceView === 'usd' && app.settings.prices ? 'US dollars' : app.settings.unit}${isServer ? '' : ', widgets'}`} onClick={() => open('look')} />
      {!isServer && !app.inDecoy && <Row title="Notifications" meta={notificationsSummary(app)} onClick={() => open('notifications')} />}
      <Row title="Spending" meta="Spending whole addresses together" onClick={() => open('spending')} />
      <Row title="Hardware wallet" meta="Paperclip’s K210 Krux: set up, signing, help and links" onClick={() => nav.push({ name: 'hardware' })} />
      <Row title="About and support" meta={`Crossbill ${__APP_VERSION__}${DONATION_ADDRESS ? ', donate' : ''}, code on GitHub`} onClick={() => open('about')} />
    </Screen>
  );
}

const GROUP_TITLES: Record<SettingsGroupId, string> = {
  wallets: 'Wallets',
  security: 'Security',
  node: 'Node and Lightning',
  look: isServer ? 'Appearance' : 'Appearance and widgets',
  notifications: 'Notifications',
  spending: 'Spending',
  about: 'About and support',
};

/** One group of settings, opened from the Settings tab. */
export function SettingsGroup({ group }: { group: SettingsGroupId }) {
  const app = useApp();
  const nav = useNav();
  const node = app.settings.node;
  const decision = app.replayDecision();
  const skin = SKINS.find((x) => x.id === app.skin)!;
  const font = FONTS.find((x) => x.id === app.settings.font)!;
  const explorer = app.settings.explorer;
  return (
    <Screen title={GROUP_TITLES[group]}>
      {group === 'wallets' && (
        <>
      {app.networkWallets().map((w) => (
        <button key={w.config.id} className="row setting" onClick={() => nav.push({ name: 'wallet-info', id: w.config.id })}>
          <div className="main">
            <div className="title">{w.config.name}</div>
            <div className="meta">
              {SCRIPT_TYPE_INFO[w.config.scriptType].label}
              {signerOf(w.config) === 'krux' ? ', signs on your Krux' : signerOf(w.config) === 'both' ? ', also on your Krux' : ''}
            </div>
          </div>
          <div className="amt">
            <Amount sats={(w.snapshot?.balance.confirmed ?? 0) + (w.snapshot?.balance.unconfirmed ?? 0)} unit={app.settings.unit} />
          </div>
        </button>
      ))}
      {app.waitingWallets().map((b) => (
        <button key={b.config.xpub} className="row setting" onClick={() => nav.push({ name: 'add-wallet' })}>
          <div className="main">
            <div className="title">{b.config.name}</div>
            <div className="meta">From your backup, waiting for its seed words</div>
          </div>
        </button>
      ))}
      <button className="btn quiet" onClick={() => nav.push({ name: 'add-wallet' })}>
        Add a wallet
      </button>
        </>
      )}
      {group === 'security' && (
        <>
      <Row title="Two-factor" meta={app.settings.twoFactor ? 'A code is needed to send and to show seed words' : 'Off. Sends need Face ID only'} end={app.settings.twoFactor ? 'On' : 'Off'} onClick={() => nav.push({ name: 'two-factor' })} />
      {/* On StartOS, signing in to the server opens Crossbill: there's no Face ID or app PIN */}
      {!isServer && (
        <>
          <Row
            title="App PIN"
            meta={app.pinOn ? 'Asked for when Face ID doesn’t work, instead of the iPhone passcode' : 'Off. When Face ID doesn’t work, the iPhone passcode opens Crossbill'}
            end={app.pinOn ? 'On' : 'Off'}
            onClick={() => nav.push({ name: 'pin' })}
          />
          <Toggle
            label="Ask for Face ID to open"
            detail={app.pinOn ? 'Always on while the app PIN is on.' : 'And again after a minute away. Signing always asks.'}
            checked={app.settings.lockOnOpen || app.pinOn}
            onChange={(v) => void app.updateSettings({ lockOnOpen: v })}
            disabled={app.pinOn}
          />
        </>
      )}

      <Row
        title="Backup"
        meta={app.settings.lastBackupAt ? `Last saved ${new Date(app.settings.lastBackupAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}` : 'Labels, contacts and settings, in one file. Not saved yet'}
        onClick={() => nav.push({ name: 'backup' })}
      />

        </>
      )}
      {group === 'node' && (
        <>
      <Row
        title={<span className="mono" style={{ fontWeight: 400, fontSize: 'var(--t-sm)' }}>{node ? `${node.host.length > 26 ? node.host.slice(0, 14) + '…' + node.host.slice(-10) : node.host}:${node.port}` : 'Not set up'}</span>}
        meta={
          <>
            {app.settings.network === 'mainnet' ? 'Mainnet' : app.settings.network === 'testnet4' ? 'Testnet4' : 'Regtest'}
            {node?.useTor ? ', through Tor' : ''}
            {app.node ? `, ${app.node.subversion.replace(/^\/|\/$/g, '')}` : ''}
            {isServer ? '. Set on StartOS' : ''}
          </>
        }
        onClick={() => (isServer ? undefined : nav.push({ name: 'node' }))}
      />
      <Row
        title="Lightning"
        meta={app.lightning.paired ? `Paired with ${app.lightning.state.bootstrap?.node?.alias || app.lightning.state.link?.alias || 'your Lightning Fork node'}` : 'Pair with your Lightning Fork node to send and receive on Lightning'}
        end={app.lightning.paired ? 'On' : 'Off'}
        onClick={() => nav.push({ name: app.lightning.paired ? 'ln-settings' : 'ln-pair' })}
      />
      <Row title="Block explorer" meta={explorer == null ? 'None' : explorer === DEFAULT_EXPLORER ? 'mempool.guide' : explorer.replace(/^https?:\/\//, '')} onClick={() => nav.push({ name: 'explorer' })} />
      <Row title="Replay protection" meta={decisionSummary(decision)} onClick={() => nav.push({ name: 'replay' })} />

        </>
      )}
      {group === 'look' && (
        <>
      <Row
        title="Appearance"
        meta={`${app.settings.appearance === 'system' ? 'Matches iPhone' : app.settings.appearance === 'dark' ? 'Dark' : 'Light'}, ${skin.name} skin, ${font.name}`}
        onClick={() => nav.push({ name: 'appearance' })}
      />
      <div className="field" style={{ margin: '14px 0 0' }}>
        <span className="label">Amounts in</span>
        <div className="segmented" role="group" aria-label="Amounts in">
          <button aria-pressed={app.settings.unit === 'BTC'} onClick={() => void app.updateSettings({ unit: 'BTC' })}>
            BTC
          </button>
          <button aria-pressed={app.settings.unit === 'sats'} onClick={() => void app.updateSettings({ unit: 'sats' })}>
            sats
          </button>
        </div>
      </div>
      <Toggle
        label="XBT price"
        detail="From xbt.live, for the Market tab and the dollar balance. Asks for the price only, never for anything about your wallets."
        checked={app.settings.prices}
        onChange={(v) => void app.updateSettings({ prices: v, ...(v ? {} : { balanceView: 'coin' as const }) })}
      />
      <Toggle
        label="Amounts in US dollars"
        detail={app.settings.prices ? 'On the Wallet and Lightning tabs, balances and lists, at today’s XBT price. Tapping a balance switches too.' : 'Needs the XBT price, below.'}
        checked={app.settings.balanceView === 'usd' && app.settings.prices}
        disabled={!app.settings.prices}
        onChange={(v) => void app.updateSettings({ balanceView: v ? 'usd' : 'coin' })}
      />
      {app.settings.prices && (!isServer || app.torAvailable) && (
        <Toggle
          label="Get the price through Tor"
          detail="So the exchange doesn’t see this iPhone’s IP address. Turn off if the price won’t load through Tor."
          checked={app.settings.pricesOverTor}
          onChange={(v) => void app.updateSettings({ pricesOverTor: v })}
        />
      )}

      {!isServer && (
        <Row
          title="Widgets"
          meta={`XBT price and balance${app.widgets.installed.length ? `, ${app.widgets.installed.length} on your screens` : ' for the Home Screen and Lock Screen'}`}
          onClick={() => nav.push({ name: 'widgets' })}
        />
      )}

        </>
      )}
      {group === 'notifications' && !app.inDecoy && <NotificationSettings />}
      {group === 'spending' && (
        <>
      <Toggle
        label="Spend whole addresses together"
        detail="When an address holds several coins, they are spent at once so the address is never left partly spent."
        checked={app.settings.groupByAddress}
        onChange={(v) => void app.updateSettings({ groupByAddress: v })}
      />

        </>
      )}
      {group === 'about' && (
        <>
          {DONATION_ADDRESS && <Row title="Donate XBT" meta="Help keep Crossbill going" onClick={() => nav.push({ name: 'donate' })} />}
      <p className="note" style={{ marginTop: 18 }}>
        Crossbill {__APP_VERSION__}. An independent wallet for Bitcoin (XBT) on the BLAKE2b chain, with parts ported from Shrike and Sparrow. Not affiliated with either, or with Bitcoin Knots, Paperclip or Connor’s Lab. Not audited. Apache 2.0.
      </p>
      <button className="btn quiet" onClick={() => void openLink(APP_REPO)}>
        Code and releases on GitHub
      </button>
        </>
      )}
    </Screen>
  );
}

/** Light or dark, the skin, and the font. */
export function Appearance() {
  const app = useApp();
  const held = app.totalConfirmed();
  const mainnet = app.settings.network === 'mainnet';
  const unit = app.settings.unit;
  const threshold = (sats: number) => (unit === 'sats' ? `${sats.toLocaleString('en-US')} sats` : `${sats / 1e8} BTC`);
  return (
    <Screen title="Appearance">
      <div className="field">
        <span className="label">Light or dark</span>
        <div className="segmented" role="group" aria-label="Light or dark">
          {(
            [
              ['light', 'Light'],
              ['dark', 'Dark'],
              ['system', 'Match iPhone'],
            ] as const
          ).map(([v, label]) => (
            <button key={v} aria-pressed={app.settings.appearance === v} onClick={() => void app.updateSettings({ appearance: v })}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="section-title">Skin</div>
      <p className="note" style={{ marginTop: 0 }}>
        {mainnet
          ? `More skins open as the wallets on this ${isServer ? 'server' : 'phone'} hold more, counting confirmed coins. Once open, a skin stays open.`
          : 'On a test network every skin is open to try. On mainnet they open as your confirmed balance grows.'}
      </p>
      {SKINS.map((k) => {
        const open = app.skinOpen(k.id);
        const progress = Math.min(1, held / (k.minSats || 1));
        return (
          <button key={k.id} type="button" className="choice skin-choice" role="radio" aria-checked={app.skin === k.id} aria-disabled={!open} disabled={!open} onClick={() => void app.updateSettings({ skin: k.id })}>
            <span className="swatch" data-skin={k.id} aria-hidden>
              <span className="glow" />
            </span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span className="what">{k.name}</span>
              <div className="why">{open ? k.detail : `Opens at ${threshold(k.minSats)}`}</div>
              {!open && (
                <span className="meter" aria-label={`${Math.floor(progress * 100)}% of the way`}>
                  <span style={{ width: `${progress * 100}%` }} />
                </span>
              )}
            </span>
            {!open && <LockGlyph />}
          </button>
        );
      })}
      <p className="note">A skin hints at what you hold to anyone who sees your screen.</p>

      <div className="section-title">Font</div>
      {FONTS.map((f) => (
        <Choice
          key={f.id}
          checked={app.settings.font === f.id}
          onSelect={() => void app.updateSettings({ font: f.id })}
          title={f.name}
          detail={
            <span className="font-sample" data-font={f.id}>
              <span className="sans">{f.detail}</span>
              <span className="mono">0.12 345 678 BTC</span>
            </span>
          }
        />
      ))}
    </Screen>
  );
}

function LockGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden style={{ flex: 'none', color: 'var(--slate)', marginTop: 2 }}>
      <rect x="5" y="10.5" width="14" height="10" rx="2.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

export function ExplorerScreen() {
  return (
    <Screen title="Block explorer">
      <ExplorerSetting />
    </Screen>
  );
}

export function ReplayScreen() {
  const app = useApp();
  const decision = app.replayDecision();
  return (
    <Screen title="Replay protection">
      <ReplayStatus decision={decision} />
      <dl className="facts">
        <div>
          <dt>Activation height in this app</dt>
          <dd className={app.net.blake2bHeight ? 'mono' : ''}>{app.net.blake2bHeight?.toLocaleString('en-US') ?? 'Set by the node'}</dd>
        </div>
        <div>
          <dt>Activation height your node reports</dt>
          <dd className={app.node?.nodeActivationHeight ? 'mono' : ''}>{app.node ? (app.node.nodeActivationHeight?.toLocaleString('en-US') ?? 'None') : 'Not connected'}</dd>
        </div>
        <div>
          <dt>Chain tip</dt>
          <dd>{app.node ? <><span className="mono">{app.node.blocks.toLocaleString('en-US')}</span>, {app.node.tip.isV2 ? 'BLAKE2b header' : 'SHA256d header'}</> : 'Not connected'}</dd>
        </div>
      </dl>
      {!DECISION_TEXT[decision].reason && <p className="note">{decisionSummary(decision)} whenever this wallet signs, with no setting to change.</p>}
    </Screen>
  );
}

/** Settings, Support this app. Only listed when the build has a donation address. */
export function Donate() {
  const app = useApp();
  const nav = useNav();
  const [copied, setCopied] = useState(false);
  const mainnet = app.settings.network === 'mainnet';
  return (
    <Screen title="Donate">
      <p style={{ marginTop: 0 }}>Crossbill is free and built in spare time. If it’s useful to you, a donation in XBT helps keep it going. Thank you.</p>
      <Qr text={`bitcoin:${DONATION_ADDRESS}`} />
      <div style={{ textAlign: 'center', marginBottom: 16 }}>
        <Address value={DONATION_ADDRESS} />
      </div>
      <div style={{ display: 'grid', gap: 10 }}>
        <button className="btn primary" disabled={!mainnet} onClick={() => nav.push({ name: 'send', address: DONATION_ADDRESS, label: 'Donation to Crossbill' })}>
          Send from {app.active?.config.name ?? 'this wallet'}
        </button>
        <button
          className="btn secondary"
          onClick={async () => {
            setCopied(await copyText(DONATION_ADDRESS));
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? 'Copied' : 'Copy address'}
        </button>
      </div>
      {!mainnet && <p className="note">Switch to your mainnet node to donate. This address is on mainnet.</p>}
      <p className="note">Donations are voluntary and buy nothing: the app is the same with or without one.</p>
    </Screen>
  );
}

/** Where "View on …" links on a transaction go. The same three choices as desktop Shrike's Block Explorer setting. */
function ExplorerSetting() {
  const app = useApp();
  const current = app.settings.explorer;
  const kind = current == null ? 'none' : current === DEFAULT_EXPLORER ? 'default' : 'custom';
  const [custom, setCustom] = useState(kind === 'custom' ? (current ?? '') : '');
  const [picked, setPicked] = useState<'default' | 'custom' | 'none'>(kind);
  const [error, setError] = useState<string | null>(null);

  const saveCustom = (text: string) => {
    if (!text.trim()) return;
    const url = normalizeExplorer(text);
    if (!url) {
      setError('That isn’t a web address. It should look like https://explorer.example or http://abc…xyz.onion');
      return;
    }
    setError(null);
    setCustom(url);
    void app.updateSettings({ explorer: url });
  };

  return (
    <>
      <Choice
        checked={picked === 'default'}
        onSelect={() => {
          setPicked('default');
          setError(null);
          void app.updateSettings({ explorer: DEFAULT_EXPLORER });
        }}
        title="mempool.guide"
        detail="The explorer desktop Shrike uses. It follows the BLAKE2b chain."
      />
      <Choice checked={picked === 'custom'} onSelect={() => setPicked('custom')} title="Your own" detail="A mempool instance on your server, or any explorer’s address." />
      {picked === 'custom' && (
        <Field label="Explorer address" htmlFor="explorer" error={error} hint="{0} stands for the transaction ID, as in desktop Shrike. Without it, /tx/ and the ID are added. Onion addresses open in Onion Browser.">
          <input
            id="explorer"
            className="input mono"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            onBlur={(e) => saveCustom(e.target.value)}
            placeholder="http://abc…xyz.onion"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            inputMode="url"
          />
        </Field>
      )}
      <Choice
        checked={picked === 'none'}
        onSelect={() => {
          setPicked('none');
          setError(null);
          void app.updateSettings({ explorer: null });
        }}
        title="None"
        detail="No explorer button on transactions."
      />
      <p className="note">
        Explorer links open in Safari, outside this app’s Tor connection, so the explorer sees your IP address next to the transaction you look up. An onion address opened in Onion Browser stays on Tor.
      </p>
    </>
  );
}

export function WalletInfo({ id }: { id: string }) {
  const app = useApp();
  const nav = useNav();
  const w = app.walletById(id);
  const [name, setName] = useState(w?.config.name ?? '');
  const [seed, setSeed] = useState<{ mnemonic: string; passphrase: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [asking, setAsking] = useState(false);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const shot = useScreenshotAlert(seed != null);
  if (!w) return <Screen title="Wallet">{null}</Screen>;
  // Signed only on the Krux: no seed words on this iPhone to show or open with a passphrase
  const krux = signerOf(w.config) === 'krux';

  const exportLabels = async () => {
    const text = app.exportLabels(w);
    const fileName = `${w.config.name.replace(/[^\w-]+/g, '_')}-labels.jsonl`;
    if (isNative) {
      const res = await Filesystem.writeFile({ path: fileName, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 });
      await Share.share({ title: 'Wallet labels', url: res.uri });
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/jsonl' }));
      a.download = fileName;
      a.click();
    }
  };

  return (
    <Screen title={w.config.name}>
      <Field label="Name" htmlFor="wname">
        <input id="wname" className="input" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => void app.renameWallet(id, name)} />
      </Field>
      <dl className="facts">
        <div>
          <dt>Address type</dt>
          <dd>{SCRIPT_TYPE_INFO[w.config.scriptType].label}</dd>
        </div>
        <div>
          <dt>Master fingerprint</dt>
          <dd className="mono">{w.config.fingerprint}</dd>
        </div>
        <div>
          <dt>Derivation</dt>
          <dd className="mono">{w.config.derivation}</dd>
        </div>
        <div>
          <dt>Passphrase</dt>
          <dd>{w.config.hasPassphrase ? 'Yes' : 'No'}</dd>
        </div>
        <div>
          <dt>Range on your node</dt>
          <dd className="mono">{w.importedRange != null ? `0 to ${w.importedRange}` : 'Unknown'}</dd>
        </div>
      </dl>

      <KruxWalletSection w={w} />

      <div className="section-title">Output descriptor</div>
      <div className="txid" style={{ marginBottom: 8 }}>
        {app.outputDescriptor(w, 0)}
      </div>
      <button className="btn secondary small" onClick={async () => setMsg((await copyText(app.outputDescriptor(w, 0))) ? 'Descriptor copied' : null)}>
        Copy descriptor
      </button>

      <div className="section-title">Labels</div>
      <p className="note" style={{ marginTop: 0 }}>
        BIP329 files, the same format as Export Labels and Import Labels in Shrike on your computer. Frozen coins travel with them.
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <button className="btn secondary" onClick={() => void exportLabels().catch((e) => setError(friendlyError(e)))}>
          Export
        </button>
        <button className="btn secondary" onClick={() => fileRef.current?.click()}>
          Import
        </button>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept=".jsonl,.json,.txt,application/json,text/plain"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          try {
            const n = await app.importLabels(w, await f.text());
            setMsg(`Imported ${n} label${n === 1 ? '' : 's'}`);
          } catch (err) {
            setError(friendlyError(err));
          }
          e.target.value = '';
        }}
      />

      {!krux && <div className="section-title">Seed words</div>}
      {krux ? null : seed ? (
        <>
          {shot && <ScreenshotWarning />}
          <ol className="words">
            {seed.mnemonic.split(' ').map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ol>
          {seed.passphrase && <p className="note">Plus the passphrase you set.</p>}
          <button className="btn secondary" style={{ width: '100%' }} onClick={() => setSeed(null)}>
            Hide
          </button>
        </>
      ) : (
        <button
          className="btn secondary"
          style={{ width: '100%' }}
          onClick={async () => {
            if (app.settings.twoFactor) {
              setCode('');
              setCodeError(null);
              setAsking(true);
              return;
            }
            try {
              setSeed(await app.revealSeed(id));
            } catch (e) {
              setError(friendlyError(e));
            }
          }}
        >
          Show seed words
        </button>
      )}
      {asking && (
        <Sheet title="Show seed words" onClose={() => setAsking(false)}>
          <p className="note" style={{ marginTop: 0 }}>
            Two-factor is on, so showing the seed words needs a code first, then Face ID.
          </p>
          <SecondFactorField value={code} onChange={setCode} id="otp-seed" autoFocus />
          {codeError && <div className="banner error">{codeError}</div>}
          <button
            className="btn primary"
            disabled={busy || !codeReady(code)}
            onClick={async () => {
              setBusy(true);
              setCodeError(null);
              try {
                const s = await app.revealSeed(id, code);
                setAsking(false);
                setSeed(s);
              } catch (e) {
                setCodeError(friendlyError(e));
                setCode('');
              } finally {
                setBusy(false);
              }
            }}
          >
            Continue
          </button>
        </Sheet>
      )}

      {!krux && (
        <>
          <div className="section-title">Passphrase</div>
          <p className="note" style={{ marginTop: 0 }}>
            A passphrase can’t be added to this wallet or changed on it. It’s mixed into the keys, so a different passphrase is a different wallet with different addresses, and the coins would
            stay here. Instead, open these seed words with a passphrase as a second wallet, then send the coins across with <strong>My wallets</strong> on the Send screen.
          </p>
          <button className="btn secondary" style={{ width: '100%' }} onClick={() => nav.push({ name: 'add-wallet', seedFrom: id })}>
            {w.config.hasPassphrase ? 'Open with a different passphrase' : 'Open with a passphrase'}
          </button>
        </>
      )}

      {msg && <p className="note">{msg}</p>}
      {error && <div className="banner error" style={{ marginTop: 14 }}>{error}</div>}

      <div className="section-title">Remove</div>
      {confirmRemove ? (
        <>
          <p>
            {krux
              ? `This deletes the wallet’s history from this ${isServer ? 'server' : 'phone'}. Your node and Shrike on your computer keep its history, and your paper copy its seed words. To add it again, scan the Krux’s key.`
              : 'This deletes the seed words and history from this phone. Your node and Shrike on your computer keep everything. You’ll need the seed words to add it again.'}
          </p>
          <div style={{ display: 'grid', gap: 10 }}>
            <button
              className="btn danger"
              onClick={async () => {
                await app.removeWallet(id);
                nav.reset();
              }}
            >
              Remove from this {isServer ? 'server' : 'phone'}
            </button>
            <button className="btn secondary" onClick={() => setConfirmRemove(false)}>
              Keep it
            </button>
          </div>
        </>
      ) : (
        <button className="btn danger" onClick={() => setConfirmRemove(true)}>
          Remove from this {isServer ? 'server' : 'phone'}
        </button>
      )}
    </Screen>
  );
}
