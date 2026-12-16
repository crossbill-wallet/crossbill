// What the Crossbill server lets the page ask of the node and the Lightning node. The page is signed in, but the
// server still holds the keys to both, so it passes on only what the app itself does: a page with a script
// slipped into it gets no further than the app would go.

/** The Knots RPC methods the app calls (src/core/sync.ts, rpc.ts and the model). Nothing that spends or exports keys. */
export const RPC_METHODS: ReadonlySet<string> = new Set([
  'createwallet',
  'estimatesmartfee',
  'getblockchaininfo',
  'getblockheader',
  'getdeploymentinfo',
  'getmempoolentry',
  'getmempoolinfo',
  'getnetworkinfo',
  'gettransaction',
  'gettxout',
  'getwalletinfo',
  'importdescriptors',
  'listdescriptors',
  'listsinceblock',
  'listwallets',
  'loadwallet',
  'sendrawtransaction',
  'testmempoolaccept',
]);

/** The only wallet the app opens on the node: the watch-only one desktop Shrike shares (src/core/sync.ts). */
export const RPC_WALLET = 'cormorant';

export class PolicyError extends Error {
  readonly code: string;
  constructor(message: string, code = 'not-allowed') {
    super(message);
    this.code = code;
  }
}

/** The RPC path the page asked for, checked: the node itself, or the cormorant wallet. */
export function rpcPath(pathname: string): string {
  if (pathname === '/' || pathname === '') return '/';
  if (pathname === `/wallet/${RPC_WALLET}`) return pathname;
  throw new PolicyError('Crossbill only uses the node and its cormorant wallet');
}

/** The methods in a JSON-RPC body (one call or a batch), each checked against the list. */
export function checkRpcBody(body: string, extra: readonly string[]): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new PolicyError('Not a JSON-RPC request');
  }
  const calls = Array.isArray(parsed) ? parsed : [parsed];
  if (calls.length === 0 || calls.length > 1000) throw new PolicyError('Not a JSON-RPC request');
  for (const c of calls) {
    const method = (c as { method?: unknown } | null)?.method;
    if (typeof method !== 'string') throw new PolicyError('Not a JSON-RPC request');
    if (!RPC_METHODS.has(method) && !extra.includes(method)) throw new PolicyError(`Crossbill doesn’t use the node’s ${method} call`);
    // The app makes and opens one wallet on the node, the watch-only cormorant, and no other
    if ((method === 'createwallet' || method === 'loadwallet') && !extra.includes(method)) {
      const params = (c as { params?: unknown }).params;
      const name = Array.isArray(params) ? params[0] : (params as { wallet_name?: unknown; filename?: unknown } | null)?.wallet_name ?? (params as { filename?: unknown } | null)?.filename;
      if (name !== RPC_WALLET) throw new PolicyError(`Crossbill only makes and opens the ${RPC_WALLET} wallet`);
    }
  }
}

/** Lightning Fork calls that move money. They go through only while Lightning payments are on for this server. */
export const LIGHTNING_SPENDING: ReadonlySet<string> = new Set(['/api/v1/lightning/pay', '/api/v1/pay/bitcoin-invoice', '/api/v1/onchain/send']);

export function lightningPath(pathname: string): string {
  if (!/^\/api\/v1\/[A-Za-z0-9/_.-]*$/.test(pathname) || pathname.includes('..')) throw new PolicyError('Not a call of Lightning Fork’s mobile API');
  return pathname;
}

/**
 * The answer the page gets for a payment while payments are off: a refusal in the node's own form (409), which the
 * app takes as "nothing was sent, and nothing will be" (isDefiniteRefusal in src/core/lfapi.ts), so it never asks
 * about the payment again as if its answer had been lost.
 */
export function paymentsOffAnswer(): { status: number; body: string } {
  return {
    status: 409,
    body: JSON.stringify({
      error: 'Paying is turned off for Crossbill on this server. Turn on Lightning payments in Crossbill’s actions on StartOS to pay from here.',
      code: 'payments_off',
    }),
  };
}

/** Headers passed on to Lightning Fork. Anything else from the page is dropped. */
export const LIGHTNING_HEADERS: ReadonlySet<string> = new Set(['accept', 'authorization', 'content-type', 'x-lf-capabilities']);

/** The KD Box Dashboard calls the Mining tab makes (src/core/kdbox.ts), and nothing else of the dashboard. */
export const MINING_PATHS: ReadonlySet<string> = new Set(['/api/mining/v1/pair', '/api/mining/v1/status', '/api/mining/v1/action', '/api/mining/v1/unpair']);

