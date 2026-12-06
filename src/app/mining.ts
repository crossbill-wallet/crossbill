// The Mining tab: the person's own KD Box Dashboard (src/core/kdbox.ts), which watches their Goldshell KD Box miners.
// Crossbill pairs with it once and keeps the key it gets in the Keychain. On the iPhone the dashboard is reached at its
// onion address through Tor; on StartOS the Crossbill server reaches it inside the Start9 (or its onion, through Tor).
//
// The tab reads the miners and can stop, resume, or clear a safety stop, as the dashboard's own page can. It can't
// add or change miners, and the dashboard can cut it off at any time.

import {
  MINING_API,
  MiningError,
  miningCodeExpired,
  parseMiningPairingCode,
  parseMiningStatus,
  type MinerAction,
  type MiningPairingCode,
  type MiningStatus,
} from '../core/kdbox';
import { errorKind, isNative, ShrikeNative } from './native';
import { readJson, removeJson, writeJson } from './storage';
import { isServer } from './target';

export const MINING_FILE = 'mining.json';
/** The dashboard's key for this app, in the Keychain (in the server's vault on StartOS) */
export const MINING_KEY = 'mining.apiKey';

/** Where a StartOS dashboard is asked for when the code carries no onion: the Crossbill server goes there inside the Start9. */
const STARTOS_DASHBOARD = 'http://kdbox-dashboard.startos';

/** What the app keeps about the paired dashboard. No secret: the key is in the Keychain. */
export interface MiningLink {
  urls: string[];
  deviceId: string;
  pairedAt: number;
  /** The address that last answered */
  last: string | null;
  version: string;
}

export interface MiningState {
  link: MiningLink | null;
  status: MiningStatus | null;
  loading: boolean;
  /** Why the last refresh failed, in words */
  error: string | null;
  /** The dashboard no longer accepts this app's key: pairing again is the way out */
  needsPairing: string | null;
  /** unix ms of the last good reading */
  updatedAt: number;
}

/** What the controller needs from the rest of the app. */
export interface MiningHost {
  /** The embedded Tor exists here: the iPhone app */
  torAvailable(): boolean;
  /** Starts Tor, or reopens what iOS took back while the app was suspended */
  ensureTor(): Promise<void>;
  /** The duress PIN opened the app: the Mining tab shows nothing paired in this session */
  inDecoy(): boolean;
  changed(): void;
}

/** How the dashboard lists this pairing */
const DEVICE_LABEL = isServer ? 'Crossbill on StartOS' : isNative ? 'Crossbill on iPhone' : 'Crossbill in a browser';

/** A Mining error in words for the screens. */
export function miningError(e: unknown): string {
  if (e instanceof Error) {
    if (/Tor is not connected/i.test(e.message)) return 'Tor isn’t connected yet. Try again in a moment.';
    return e.message;
  }
  return String(e);
}

