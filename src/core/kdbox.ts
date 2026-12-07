// The KD Box Dashboard's API for the Mining tab (https://github.com/crossbill-wallet/kdbox-dashboard, 0.2.0 and
// later). The dashboard watches Goldshell KD Box miners converted to BLAKE2b; Crossbill pairs with it once, with a
// code from its Pair Crossbill button, and from then on reads it with a key of its own:
//
//   POST /api/mining/v1/pair     { code, label }  ->  { key, device_id, version }
//   GET  /api/mining/v1/status   the totals and each miner
//   POST /api/mining/v1/action   { id, action: stop | resume | clear }
//   POST /api/mining/v1/unpair   forgets this key
//
// The key goes in an Authorization: Bearer header. The dashboard keeps only its hash and can revoke it at any time.

export const MINING_API = '/api/mining/v1';

/** What the dashboard's pairing code carries. */
export interface MiningPairingCode {
  /** Where the dashboard answers: its onion addresses */
  urls: string[];
  /** One use, for ten minutes */
  code: string;
  /** unix ms the code stops working, if it says */
  exp: number | null;
}

const ONION_URL = /^https?:\/\/[a-z2-7]{56}\.onion(:\d{1,5})?$/;

function b64urlDecode(s: string): string {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** Reads a pairing code as the dashboard shows it (kdbox://pair?c=...), or its JSON. Null if it isn't one. */
export function parseMiningPairingCode(text: string): MiningPairingCode | null {
  const s = text.trim();
  let json: string = s;
  const link = /^kdbox:\/\/pair\?(?:.*&)?c=([A-Za-z0-9_-]+)/i.exec(s);
  if (link) {
    try {
      json = b64urlDecode(link[1]);
    } catch {
      return null;
    }
  }
  let o: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    o = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (o.kind !== 'kdbox' || typeof o.code !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(o.code)) return null;
  const urls = (Array.isArray(o.urls) ? o.urls : [])
    .filter((u): u is string => typeof u === 'string')
    .map((u) => u.trim().replace(/\/+$/, '').toLowerCase())
    .filter((u) => ONION_URL.test(u));
  return { urls: Array.from(new Set(urls)), code: o.code, exp: typeof o.exp === 'number' && Number.isFinite(o.exp) ? o.exp : null };
}

export function miningCodeExpired(p: MiningPairingCode, nowMs: number): boolean {
  return p.exp != null && nowMs > p.exp;
}

/** A miner's state as the dashboard reports it. */
export type MinerState = 'mining' | 'fault' | 'stopped' | 'offline' | 'idle' | 'pending';

export interface MinerStatus {
  state: MinerState;
  /** The safety stop's reason */
  fault: string;
  /** Why it couldn't be reached */
  error: string;
  /** GH/s now and on average */
  hashNow: number | null;
  hashAvg: number | null;
  accepted: number | null;
  rejected: number | null;
  hwErrors: number | null;
  /** Seconds mining */
  elapsed: number | null;
  /** Celsius */
  temps: number[];
  /** RPM */
  fans: number[];
  pool: string;
  worker: string;
  /** unix ms of the dashboard's last reading */
  checked: number | null;
}

export interface Miner {
  id: string;
  name: string;
  host: string;
  status: MinerStatus;
  /** [unix ms, GH/s], the last ten minutes or so */
  history: [number, number][];
}

export interface MiningSummary {
  miners: number;
  mining: number;
  pending: number;
  /** GH/s across the miners mining */
  hashrateGhs: number;
  fault: string[];
  offline: string[];
  idle: string[];
  stopped: string[];
  hottestC: number | null;
  hottestMiner: string;
}

export interface MiningStatus {
  version: string;
  demo: boolean;
  /** Seconds between the dashboard's readings */
  poll: number;
  summary: MiningSummary;
  miners: Miner[];
}

export type MinerAction = 'stop' | 'resume' | 'clear';

export class MiningError extends Error {
  constructor(
    message: string,
    /** The dashboard no longer knows this app's key: pairing again is the way out */
    readonly unpaired = false,
  ) {
    super(message);
  }
}

const STATES: ReadonlySet<string> = new Set(['mining', 'fault', 'stopped', 'offline', 'idle', 'pending']);

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function nums(v: unknown): number[] {
  return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)) : [];
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function strs(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Seconds or milliseconds since 1970 as milliseconds. */
function millis(v: unknown): number | null {
  const n = num(v);
  return n == null ? null : n > 1e12 ? n : n * 1000;
}

function parseMiner(raw: unknown): Miner | null {
  const m = obj(raw);
  const id = str(m.id);
  if (!id) return null;
  const s = obj(m.status);
  const state = str(s.state);
  return {
    id,
    name: str(m.name) || 'KD Box',
    host: str(m.host),
    status: {
      state: (STATES.has(state) ? state : 'pending') as MinerState,
      fault: str(s.fault),
      error: str(s.error),
      hashNow: num(s.hash_now),
      hashAvg: num(s.hash_avg),
      accepted: num(s.accepted),
      rejected: num(s.rejected),
      hwErrors: num(s.hw_errors),
      elapsed: num(s.elapsed),
      temps: nums(s.temps),
      fans: nums(s.fans),
      pool: str(s.pool),
      worker: str(s.worker),
      checked: millis(s.checked),
    },
    history: (Array.isArray(m.history) ? m.history : [])
      .filter((p): p is [number, number] => Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number')
      .map(([t, v]) => [millis(t)!, v] as [number, number]),
  };
}

/** The dashboard's status answer, read defensively: a field it leaves out shows as unknown. */
export function parseMiningStatus(body: string): MiningStatus {
  let o: Record<string, unknown>;
  try {
    o = obj(JSON.parse(body));
  } catch {
    throw new MiningError('The dashboard sent something other than miners. Is it the KD Box Dashboard, 0.2.0 or later?');
  }
  if (!Array.isArray(o.miners)) throw new MiningError('The dashboard sent no list of miners. Is it the KD Box Dashboard, 0.2.0 or later?');
  const sum = obj(o.summary);
  const miners = o.miners.map(parseMiner).filter((m): m is Miner => m != null);
  return {
    version: str(o.version),
    demo: o.demo === true,
    poll: num(o.poll) ?? 10,
    summary: {
      miners: num(sum.miners) ?? miners.length,
      mining: num(sum.mining) ?? miners.filter((m) => m.status.state === 'mining').length,
      pending: num(sum.pending) ?? 0,
      hashrateGhs: num(sum.hashrate_ghs) ?? miners.reduce((a, m) => a + (m.status.state === 'mining' ? (m.status.hashNow ?? 0) : 0), 0),
      fault: strs(sum.fault),
      offline: strs(sum.offline),
      idle: strs(sum.idle),
      stopped: strs(sum.stopped),
      hottestC: num(sum.hottest_c),
      hottestMiner: str(sum.hottest_miner),
    },
    miners,
  };
}

/** GH/s as [number, unit]: 1.54 TH/s from 1,543 GH/s. */
export function formatHashrate(ghs: number | null): [string, string] {
  if (ghs == null) return ['-', ''];
  if (ghs >= 1000) return [(ghs / 1000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), 'TH/s'];
  return [Math.round(ghs).toLocaleString('en-US'), 'GH/s'];
}

/** Seconds as 3d 4h, 5h 12m or 9m. */
export function formatUptime(s: number | null): string {
  if (s == null) return '-';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

/** Where the conversion script stops a box, and where the dashboard starts warning. */
export const HOT_CHIP_C = 78;