export function miningPath(pathname: string): string {
  if (!MINING_PATHS.has(pathname)) throw new PolicyError('Not a call of the KD Box Dashboard’s API for Crossbill');
  return pathname;
}

/** Headers passed on to the KD Box Dashboard. Anything else from the page is dropped. */
export const MINING_HEADERS: ReadonlySet<string> = new Set(['accept', 'authorization', 'content-type']);

// ------------------------------------------------------------------------------------------- Swap on DEX
//
// BasicSwap has one password and no narrower key, so on this server the list below is the narrowing: the page can
// ask BasicSwap only what Swap on DEX asks (src/core/basicswap.ts). Its seed export, its settings, its rules for
// accepting bids (which the page may read and not change) and every other page of it stay out of the page's reach,
// whatever script runs there.

/** A v3 onion, the only kind of address the server will carry Swap on DEX requests to. */
export const SWAP_ONION = /^[a-z2-7]{56}\.onion$/;

const SWAP_ID = '[0-9a-f]{56}';
const SWAP_TICKER = '[A-Z0-9_]{2,16}';

/**
 * Reading, and signing in. GET or POST as BasicSwap takes them. Taking one of the node's own offers off the order
 * book is here too: it moves nothing and only narrows what can happen, so it is never switched off.
 */
const SWAP_READS: readonly RegExp[] = [
  /^\/login$/,
  /^\/json\/login$/,
  /^\/json\/coins$/,
  /^\/json\/offers$/,
  new RegExp(`^/json/offers/${SWAP_ID}$`),
  /^\/json\/sentoffers$/,
  new RegExp(`^/json/revokeoffer/${SWAP_ID}$`),
  /^\/json\/automationstrategies$/,
  /^\/json\/bids$/,
  /^\/json\/sentbids$/,
  /^\/json\/bids\/plan$/,
  new RegExp(`^/json/bids/${SWAP_ID}/states$`),
  /^\/json\/walletbalances$/,
  new RegExp(`^/json/wallets/${SWAP_TICKER}$`),
  new RegExp(`^/json/wallets/${SWAP_TICKER}/nextdepositaddr$`),
  /^\/json\/coinprices$/,
  /^\/json\/unlock$/,
  /^\/json\/lock$/,
];

/**
 * What moves coins, commits them or gives a swap up: a bid, a Smart Buy, a withdrawal, a new offer, and one bid's
 * own path, where a bid on the node's offer is accepted and a swap is abandoned. These go through only while Swap
 * spending is on for this server.
 */
const SWAP_SPENDS: readonly RegExp[] = [
  /^\/json\/bids\/new$/,
  /^\/json\/bids\/bulk$/,
  /^\/json\/offers\/new$/,
  new RegExp(`^/json/wallets/${SWAP_TICKER}/withdraw$`),
  new RegExp(`^/json/bids/${SWAP_ID}$`),
];

/** The BasicSwap path the page asked for, checked, and whether it is one that spends. */
export function swapPath(pathname: string): { path: string; spends: boolean } {
  if (SWAP_READS.some((r) => r.test(pathname))) return { path: pathname, spends: false };
  if (SWAP_SPENDS.some((r) => r.test(pathname))) return { path: pathname, spends: true };
  throw new PolicyError('Not a call Swap on DEX makes of BasicSwap');
}

/**
 * The answer the page gets for a bid, an offer or a withdrawal while spending is off: an error in BasicSwap's own form
 * ({ error } with status 200), which the app takes as the node's refusal, so it knows nothing was sent and
 * keeps no "no answer came back" note for it.
 */
export function swapSpendingOffAnswer(): { status: number; body: string } {
  return {
    status: 200,
    body: JSON.stringify({ error: 'Swap spending is turned off for Crossbill on this server. Turn on Swap spending in Crossbill’s actions on StartOS to bid, post offers or withdraw from here.' }),
  };
}

/** Headers passed on to BasicSwap. The session travels as a cookie; anything else from the page is dropped. */
export const SWAP_HEADERS: ReadonlySet<string> = new Set(['accept', 'content-type', 'cookie']);

/** The price comes from this host only (src/core/price.ts), and only its public API. */
export const PRICE_HOST = 'xbt.live';

export function pricePath(url: URL): string {
  if (url.protocol !== 'https:' || url.hostname !== PRICE_HOST || url.port) throw new PolicyError('Prices come from xbt.live only');
  if (!/^\/api\/[A-Za-z0-9/_.-]*$/.test(url.pathname) || url.pathname.includes('..')) throw new PolicyError('Not a call of xbt.live’s public API');
  return `${url.pathname}${url.search}`;
}