export class MiningController {
  state: MiningState = { link: null, status: null, loading: false, error: null, needsPairing: null, updatedAt: 0 };
  private key: string | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly host: MiningHost) {}

  get paired(): boolean {
    return this.state.link != null && !this.host.inDecoy();
  }

  private set(patch: Partial<MiningState>): void {
    this.state = { ...this.state, ...patch };
    this.host.changed();
  }

  async init(): Promise<void> {
    const link = await readJson<MiningLink>(MINING_FILE);
    this.state = { ...this.state, link };
  }

  private async keyOrNull(): Promise<string | null> {
    if (this.key) return this.key;
    try {
      this.key = (await ShrikeNative.vaultGet({ key: MINING_KEY, prompt: 'Read your miners' })).value;
    } catch {
      throw new Error('Crossbill couldn’t read its key for your KD Box Dashboard just now. Try again in a moment.');
    }
    return this.key;
  }

  // ------------------------------------------------------------------------------------------- transport

  /** The addresses to try, the one that last answered first. */
  private bases(urls: string[], last: string | null): string[] {
    const list = urls.length ? [...urls] : isNative && !isServer ? [] : [STARTOS_DASHBOARD];
    // A StartOS onion may serve only HTTPS, so an http one is tried as https too
    for (const u of [...list]) if (u.startsWith('http://') && u.endsWith('.onion')) list.push(`https://${u.slice(7)}`);
    if (last && list.includes(last)) return [last, ...list.filter((u) => u !== last)];
    return list;
  }

  /** One call to the dashboard, at each address in turn until one answers. */
  private async call(
    urls: string[],
    last: string | null,
    method: 'GET' | 'POST',
    path: string,
    opts: { key?: string | null; body?: unknown; timeoutMs?: number } = {},
  ): Promise<{ status: number; body: string; base: string }> {
    const bases = this.bases(urls, last);
    if (bases.length === 0) {
      throw new MiningError('This pairing code has no .onion address, so an iPhone can’t reach the dashboard. Make the code on StartOS, or open the dashboard at its .onion address first.');
    }
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts.key) headers.Authorization = `Bearer ${opts.key}`;
    if (method === 'POST') headers['Content-Type'] = 'application/json';
    let lastError: unknown = null;
    for (const base of bases) {
      const tor = base.includes('.onion');
      try {
        if (tor && !isServer) {
          if (!this.host.torAvailable()) throw new Error('The dashboard’s onion address needs Tor, which runs in the iPhone app only.');
          await this.host.ensureTor();
        }
        const send = () =>
          ShrikeNative.httpRequest({
            url: `${base}${path}`,
            method,
            headers,
            body: method === 'POST' ? JSON.stringify(opts.body ?? {}) : '',
            timeoutMs: opts.timeoutMs ?? 45_000,
            useTor: tor,
            noRedirect: true,
          });
        let res;
        try {
          res = await send();
        } catch (e) {
          // Tor's port on this iPhone refused the connection, so the request never left it: reopen and send again
          if (!tor || isServer || errorKind(e) !== 'refused') throw e;
          await ShrikeNative.torRepair({ newCircuit: false }).catch(() => undefined);
          await this.host.ensureTor();
          res = await send();
        }
        return { ...res, base };
      } catch (e) {
        lastError = e;
      }
    }
    const why = lastError instanceof Error ? lastError.message : String(lastError);
    throw new MiningError(`Couldn’t reach your KD Box Dashboard${isServer ? '' : ' through Tor'}. ${why}`);
  }

  /** The dashboard's error, or a plain one for its HTTP status. */
  private static refusal(status: number, body: string): MiningError {
    let message = '';
    let code = '';
    try {
      const o = JSON.parse(body) as { error?: unknown; code?: unknown };
      message = typeof o.error === 'string' ? o.error : '';
      code = typeof o.code === 'string' ? o.code : '';
    } catch {
      // not JSON
    }
    if (status === 401 || code === 'unpaired') return new MiningError(message || 'The dashboard no longer accepts this app. Pair it again.', true);
    if (status === 404) return new MiningError('The dashboard doesn’t know Crossbill’s calls. Update the KD Box Dashboard to 0.2.0 or later.');
    return new MiningError(message || `The dashboard answered with HTTP ${status}.`);
  }

  private noteLast(base: string): void {
    const link = this.state.link;
    if (link && link.last !== base) {
      const next = { ...link, last: base };
      this.state = { ...this.state, link: next };
      void writeJson(MINING_FILE, next);
    }
  }

  // ------------------------------------------------------------------------------------------- pairing

  /** Reads a pairing code, or says what's wrong with it. */
  readPairingCode(text: string): MiningPairingCode {
    const code = parseMiningPairingCode(text);
    if (!code) throw new MiningError('That isn’t a KD Box Dashboard pairing code. In the dashboard, choose Pair Crossbill and scan the code it shows.');
    if (miningCodeExpired(code, Date.now())) throw new MiningError('That pairing code has run out. Make a new one in the dashboard.');
    return code;
  }

  async pair(text: string): Promise<void> {
    if (this.host.inDecoy()) throw new Error('Mining isn’t available right now.');
    const code = this.readPairingCode(text);
    const r = await this.call(code.urls, null, 'POST', `${MINING_API}/pair`, { body: { code: code.code, label: DEVICE_LABEL }, timeoutMs: 60_000 });
    if (r.status !== 200) throw MiningController.refusal(r.status, r.body);
    let answer: { key?: unknown; device_id?: unknown; version?: unknown };
    try {
      answer = JSON.parse(r.body) as typeof answer;
    } catch {
      throw new MiningError('The dashboard’s answer to pairing couldn’t be read.');
    }
    if (typeof answer.key !== 'string' || answer.key.length < 20) throw new MiningError('The dashboard didn’t send a key.');
    await ShrikeNative.vaultSet({ key: MINING_KEY, value: answer.key, requireAuth: false });
    const link: MiningLink = {
      urls: code.urls,
      deviceId: typeof answer.device_id === 'string' ? answer.device_id : '',
      pairedAt: Date.now(),
      last: r.base,
      version: typeof answer.version === 'string' ? answer.version : '',
    };
    await writeJson(MINING_FILE, link);
    this.key = answer.key;
    this.set({ link, status: null, error: null, needsPairing: null, updatedAt: 0 });
    void this.refresh();
  }

  /** Forgets the dashboard here, and asks it to forget this app's key when it can be reached. */
  async unpair(): Promise<void> {
    const link = this.state.link;
    if (!link) return;
    const key = await this.keyOrNull().catch(() => null);
    if (key) {
      await this.call(link.urls, link.last, 'POST', `${MINING_API}/unpair`, { key, timeoutMs: 20_000 }).catch(() => undefined);
    }
    await ShrikeNative.vaultDelete({ key: MINING_KEY }).catch(() => undefined);
    await removeJson(MINING_FILE);
    this.key = null;
    this.set({ link: null, status: null, error: null, needsPairing: null, updatedAt: 0, loading: false });
  }

  // ------------------------------------------------------------------------------------------- reading

  /** Reads the miners. Calls that overlap share one request. */
  refresh(): Promise<void> {
    if (!this.paired) return Promise.resolve();
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    const link = this.state.link!;
    this.set({ loading: true });
    try {
      const key = await this.keyOrNull();
      if (!key) throw new MiningError('This app’s key for your KD Box Dashboard is missing. Pair it again.', true);
      const r = await this.call(link.urls, link.last, 'GET', `${MINING_API}/status`, { key });
      if (r.status !== 200) throw MiningController.refusal(r.status, r.body);
      const status = parseMiningStatus(r.body);
      this.noteLast(r.base);
      this.set({ status, loading: false, error: null, needsPairing: null, updatedAt: Date.now() });
    } catch (e) {
      const unpaired = e instanceof MiningError && e.unpaired;
      this.set({ loading: false, error: miningError(e), needsPairing: unpaired ? miningError(e) : null });
    }
  }

  /** Stop, resume, or clear a safety stop and restart, on one miner. Resolves with the dashboard's own words. */
  async act(minerId: string, action: MinerAction): Promise<string> {
    const link = this.state.link;
    if (!link || this.host.inDecoy()) throw new Error('Crossbill isn’t paired with a KD Box Dashboard.');
    const key = await this.keyOrNull();
    if (!key) throw new MiningError('This app’s key for your KD Box Dashboard is missing. Pair it again.', true);
    const r = await this.call(link.urls, link.last, 'POST', `${MINING_API}/action`, { key, body: { id: minerId, action }, timeoutMs: 60_000 });
    if (r.status !== 200) {
      const e = MiningController.refusal(r.status, r.body);
      if (e.unpaired) this.set({ needsPairing: e.message });
      throw e;
    }
    let answer: { ok?: unknown; output?: unknown; error?: unknown } = {};
    try {
      answer = JSON.parse(r.body) as typeof answer;
    } catch {
      // the command went; its words didn't
    }
    // The dashboard reads the miners again at once; give it a moment, then read them here too
    setTimeout(() => void this.refresh(), 3_000);
    if (answer.ok === false) throw new MiningError(typeof answer.error === 'string' && answer.error ? answer.error : 'The miner didn’t take the command.');
    return typeof answer.output === 'string' ? answer.output : '';
  }
}
