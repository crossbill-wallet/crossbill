// Swap on DEX's controller (src/app/swap.ts) against a pretend BasicSwap (tools/bsx-mock): pairing and what it
// keeps, where requests may go, reading, the node's lock, the duress session, the app locking, the place and typed
// values that are kept in memory while the person is away on another tab, and the node's own offers with the bids
// other people place on them.

import { describe, expect, it } from 'vitest';
import { BSX_COOKIE, bsxOfferStatus, type BsxHttpRequest } from '../src/core/basicswap';
import { SWAP_ACTIVITY_PAGE, SWAP_FILE, SWAP_OFFER_HOURS, SWAP_PASSWORD_KEY, SWAP_PLAN_FRESH_MS, SWAP_UNSURE_FILE, SwapController, type SwapHost, type SwapOfferTerms } from '../src/app/swap';
import { MockBasicSwap } from '../tools/bsx-mock/mock';

const ONION = `https://${'a'.repeat(56)}.onion`;

function setup(o: { node?: ConstructorParameters<typeof MockBasicSwap>[0]; server?: boolean; tor?: boolean } = {}) {
  const node = new MockBasicSwap(o.node);
  const world = {
    vault: new Map<string, string>(),
    files: new Map<string, unknown>(),
    sent: [] as { req: BsxHttpRequest; tor: boolean }[],
    torStarts: 0,
    decoy: false,
    changes: 0,
    /** The node can't be reached at all */
    down: false,
    /** The StartOS server's Swap spending switch */
    serverSpending: false,
    /** The next request matching this reaches the node, and then its answer is lost */
    loseAnswerOf: null as RegExp | null,
    /** Two-factor is on, and this is the code that passes */
    code: null as string | null,
    /** Face ID says no */
    refusePresence: false,
    /** Each approval asked for, in order */
    asked: [] as string[],
    now: 1_797_000_000_000,
  };
  const host: SwapHost = {
    http: async (req, tor) => {
      world.sent.push({ req, tor });
      if (world.down) throw new Error('The request timed out.');
      const u = new URL(req.url);
      const res = await node.handle({ method: req.method, path: u.pathname + u.search, headers: req.headers, body: req.body });
      if (world.loseAnswerOf?.test(u.pathname)) {
        world.loseAnswerOf = null;
        throw new Error('The request timed out.');
      }
      return res;
    },
    vaultGet: async (key) => world.vault.get(key) ?? null,
    vaultSet: async (key, value) => void world.vault.set(key, value),
    vaultDelete: async (key) => void world.vault.delete(key),
    readJson: async <T>(name: string) => (world.files.get(name) as T | undefined) ?? null,
    writeJson: async (name, value) => void world.files.set(name, JSON.parse(JSON.stringify(value))),
    removeJson: async (name) => void world.files.delete(name),
    torAvailable: () => o.tor ?? true,
    ensureTor: async () => void world.torStarts++,
    viaServer: () => o.server ?? false,
    ...(o.server ? { spendingAllowed: async () => world.serverSpending } : {}),
    inDecoy: () => world.decoy,
    confirmPresence: async (reason) => {
      world.asked.push(reason);
      if (world.refusePresence) throw new Error('Cancelled');
    },
    checkSecondFactor: async (code) => {
      if (world.code != null && code !== world.code) throw new Error('That code isn’t right.');
    },
    changed: () => void world.changes++,
    now: () => world.now,
  };
  return { node, world, host, swap: new SwapController(host) };
}

async function paired(o: Parameters<typeof setup>[0] = {}) {
  const s = setup(o);
  await s.swap.pair(ONION, 'website-password');
  await s.swap.refresh();
  return s;
}

describe('pairing', () => {
  it('signs in before keeping anything, then keeps the address in a file and the password in the Keychain', async () => {
    const { swap, world } = await paired();
    expect(swap.paired).toBe(true);
    expect(world.files.get(SWAP_FILE)).toEqual({ base: ONION, pairedAt: world.now });
    expect(world.vault.get(SWAP_PASSWORD_KEY)).toBe('website-password');
    expect(JSON.stringify(world.files.get(SWAP_FILE))).not.toContain('website-password');
    expect(swap.state.coins.find((c) => c.shown === 'XBT')?.id).toBe(22);
  });

  it('keeps nothing when the password is wrong', async () => {
    const { swap, world } = setup();
    await expect(swap.pair(ONION, 'wrong')).rejects.toThrow('didn’t take that password');
    expect(swap.paired).toBe(false);
    expect(world.files.size).toBe(0);
    expect(world.vault.size).toBe(0);
  });

  it('keeps nothing when the node can’t be reached', async () => {
    const { swap, world } = setup();
    world.down = true;
    await expect(swap.pair(ONION, 'website-password')).rejects.toThrow(/Can’t reach your BasicSwap/);
    expect(world.files.size).toBe(0);
    expect(world.vault.size).toBe(0);
  });

  it('asks for the onion address on the iPhone, and sends nothing to any other', async () => {
    const { swap, world } = setup();
    await expect(swap.pair('https://my-server.local', 'website-password')).rejects.toThrow(/ending in \.onion/);
    await expect(swap.pair('not an address', 'website-password')).rejects.toThrow('That isn’t a BasicSwap address');
    await expect(swap.pair(ONION, '')).rejects.toThrow('website password');
    expect(world.sent).toHaveLength(0);
  });

  it('sends every request to an onion through Tor, with Tor made ready first', async () => {
    const { world } = await paired();
    expect(world.sent.length).toBeGreaterThan(3);
    expect(world.sent.every((s) => s.tor && s.req.url.startsWith(ONION))).toBe(true);
    expect(world.torStarts).toBe(world.sent.length);
  });

  it('refuses an onion where there is no Tor', async () => {
    const { swap, world } = setup({ tor: false });
    await expect(swap.pair(ONION, 'website-password')).rejects.toThrow(/needs Tor/);
    expect(world.sent).toHaveLength(0);
  });

  it('hands the onion to the StartOS server to reach, with no Tor on this side', async () => {
    const { swap, world } = setup({ server: true, tor: false });
    await swap.pair(ONION, 'website-password');
    await swap.refresh();
    expect(swap.paired).toBe(true);
    expect(world.sent.length).toBeGreaterThan(0);
    expect(world.sent.every((s) => !s.tor && s.req.url.startsWith(ONION))).toBe(true);
    expect(world.torStarts).toBe(0);
  });

  it('says when the StartOS server’s Swap spending is off, and notices when it is turned on', async () => {
    const { swap, world } = setup({ server: true, tor: false });
    await swap.pair(ONION, 'website-password');
    await swap.refresh();
    await Promise.resolve();
    expect(swap.state.spendingOff).toBe(true);
    world.serverSpending = true;
    await swap.refresh();
    await Promise.resolve();
    expect(swap.state.spendingOff).toBe(false);
    // The iPhone has no such switch
    const phone = await paired();
    expect(phone.swap.state.spendingOff).toBe(false);
  });

  it('takes the onion address only on the StartOS server too', async () => {
    const { swap, world } = setup({ server: true, tor: false });
    await expect(swap.pair('https://my-server.local', 'website-password')).rejects.toThrow(/ending in \.onion/);
    await expect(swap.pair('http://127.0.0.1:12700', 'website-password')).rejects.toThrow(/ending in \.onion/);
    expect(world.sent).toHaveLength(0);
  });

  it('comes back paired after a restart, reading the password from the Keychain only when it is needed', async () => {
    const first = await paired();
    const again = new SwapController(first.host);
    await again.init();
    expect(again.paired).toBe(true);
    first.world.sent.length = 0;
    await again.refresh();
    const login = first.world.sent.find((s) => s.req.url.endsWith('/login'))!;
    expect(JSON.parse(login.req.body)).toEqual({ password: 'website-password' });
    expect(again.state.balances).toHaveLength(6);
  });

  it('ignores a pairing file whose address isn’t one', async () => {
    const { swap, world } = setup();
    world.files.set(SWAP_FILE, { base: 'javascript:alert(1)', pairedAt: 1 });
    await swap.init();
    expect(swap.paired).toBe(false);
  });

  it('forgets everything on unpairing', async () => {
    const { swap, world } = await paired();
    swap.setDraft('buy.amount', '0.5');
    await swap.unpair();
    expect(swap.paired).toBe(false);
    expect(world.files.size).toBe(0);
    expect(world.vault.size).toBe(0);
    expect(swap.draft('buy.amount')).toBe('');
    expect(swap.state.balances).toHaveLength(0);
  });
});

describe('reading', () => {
  it('reads balances, prices, bids and the book for XBT paid with BTC', async () => {
    const s = setup();
    s.node.fund('BTC', '0.015');
    const cheap = s.node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    s.node.addOffer('BTCB2', 'BTC', '0.5', '0.00394');
    s.node.addOffer('BTCB2', 'XMR', '1', '1.1');
    await s.swap.pair(ONION, 'website-password');
    await s.swap.refresh();
    const st = s.swap.state;
    expect(st.walletsOpen).toBe(true);
    expect(st.error).toBeNull();
    expect(st.offers.map((o) => o.rate)).toEqual(['0.00382', '0.00394']);
    expect(st.offers[0].id).toBe(cheap);
    expect(st.balances.find((b) => b.ticker === 'BTC')?.balance).toBe('0.015');
    expect(st.prices.BTCB2).toBe('184.2');
    expect(st.updatedAt).toBe(s.world.now);
    expect(s.swap.coin('Bitcoin Blake2b')?.shown).toBe('XBT');
  });

  it('leaves out Litecoin’s MWEB balance, which is a second face of Litecoin and not a wallet of its own', async () => {
    const s = await paired({ node: { mweb: true } });
    expect(s.swap.state.balances.map((b) => b.name)).toEqual(['Bitcoin Blake2b', 'Bitcoin', 'Litecoin', 'Monero', 'Ethereum', 'USDC (Arc)']);
    expect(new Set(s.swap.state.balances.map((b) => b.id)).size).toBe(6);
  });

  it('puts XBT first among the wallets and the coins to choose from, and leaves the rest in the node’s order', async () => {
    const s = await paired();
    expect(s.swap.state.balances.map((b) => b.shown)).toEqual(['XBT', 'BTC', 'LTC', 'XMR', 'ETH', 'USDC']);
    expect(s.swap.state.coins.map((c) => c.shown)).toEqual(['XBT', 'BTC', 'LTC', 'XMR', 'ETH', 'USDC']);
    // The same after the app locked and read everything again
    s.swap.forgetSession();
    await s.swap.refresh();
    expect(s.swap.state.balances[0].shown).toBe('XBT');
  });

  it('says which wallets have coins on their way in, for as long as they are unconfirmed', async () => {
    const s = await paired();
    expect(s.swap.incoming).toEqual([]);
    s.node.incoming('BTCB2', '0.5');
    await s.swap.refresh();
    expect(s.swap.incoming.map((b) => [b.shown, b.pending])).toEqual([['XBT', '0.5']]);
    s.node.incoming('XMR', '1.25');
    await s.swap.refresh();
    expect(s.swap.incoming.map((b) => b.shown)).toEqual(['XBT', 'XMR']);
    // Confirmed: the balance has them and nothing is on its way
    s.node.incoming('BTCB2', '0');
    s.node.incoming('XMR', '0');
    s.node.fund('BTCB2', '0.5');
    await s.swap.refresh();
    expect(s.swap.incoming).toEqual([]);
    expect(s.swap.state.balances[0]).toMatchObject({ shown: 'XBT', balance: '0.5' });
  });

  it('reads another pair’s book when the pair changes', async () => {
    const s = await paired();
    s.node.addOffer('BTCB2', 'XMR', '1', '1.1');
    await s.swap.setPair({ receive: 22, pay: 6 });
    expect(s.swap.state.offers.map((o) => o.coinTo)).toEqual(['Monero']);
    await s.swap.setPair({ receive: 22, pay: 22 });
    expect(s.swap.state.pair).toEqual({ receive: 22, pay: 6 });
  });

  it('shares one reading between calls that overlap', async () => {
    const s = await paired();
    s.world.sent.length = 0;
    await Promise.all([s.swap.refresh(), s.swap.refresh(), s.swap.refresh()]);
    expect(s.world.sent.filter((x) => x.req.url.endsWith('/json/walletbalances'))).toHaveLength(1);
  });

  it('says in words why a reading failed, and keeps what it had', async () => {
    const s = await paired();
    s.world.down = true;
    await s.swap.refresh();
    expect(s.swap.state.error).toContain('Can’t reach your BasicSwap');
    expect(s.swap.state.balances).toHaveLength(6);
    expect(s.swap.state.needsPairing).toBeNull();
    s.world.down = false;
    await s.swap.refresh();
    expect(s.swap.state.error).toBeNull();
  });

  it('asks for pairing again when the node’s password was changed', async () => {
    const s = await paired();
    s.node.password = 'rotated';
    s.node.expireSessions();
    await s.swap.refresh();
    expect(s.swap.state.needsPairing).toContain('didn’t take that password');
    expect(s.swap.paired).toBe(true);
  });

  it('reads one offer and one wallet', async () => {
    const s = setup();
    s.node.fund('BTC', '0.015');
    const offer = s.node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    await s.swap.pair(ONION, 'website-password');
    await s.swap.refresh();
    expect((await s.swap.offer(offer))?.amountFrom).toBe('0.25');
    expect((await s.swap.wallet('BTC')).depositAddress).toBe('pretend-btc-address');
  });

  it('asks the node for a new deposit address without asking for approval, and the wallet shows it from then on', async () => {
    const s = await paired();
    const first = (await s.swap.wallet('BTCB2')).depositAddress;
    const second = await s.swap.newAddress('BTCB2');
    expect(second).not.toBe(first);
    expect((await s.swap.wallet('BTCB2')).depositAddress).toBe(second);
    expect(await s.swap.newAddress('BTCB2')).not.toBe(second);
    // Another wallet's address is untouched, and nothing was asked of the person
    expect((await s.swap.wallet('BTC')).depositAddress).toBe('pretend-btc-address');
    expect(s.world.asked).toEqual([]);
  });

  it('gives the node’s reason when it can’t make an address, and makes none in a duress session', async () => {
    const s = await paired({ node: { locked: true } });
    await expect(s.swap.newAddress('BTCB2')).rejects.toThrow(/must be unlocked/);
    const t = await paired();
    t.world.decoy = true;
    t.world.sent.length = 0;
    await expect(t.swap.newAddress('BTCB2')).rejects.toThrow('isn’t paired');
    expect(t.world.sent).toHaveLength(0);
  });
});

describe('Activity', () => {
  /** A node with `n` bids of its own, the newest last placed. */
  async function withBids(n: number) {
    const s = setup();
    s.node.fund('BTC', '10');
    const offer = s.node.addOffer('BTCB2', 'BTC', '1000', '0.00382', { minBid: '0.001' });
    const ids: string[] = [];
    for (let i = 0; i < n; i++) ids.push(s.node.addBid(offer, '0.01'));
    await s.swap.pair(ONION, 'website-password');
    await s.swap.refresh();
    return { ...s, ids: ids.reverse() };
  }
  const shownIds = (s: { swap: SwapController }) => s.swap.state.bids.slice(0, s.swap.state.activityShown).map((b) => b.id);

  it('shows the ten newest swaps, and ten more each time more are asked for', async () => {
    const s = await withBids(25);
    expect(SWAP_ACTIVITY_PAGE).toBe(10);
    expect(shownIds(s)).toEqual(s.ids.slice(0, 10));
    expect(s.swap.moreActivity).toBe(true);
    await s.swap.showMoreActivity();
    expect(shownIds(s)).toEqual(s.ids.slice(0, 20));
    expect(s.swap.moreActivity).toBe(true);
    await s.swap.showMoreActivity();
    expect(shownIds(s)).toEqual(s.ids);
    expect(s.swap.moreActivity).toBe(false);
  });

  it('has nothing more to load when there are ten swaps or fewer', async () => {
    const s = await withBids(10);
    expect(shownIds(s)).toHaveLength(10);
    expect(s.swap.moreActivity).toBe(false);
    expect((await withBids(0)).swap.moreActivity).toBe(false);
  });

  it('reads further back from the node only when the swaps in hand run out', async () => {
    const s = await withBids(75);
    const reads = () => s.world.sent.filter((x) => x.req.url.endsWith('/json/sentbids') && !/"limit":1[,}]/.test(x.req.body)).length;
    const before = reads();
    for (let i = 0; i < 4; i++) await s.swap.showMoreActivity();
    // Fifty show, from the first reading
    expect(shownIds(s)).toEqual(s.ids.slice(0, 50));
    expect(reads()).toBe(before);
    await s.swap.showMoreActivity();
    expect(shownIds(s)).toEqual(s.ids.slice(0, 60));
    expect(reads()).toBe(before + 1);
    expect(s.swap.moreActivity).toBe(true);
    await s.swap.showMoreActivity();
    await s.swap.showMoreActivity();
    expect(shownIds(s)).toEqual(s.ids);
    expect(s.swap.moreActivity).toBe(false);
  });

  it('keeps showing as many after a new reading, and goes back to ten when the app locks', async () => {
    const s = await withBids(25);
    await s.swap.showMoreActivity();
    await s.swap.refresh();
    expect(shownIds(s)).toEqual(s.ids.slice(0, 20));
    s.swap.forgetSession();
    await s.swap.refresh();
    expect(shownIds(s)).toEqual(s.ids.slice(0, 10));
    expect(s.swap.moreActivity).toBe(true);
  });
});

describe('the node’s lock', () => {
  it('shows closed wallets as closed, with balances still read and no error', async () => {
    const s = await paired({ node: { locked: true } });
    expect(s.swap.state.walletsOpen).toBe(false);
    expect(s.swap.state.error).toBeNull();
    expect(s.swap.state.balances).toHaveLength(6);
    expect(s.swap.state.offers).toHaveLength(0);
  });

  it('opens them with the password it already holds on the StartOS package', async () => {
    const s = await paired({ node: { locked: true } });
    s.node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    expect(await s.swap.openWallets()).toBe(true);
    await s.swap.refresh();
    expect(s.swap.state.walletsOpen).toBe(true);
    expect(s.swap.state.offers).toHaveLength(1);
  });

  it('says when this BasicSwap wants its wallet password instead, and opens with that', async () => {
    const s = await paired({ node: { locked: true, startosSignIn: false } });
    expect(await s.swap.openWallets()).toBe(false);
    expect(s.swap.state.walletsOpen).toBe(false);
    await expect(s.swap.openWalletsWith('wrong')).rejects.toThrow('Invalid password');
    await s.swap.openWalletsWith('wallet-password');
    expect(s.swap.state.walletsOpen).toBe(true);
  });
});

describe('a duress session', () => {
  it('shows nothing paired, reads nothing and pairs nothing', async () => {
    const s = await paired();
    s.world.decoy = true;
    s.world.sent.length = 0;
    expect(s.swap.paired).toBe(false);
    await s.swap.refresh();
    await expect(s.swap.wallet('BTC')).rejects.toThrow('isn’t paired');
    await expect(s.swap.pair(ONION, 'website-password')).rejects.toThrow('isn’t available right now');
    expect(s.world.sent).toHaveLength(0);
  });
});

describe('when the app locks', () => {
  it('drops the session and the password from memory, and signs in afresh afterwards', async () => {
    const s = await paired();
    s.swap.forgetSession();
    s.world.sent.length = 0;
    await s.swap.refresh();
    expect(s.world.sent[0].req.url.endsWith('/login')).toBe(true);
    expect(s.world.sent.slice(1).every((x) => x.req.headers.Cookie?.startsWith(`${BSX_COOKIE}=`))).toBe(true);
    expect(s.swap.paired).toBe(true);
  });

  it('forgets the place and what was typed', async () => {
    const s = await paired();
    s.swap.setSection('wallets');
    s.swap.open({ screen: 'wallet', ticker: 'BTCB2' });
    s.swap.setDraft('withdraw.address', 'bc1qexample');
    s.swap.forgetSession();
    expect(s.swap.place).toEqual({ screen: 'home' });
    expect(s.swap.state.section).toBe('buy');
    expect(s.swap.draft('withdraw.address')).toBe('');
  });
});

describe('the place kept while away', () => {
  it('opens screens over home and closes back to it', async () => {
    const { swap } = await paired();
    expect(swap.place).toEqual({ screen: 'home' });
    swap.setSection('activity');
    swap.open({ screen: 'bid', id: 'ab'.repeat(28) });
    expect(swap.place).toEqual({ screen: 'bid', id: 'ab'.repeat(28) });
    expect(swap.back()).toBe(true);
    expect(swap.place).toEqual({ screen: 'home' });
    expect(swap.state.section).toBe('activity');
    expect(swap.back()).toBe(false);
  });

  it('puts the box up for every way out, and does nothing until it is answered', async () => {
    const { swap } = await paired();
    swap.setSection('wallets');
    swap.open({ screen: 'wallet', ticker: 'BTCB2' });
    swap.setDraft('withdraw.amount', '0.25');
    swap.askToLeave('home');
    expect(swap.state.leaving).toBe('home');
    expect(swap.place).toEqual({ screen: 'wallet', ticker: 'BTCB2' });
    swap.stay();
    expect(swap.state.leaving).toBeNull();
    expect(swap.leave()).toBeNull();
  });

  it('keeps the screen and what was typed when the person leaves and comes back', async () => {
    const { swap } = await paired();
    swap.setSection('wallets');
    swap.open({ screen: 'wallet', ticker: 'BTCB2' });
    swap.setDraft('withdraw.address', 'bc1qexample');
    swap.setDraft('withdraw.amount', '0.25');
    swap.askToLeave('home');
    expect(swap.leave()).toBe('home');
    expect(swap.state.leaving).toBeNull();
    // Away on the Wallet tab, then back through "Swap on DEX"
    expect(swap.place).toEqual({ screen: 'wallet', ticker: 'BTCB2' });
    expect(swap.state.section).toBe('wallets');
    expect(swap.draft('withdraw.address')).toBe('bc1qexample');
    expect(swap.draft('withdraw.amount')).toBe('0.25');
  });

  it('forgets a typed value that was cleared', async () => {
    const { swap } = await paired();
    swap.setDraft('buy.amount', '0.5');
    swap.setDraft('buy.amount', '');
    expect(swap.draft('buy.amount')).toBe('');
  });
});

/** A paired node with BTC to spend and three offers of XBT, cheapest first. */
async function market() {
  const s = setup();
  s.node.fund('BTC', '0.015');
  s.node.fund('BTCB2', '1.25');
  s.node.fund('XMR', '2.4');
  const offers = [s.node.addOffer('BTCB2', 'BTC', '0.25', '0.00382', { minBid: '0.05' }), s.node.addOffer('BTCB2', 'BTC', '0.15', '0.00387'), s.node.addOffer('BTCB2', 'BTC', '0.4', '0.00394')];
  await s.swap.pair(ONION, 'website-password');
  await s.swap.refresh();
  return { ...s, offers };
}

const moneyCalls = (sent: { req: BsxHttpRequest }[]) => sent.filter((x) => /\/json\/bids\/(new|bulk)$|\/withdraw$/.test(x.req.url));

describe('placing a bid', () => {
  it('asks for approval, places the bid, and shows it in the node’s bids', async () => {
    const s = await market();
    const out = await s.swap.placeBid({ offerId: s.offers[0], amount: '0.1' });
    expect(out.kind).toBe('done');
    expect(s.world.asked).toEqual(['Bid for 0.1 XBT']);
    expect(s.node.bids).toHaveLength(1);
    await s.swap.refresh();
    expect(s.swap.state.bids[0]).toMatchObject({ amountFrom: '0.1', state: 'Sent' });
    expect(s.world.files.has(SWAP_UNSURE_FILE)).toBe(false);
    expect(s.swap.state.unsure).toBeNull();
  });

  it('sends nothing when the two-factor code is wrong, or Face ID says no', async () => {
    const s = await market();
    s.world.code = '123456';
    await expect(s.swap.placeBid({ offerId: s.offers[0], amount: '0.1', code: '000000' })).rejects.toThrow('That code isn’t right.');
    expect(s.world.asked).toHaveLength(0);
    s.world.refusePresence = true;
    await expect(s.swap.placeBid({ offerId: s.offers[0], amount: '0.1', code: '123456' })).rejects.toThrow('Cancelled');
    expect(moneyCalls(s.world.sent)).toHaveLength(0);
    expect(s.node.bids).toHaveLength(0);
    expect(s.world.files.has(SWAP_UNSURE_FILE)).toBe(false);
  });

  it('refuses an amount outside what the offer takes, before asking for anything', async () => {
    const s = await market();
    await expect(s.swap.placeBid({ offerId: s.offers[0], amount: '0.01' })).rejects.toThrow('The least this offer takes is 0.05.');
    await expect(s.swap.placeBid({ offerId: s.offers[0], amount: '0.3' })).rejects.toThrow('This offer has 0.25 to sell.');
    await expect(s.swap.placeBid({ offerId: s.offers[0], amount: '' })).rejects.toThrow('Enter an amount.');
    await expect(s.swap.placeBid({ offerId: 'ab'.repeat(28), amount: '0.1' })).rejects.toThrow('That offer is gone');
    expect(s.world.asked).toHaveLength(0);
    expect(moneyCalls(s.world.sent)).toHaveLength(0);
  });

  it('passes on the node’s refusal and leaves no note behind', async () => {
    const s = await market();
    s.node.fund('BTC', '0');
    await expect(s.swap.placeBid({ offerId: s.offers[0], amount: '0.1' })).rejects.toThrow('Insufficient funds: Bitcoin');
    expect(s.swap.state.unsure).toBeNull();
    expect(s.world.files.has(SWAP_UNSURE_FILE)).toBe(false);
  });

  it('keeps a note when the answer is lost, never sends again, and blocks the next send until it is cleared', async () => {
    const s = await market();
    s.world.loseAnswerOf = /\/json\/bids\/new$/;
    const out = await s.swap.placeBid({ offerId: s.offers[0], amount: '0.1' });
    expect(out.kind).toBe('unsure');
    expect(s.swap.state.unsure).toMatchObject({ kind: 'bid', what: 'a bid for 0.1 XBT' });
    expect(s.world.files.get(SWAP_UNSURE_FILE)).toMatchObject({ kind: 'bid', what: 'a bid for 0.1 XBT' });
    expect(moneyCalls(s.world.sent)).toHaveLength(1);
    // The bid did reach the node, and Activity shows it
    await s.swap.refresh();
    expect(s.swap.state.bids).toHaveLength(1);
    await expect(s.swap.placeBid({ offerId: s.offers[1], amount: '0.1' })).rejects.toThrow('has no answer yet');
    expect(moneyCalls(s.world.sent)).toHaveLength(1);
    await s.swap.clearUnsure();
    expect(s.world.files.has(SWAP_UNSURE_FILE)).toBe(false);
    expect((await s.swap.placeBid({ offerId: s.offers[1], amount: '0.1' })).kind).toBe('done');
  });

  it('shows the note again after the app was closed in the middle of a send', async () => {
    const s = await market();
    s.world.files.set(SWAP_UNSURE_FILE, { kind: 'withdraw', what: 'a withdrawal of 0.4 BTC', at: 1 });
    const again = new SwapController(s.host);
    await again.init();
    expect(again.state.unsure?.what).toBe('a withdrawal of 0.4 BTC');
  });

  it('starts one send at a time', async () => {
    const s = await market();
    const first = s.swap.placeBid({ offerId: s.offers[0], amount: '0.1' });
    await expect(s.swap.placeBid({ offerId: s.offers[1], amount: '0.1' })).rejects.toThrow('Something else is being sent');
    await first;
    expect(s.node.bids).toHaveLength(1);
  });

  it('does nothing in a duress session', async () => {
    const s = await market();
    s.world.decoy = true;
    await expect(s.swap.placeBid({ offerId: s.offers[0], amount: '0.1' })).rejects.toThrow('isn’t paired');
    await expect(s.swap.withdraw({ ticker: 'BTC', address: 'bc1qexample', amount: '0.001', feeFromAmount: false, all: false })).rejects.toThrow('isn’t paired');
    expect(s.world.asked).toHaveLength(0);
    expect(moneyCalls(s.world.sent)).toHaveLength(0);
  });
});

describe('Smart Buy', () => {
  it('plans without moving anything, then places the plan after approval', async () => {
    const s = await market();
    const planned = await s.swap.plan('0.5');
    expect(planned.plan.legs.map((l) => l.amount)).toEqual(['0.25', '0.15', '0.1']);
    expect(s.swap.state.planned?.receive).toBe('0.5');
    expect(s.node.bids).toHaveLength(0);
    expect(s.world.asked).toHaveLength(0);
    const out = await s.swap.placePlan();
    expect(out.kind).toBe('done');
    if (out.kind === 'done') expect(out.result.placed).toHaveLength(3);
    expect(s.world.asked).toEqual(['Buy 0.5 XBT']);
    expect(s.swap.state.planned).toBeNull();
    expect(new Set(s.node.bids.map((b) => b.planId)).size).toBe(1);
  });

  it('reports the parts that failed beside the ones placed', async () => {
    const s = await market();
    await s.swap.plan('0.5');
    s.node.refuseBidsOn.add(s.offers[1]);
    const out = await s.swap.placePlan();
    expect(out.kind).toBe('done');
    if (out.kind === 'done') {
      expect(out.result.placed).toHaveLength(2);
      expect(out.result.failed.map((f) => f.error)).toEqual(['Offer has no remaining amount']);
    }
  });

  it('refuses a plan that has gone stale, so the person plans again', async () => {
    const s = await market();
    await s.swap.plan('0.5');
    expect(s.swap.planFresh()).toBe(true);
    s.world.now += SWAP_PLAN_FRESH_MS + 1;
    expect(s.swap.planFresh()).toBe(false);
    await expect(s.swap.placePlan()).rejects.toThrow('Plan the buy again');
    expect(s.world.asked).toHaveLength(0);
    expect(s.node.bids).toHaveLength(0);
  });

  it('says so when nothing can fill the buy, and when there is no plan', async () => {
    const s = await market();
    await s.swap.setPair({ receive: 22, pay: 6 });
    await expect(s.swap.plan('0.5')).rejects.toThrow('No offers can fill that');
    await expect(s.swap.plan('')).rejects.toThrow('Enter how much');
    await expect(s.swap.placePlan()).rejects.toThrow('There is no buy plan');
  });

  it('drops the plan when the pair changes or the app locks', async () => {
    const s = await market();
    await s.swap.plan('0.5');
    await s.swap.setPair({ receive: 22, pay: 6 });
    expect(s.swap.state.planned).toBeNull();
    await s.swap.setPair({ receive: 22, pay: 2 });
    await s.swap.plan('0.5');
    s.swap.forgetSession();
    expect(s.swap.state.planned).toBeNull();
  });

  it('keeps a note when the plan’s answer is lost', async () => {
    const s = await market();
    await s.swap.plan('0.5');
    s.world.loseAnswerOf = /\/json\/bids\/bulk$/;
    const out = await s.swap.placePlan();
    expect(out.kind).toBe('unsure');
    expect(s.swap.state.unsure?.what).toBe('a buy of 0.5 XBT across 3 offers');
    expect(s.node.bids).toHaveLength(3);
  });
});

describe('withdrawing', () => {
  it('sends after approval and answers with the transaction id', async () => {
    const s = await market();
    const out = await s.swap.withdraw({ ticker: 'BTCB2', address: ' bc1qexample ', amount: '0.25', feeFromAmount: true, all: false });
    expect(out.kind).toBe('done');
    if (out.kind === 'done') expect(out.result).toMatch(/^[0-9a-f]{64}$/);
    expect(s.world.asked).toEqual(['Send 0.25 XBT']);
    expect(s.node.withdrawals[0]).toMatchObject({ ticker: 'BTCB2', body: { address: 'bc1qexample', value: '0.25', subfee: true } });
  });

  it('sends all of a Monero wallet', async () => {
    const s = await market();
    const out = await s.swap.withdraw({ ticker: 'XMR', address: '4Aexample', amount: '', feeFromAmount: false, all: true });
    expect(out.kind).toBe('done');
    expect(s.world.asked).toEqual(['Send all the XMR']);
    expect(s.node.withdrawals[0].body).toEqual({ address: '4Aexample', sweepall: true });
  });

  it('refuses more than the wallet holds, or no address, before asking for anything', async () => {
    const s = await market();
    await expect(s.swap.withdraw({ ticker: 'BTC', address: 'bc1qexample', amount: '0.02', feeFromAmount: false, all: false })).rejects.toThrow('This wallet holds 0.015.');
    await expect(s.swap.withdraw({ ticker: 'BTC', address: '', amount: '0.001', feeFromAmount: false, all: false })).rejects.toThrow('Enter the address');
    await expect(s.swap.withdraw({ ticker: 'BTC', address: 'bc1qexample', amount: '', feeFromAmount: false, all: false })).rejects.toThrow('Enter an amount.');
    expect(s.world.asked).toHaveLength(0);
    expect(moneyCalls(s.world.sent)).toHaveLength(0);
  });

  it('keeps a note when the answer is lost, and sends only once', async () => {
    const s = await market();
    s.world.loseAnswerOf = /\/withdraw$/;
    const out = await s.swap.withdraw({ ticker: 'BTC', address: 'bc1qexample', amount: '0.004', feeFromAmount: false, all: false });
    expect(out.kind).toBe('unsure');
    expect(s.swap.state.unsure?.what).toBe('a withdrawal of 0.004 BTC');
    expect(s.node.withdrawals).toHaveLength(1);
    expect(moneyCalls(s.world.sent)).toHaveLength(1);
  });

  it('notes closed wallets when the node says so', async () => {
    const s = await market();
    s.node.locked = true;
    await expect(s.swap.withdraw({ ticker: 'BTC', address: 'bc1qexample', amount: '0.004', feeFromAmount: false, all: false })).rejects.toThrow('must be unlocked');
    expect(s.swap.state.walletsOpen).toBe(false);
    expect(s.swap.state.unsure).toBeNull();
  });
});

describe('giving up a swap', () => {
  it('asks Face ID first, then tells the node', async () => {
    const s = await market();
    const out = await s.swap.placeBid({ offerId: s.offers[0], amount: '0.1' });
    const bidId = out.kind === 'done' ? out.result : '';
    s.world.refusePresence = true;
    await expect(s.swap.abandon(bidId)).rejects.toThrow('Cancelled');
    await s.swap.refresh();
    expect(s.swap.state.bids[0].state).toBe('Sent');
    s.world.refusePresence = false;
    await s.swap.abandon(bidId);
    await s.swap.refresh();
    expect(s.swap.state.bids[0].state).toBe('Abandoned');
    expect(s.world.asked[s.world.asked.length - 1]).toBe('Abandon this swap');
  });
});

describe('after a send', () => {
  it('goes back to the first screen, on the section that shows it, and says what happened once', async () => {
    const s = await market();
    s.swap.open({ screen: 'offers' });
    s.swap.open({ screen: 'offer', id: s.offers[0] });
    s.swap.open({ screen: 'confirm', what: { kind: 'bid', offerId: s.offers[0], amount: '0.1' } });
    s.swap.finish('activity', 'Bid placed.');
    expect(s.swap.place).toEqual({ screen: 'home' });
    expect(s.swap.state.section).toBe('activity');
    expect(s.swap.state.notice).toBe('Bid placed.');
    s.swap.clearNotice();
    expect(s.swap.state.notice).toBeNull();
  });
});

/** A reading that starts now. Every send starts one of its own, and that one is let finish first. */
async function reread(swap: SwapController) {
  await swap.refresh();
  await swap.refresh();
}

/** A paired node with XBT to sell, some BTC, and nobody else's offers. */
async function seller(o: Parameters<typeof setup>[0] = {}) {
  const s = setup(o);
  s.node.fund('BTCB2', '3.25');
  s.node.fund('BTC', '0.015');
  await s.swap.pair(ONION, 'website-password');
  await s.swap.refresh();
  return s;
}

/** One XBT for BTC, as the Offer tab starts out: filled once, up for an hour, bids accepted by the node. */
const TERMS: SwapOfferTerms = { send: 22, get: 2, amount: '1', rate: '0.00385', minBid: '', mode: 'one_time', total: '', reserve: '', hours: 1, auto: true };
/** The same, with each bid left for the person to accept. */
const BY_HAND: SwapOfferTerms = { ...TERMS, auto: false };
const offerCalls = (sent: { req: BsxHttpRequest }[]) => sent.filter((x) => x.req.url.endsWith('/json/offers/new'));
const acceptCalls = (sent: { req: BsxHttpRequest }[]) => sent.filter((x) => /\/json\/bids\/[0-9a-f]{56}$/.test(x.req.url) && x.req.body.includes('accept'));

describe('setting up an offer', () => {
  it('starts on BasicSwap’s own choices: XBT for BTC, filled once, up for an hour, bids accepted by the node', async () => {
    const { swap } = await seller();
    expect(swap.offerDraft).toEqual({ ...TERMS, amount: '', rate: '' });
    expect(SWAP_OFFER_HOURS).toEqual([1, 6, 12, 24, 48]);
  });

  it('builds the offer from what was typed and chosen, and keeps it while the person is away', async () => {
    const { swap } = await seller();
    await swap.setOfferPair({ send: 22, get: 6 });
    swap.setDraft('offer.amount', '0.5');
    swap.setDraft('offer.rate', '1.21');
    swap.setDraft('offer.min', '0.1');
    swap.setDraft('offer.mode', 'fixed_total');
    swap.setDraft('offer.total', '2');
    swap.setDraft('offer.hours', '12');
    swap.setDraft('offer.bids', 'each');
    swap.setSection('offer');
    swap.open({ screen: 'terms' });
    swap.askToLeave('home');
    expect(swap.leave()).toBe('home');
    expect(swap.place).toEqual({ screen: 'terms' });
    expect(swap.offerDraft).toEqual({ send: 22, get: 6, amount: '0.5', rate: '1.21', minBid: '0.1', mode: 'fixed_total', total: '2', reserve: '', hours: 12, auto: false });
    // A choice that isn't one of the offered ones falls back to the first
    swap.setDraft('offer.hours', '7');
    swap.setDraft('offer.mode', 'forever');
    expect(swap.offerDraft).toMatchObject({ hours: 1, mode: 'one_time' });
    swap.forgetSession();
    expect(swap.offerDraft).toMatchObject({ amount: '', rate: '', auto: true });
  });

  it('works out what an offer brings in, and a rate to start from out of the node’s own prices', async () => {
    const { swap } = await seller();
    expect(swap.offerGets(TERMS)).toBe('0.00385');
    expect(swap.offerGets({ get: 2, amount: '0.25', rate: '0.00382' })).toBe('0.000955');
    expect(swap.offerGets({ get: 2, amount: '', rate: '0.00382' })).toBeNull();
    // 184.2 dollars for an XBT, 48180 for a BTC
    expect(swap.marketRate()).toBe('0.00382316');
    await swap.setOfferPair({ send: 2, get: 22 });
    expect(swap.marketRate()).toBe('261.564');
    await swap.setOfferPair({ send: 22, get: 6 });
    expect(swap.marketRate()).toBe('1.08035');
  });

  it('has no rate to suggest without both prices', async () => {
    const s = setup();
    s.node.prices = { BTC: '48180' };
    await s.swap.pair(ONION, 'website-password');
    await reread(s.swap);
    expect(s.swap.marketRate()).toBeNull();
  });

  it('says what is wrong with terms that can’t be posted', async () => {
    const { swap } = await seller();
    const why = (t: Partial<SwapOfferTerms>) => swap.offerProblem({ ...TERMS, ...t });
    expect(why({})).toBeNull();
    expect(why({ amount: '3.25' })).toBeNull();
    expect(why({ get: 22 })).toBe('Choose two different coins.');
    expect(why({ amount: '' })).toBe('Enter how much to send.');
    expect(why({ amount: '0.123456789' })).toBe('XBT has 8 decimal places at most.');
    expect(why({ amount: '3.26' })).toBe('This wallet holds 3.25.');
    expect(why({ rate: '' })).toBe('Enter a rate.');
    expect(why({ rate: '0.000000001' })).toBe('BTC has 8 decimal places at most.');
    expect(why({ amount: '0.1', rate: '0.00000001' })).toBe('At that rate the offer brings in nothing.');
    expect(why({ minBid: 'lots' })).toBe('The smallest bid isn’t an amount.');
    expect(why({ minBid: '1.5' })).toBe('The smallest bid can’t be more than the offer sends.');
    expect(why({ minBid: '1' })).toBeNull();
    expect(why({ mode: 'fixed_total' })).toBe('Enter the total to sell.');
    expect(why({ mode: 'fixed_total', total: '0.5' })).toBe('The total to sell can’t be less than one swap sends.');
    expect(why({ mode: 'fixed_total', total: '3' })).toBeNull();
    expect(why({ mode: 'standing', reserve: 'some' })).toBe('The wallet reserve isn’t an amount.');
    expect(why({ mode: 'standing' })).toBeNull();
    expect(why({ hours: 7 })).toBe('Choose how long the offer stays up.');
  });

  it('reads the book an offer competes with: Buy’s own when the coins match, another when they don’t', async () => {
    const s = setup();
    s.node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    s.node.addOffer('BTCB2', 'XMR', '0.5', '1.19');
    s.node.addOffer('BTCB2', 'XMR', '0.5', '1.17');
    await s.swap.pair(ONION, 'website-password');
    await reread(s.swap);
    const otherBooks = () => s.world.sent.filter((x) => x.req.url.endsWith('/json/offers') && /"coin_to":6/.test(x.req.body)).length;
    expect(s.swap.competing.map((o) => o.rate)).toEqual(['0.00382']);
    expect(otherBooks()).toBe(0);
    await s.swap.setOfferPair({ send: 22, get: 6 });
    expect(s.swap.competing.map((o) => o.rate)).toEqual(['1.17', '1.19']);
    expect(otherBooks()).toBe(1);
    // Read again with everything else only while the person is on Offer
    await s.swap.refresh();
    expect(otherBooks()).toBe(1);
    s.swap.setSection('offer');
    await s.swap.refresh();
    expect(otherBooks()).toBe(3);
    // Their own offers are never what they compete with
    s.node.fund('BTCB2', '3.25');
    await reread(s.swap);
    await s.swap.postOffer({ ...TERMS, get: 6, rate: '1.1' });
    await reread(s.swap);
    expect(s.swap.competing.map((o) => o.rate)).toEqual(['1.17', '1.19']);
  });
});

describe('posting an offer', () => {
  it('asks for approval, posts it with the node’s Accept All rule, and shows it among the node’s offers', async () => {
    const s = await seller();
    s.swap.setDraft('offer.amount', '1');
    s.swap.setDraft('offer.rate', '0.00385');
    const out = await s.swap.postOffer(s.swap.offerDraft);
    expect(out.kind).toBe('done');
    expect(s.world.asked).toEqual(['Offer 1 XBT for BTC']);
    expect(s.node.posted).toHaveLength(1);
    expect(s.node.posted[0]).toMatchObject({ coin_from: 22, coin_to: 2, amt_from: '1', rate: '0.00385', offer_mode: 'one_time', validhrs: 1, automation_strat_id: 1 });
    expect('amt_bid_min' in s.node.posted[0]).toBe(false);
    await reread(s.swap);
    expect(s.swap.state.myOffers).toHaveLength(1);
    expect(s.swap.state.myOffers[0]).toMatchObject({ amountFrom: '1', rate: '0.00385', autoAccept: true, mode: 'one_time' });
    expect(s.swap.offersUp).toBe(1);
    // It is not on the book the person buys from, and what was typed is gone
    expect(s.swap.state.offers).toHaveLength(0);
    expect(s.swap.offerDraft).toMatchObject({ amount: '', rate: '' });
    expect(s.world.files.has(SWAP_UNSURE_FILE)).toBe(false);
  });

  it('posts one whose bids wait for the person, with every term as set', async () => {
    const s = await seller();
    const out = await s.swap.postOffer({ ...BY_HAND, minBid: '0.25', mode: 'fixed_total', total: '3', hours: 48 });
    expect(out.kind).toBe('done');
    expect(s.node.posted[0]).toMatchObject({ amt_bid_min: '0.25', offer_mode: 'fixed_total', total_to_sell: '3', validhrs: 48, automation_strat_id: -1 });
    // No rule is looked up for an offer that accepts nothing by itself
    expect(s.world.sent.filter((x) => x.req.url.endsWith('/json/automationstrategies'))).toHaveLength(0);
    await s.swap.postOffer({ ...BY_HAND, mode: 'standing', reserve: '0.5', amount: '0,5' });
    expect(s.node.posted[1]).toMatchObject({ amt_from: '0.5', offer_mode: 'standing', min_wallet_reserve: '0.5' });
    await reread(s.swap);
    expect(s.swap.state.myOffers.map((o) => [o.mode, o.autoAccept])).toEqual([
      ['standing', false],
      ['fixed_total', false],
    ]);
  });

  it('says so before any approval when the node has no Accept All rule', async () => {
    const s = await seller();
    s.node.strategies = [[2, 'Accept Known', 2]];
    await expect(s.swap.postOffer(TERMS)).rejects.toThrow('has no “Accept All” rule');
    expect(s.world.asked).toHaveLength(0);
    expect(offerCalls(s.world.sent)).toHaveLength(0);
    expect((await s.swap.postOffer(BY_HAND)).kind).toBe('done');
  });

  it('sends nothing for terms that can’t be posted, when the code is wrong, or when Face ID says no', async () => {
    const s = await seller();
    await expect(s.swap.postOffer({ ...TERMS, amount: '5' })).rejects.toThrow('This wallet holds 3.25.');
    expect(s.world.asked).toHaveLength(0);
    s.world.code = '123456';
    await expect(s.swap.postOffer({ ...TERMS, code: '000000' })).rejects.toThrow('That code isn’t right.');
    expect(s.world.asked).toHaveLength(0);
    s.world.refusePresence = true;
    await expect(s.swap.postOffer({ ...TERMS, code: '123456' })).rejects.toThrow('Cancelled');
    expect(offerCalls(s.world.sent)).toHaveLength(0);
    expect(s.node.posted).toHaveLength(0);
    expect(s.world.files.has(SWAP_UNSURE_FILE)).toBe(false);
  });

  it('passes on the node’s refusal and leaves no note behind', async () => {
    const s = await seller();
    // All of the wallet can't be offered: the network fee comes on top
    await expect(s.swap.postOffer({ ...TERMS, amount: '3.25' })).rejects.toThrow('Insufficient funds: 3.25 Bitcoin Blake2b');
    expect(s.swap.state.unsure).toBeNull();
    expect(s.world.files.has(SWAP_UNSURE_FILE)).toBe(false);
    expect(s.swap.offerDraft.amount).toBe('');
  });

  it('keeps a note when the answer is lost, never posts it twice, and blocks the next send until it is cleared', async () => {
    const s = await seller();
    s.world.loseAnswerOf = /\/json\/offers\/new$/;
    const out = await s.swap.postOffer(TERMS);
    expect(out.kind).toBe('unsure');
    expect(s.swap.state.unsure).toMatchObject({ kind: 'offer', what: 'an offer of 1 XBT for BTC' });
    expect(s.world.files.get(SWAP_UNSURE_FILE)).toMatchObject({ kind: 'offer', what: 'an offer of 1 XBT for BTC' });
    expect(offerCalls(s.world.sent)).toHaveLength(1);
    // The offer did reach the node, and it is there to be found
    await reread(s.swap);
    expect(s.swap.state.myOffers).toHaveLength(1);
    await expect(s.swap.postOffer(BY_HAND)).rejects.toThrow('has no answer yet');
    expect(offerCalls(s.world.sent)).toHaveLength(1);
    await s.swap.clearUnsure();
    expect((await s.swap.postOffer(BY_HAND)).kind).toBe('done');
  });

  it('does nothing in a duress session', async () => {
    const s = await seller();
    s.world.decoy = true;
    await expect(s.swap.postOffer(TERMS)).rejects.toThrow('isn’t paired');
    await expect(s.swap.revokeOffer('ab'.repeat(28))).rejects.toThrow('isn’t paired');
    await expect(s.swap.acceptBid({ bidId: 'ab'.repeat(28) })).rejects.toThrow('isn’t a bid on one of your offers');
    expect(s.world.asked).toHaveLength(0);
    expect(offerCalls(s.world.sent)).toHaveLength(0);
  });
});

describe('the node’s own offers and the bids on them', () => {
  /** A seller with one offer up whose bids wait for the person, one bid on it, and a bid of their own elsewhere. */
  async function withBid() {
    const s = await seller();
    const theirs = s.node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    const sent = s.node.addBid(theirs, '0.1');
    await s.swap.postOffer(BY_HAND);
    const offer = s.node.offers.find((o) => o.own)!.id;
    const got = s.node.addReceivedBid(offer, '1');
    s.world.asked.length = 0;
    await reread(s.swap);
    return { ...s, offer, got, sent };
  }

  it('puts the bids on its offers into Activity beside its own, newest first, and counts the ones that wait', async () => {
    const s = await withBid();
    expect(s.swap.state.bids.map((b) => [b.id, b.received])).toEqual([
      [s.got, true],
      [s.sent, false],
    ]);
    // A bid on the node's offer reads the offer's way round: what the node sends, then what it gets
    expect(s.swap.state.bids[0]).toMatchObject({ offerId: s.offer, coinFrom: 'Bitcoin Blake2b', amountFrom: '1', coinTo: 'Bitcoin', amountTo: '0.00385', state: 'Received' });
    expect(s.swap.waiting.map((b) => b.id)).toEqual([s.got]);
    expect(s.swap.waits(s.swap.state.bids[0])).toBe(true);
    expect(s.swap.waits(s.swap.state.bids[1])).toBe(false);
    expect(s.swap.bidsOn(s.offer)).toEqual({ count: 1, waiting: 1, all: true });
    expect(s.swap.bidsOn('ab'.repeat(28))).toEqual({ count: 0, waiting: 0, all: true });
  });

  it('stops counting a bid as waiting once its time is up', async () => {
    const s = await withBid();
    s.world.now += 11 * 60_000;
    expect(s.swap.waiting).toHaveLength(0);
    await expect(s.swap.acceptBid({ bidId: s.got })).rejects.toThrow('no longer waiting');
    expect(s.world.asked).toHaveLength(0);
    expect(acceptCalls(s.world.sent)).toHaveLength(0);
  });

  it('accepts a waiting bid after approval, once, and the offer reads as in a swap', async () => {
    const s = await withBid();
    const out = await s.swap.acceptBid({ bidId: s.got });
    expect(out.kind).toBe('done');
    expect(s.world.asked).toEqual(['Accept a bid for 1 XBT']);
    expect(acceptCalls(s.world.sent)).toHaveLength(1);
    await reread(s.swap);
    expect(s.swap.state.bids[0]).toMatchObject({ id: s.got, state: 'Accepted' });
    expect(s.swap.waiting).toHaveLength(0);
    expect(bsxOfferStatus(s.swap.state.myOffers[0])).toBe('swapping');
    expect(s.swap.offersUp).toBe(0);
    expect(s.swap.state.balances.find((b) => b.shown === 'XBT')?.balance).toBe('2.25');
    await expect(s.swap.acceptBid({ bidId: s.got })).rejects.toThrow('no longer waiting');
    s.node.advance(s.got, 'Completed');
    await reread(s.swap);
    expect(bsxOfferStatus(s.swap.state.myOffers[0])).toBe('filled');
  });

  it('accepts nothing without approval, and nothing that isn’t a bid on one of the node’s offers', async () => {
    const s = await withBid();
    await expect(s.swap.acceptBid({ bidId: s.sent })).rejects.toThrow('isn’t a bid on one of your offers');
    await expect(s.swap.acceptBid({ bidId: 'ab'.repeat(28) })).rejects.toThrow('isn’t a bid on one of your offers');
    s.world.code = '123456';
    await expect(s.swap.acceptBid({ bidId: s.got, code: '000000' })).rejects.toThrow('That code isn’t right.');
    s.world.refusePresence = true;
    await expect(s.swap.acceptBid({ bidId: s.got, code: '123456' })).rejects.toThrow('Cancelled');
    expect(acceptCalls(s.world.sent)).toHaveLength(0);
    expect(s.world.files.has(SWAP_UNSURE_FILE)).toBe(false);
  });

  it('passes on the node’s refusal to accept, and leaves no note behind', async () => {
    const s = await withBid();
    s.node.fund('BTCB2', '0.5');
    await expect(s.swap.acceptBid({ bidId: s.got })).rejects.toThrow('Insufficient funds: Bitcoin Blake2b');
    expect(s.swap.state.unsure).toBeNull();
    expect(s.world.files.has(SWAP_UNSURE_FILE)).toBe(false);
  });

  it('keeps a note when the accept’s answer is lost, and never sends it twice', async () => {
    const s = await withBid();
    s.world.loseAnswerOf = new RegExp(`/json/bids/${s.got}$`);
    const out = await s.swap.acceptBid({ bidId: s.got });
    expect(out.kind).toBe('unsure');
    expect(s.swap.state.unsure).toMatchObject({ kind: 'accept', what: 'accepting a bid for 1 XBT' });
    expect(acceptCalls(s.world.sent)).toHaveLength(1);
    // The accept did reach the node, and the bid's state says so
    await reread(s.swap);
    expect(s.swap.state.bids[0].state).toBe('Accepted');
    await expect(s.swap.postOffer(BY_HAND)).rejects.toThrow('has no answer yet');
  });

  it('takes an offer off the book without asking for approval, and shows it revoked at once', async () => {
    const s = await withBid();
    expect(s.swap.offersUp).toBe(1);
    await s.swap.revokeOffer(s.offer);
    expect(s.world.asked).toHaveLength(0);
    expect(s.swap.state.myOffers[0].revoked).toBe(true);
    expect(s.swap.offersUp).toBe(0);
    expect(s.node.offers.find((o) => o.id === s.offer)?.revoked).toBe(true);
    await reread(s.swap);
    expect(bsxOfferStatus(s.swap.state.myOffers[0])).toBe('revoked');
    await expect(s.swap.revokeOffer('ab'.repeat(28))).rejects.toThrow('Offer not found');
  });

  it('reads every bid on one offer for its own screen, and one offer by its id', async () => {
    const s = await withBid();
    const second = s.node.addReceivedBid(s.offer, '0.5');
    const bids = await s.swap.offerBids(s.offer);
    expect(bids.map((b) => [b.id, b.received])).toEqual([
      [second, true],
      [s.got, true],
    ]);
    // The second isn't among the swaps in hand until the next reading, and it can still be found and accepted
    expect(s.swap.state.bids.some((b) => b.id === second)).toBe(false);
    expect(s.swap.bid(second)?.amountFrom).toBe('0.5');
    expect((await s.swap.acceptBid({ bidId: second })).kind).toBe('done');
    expect((await s.swap.myOffer(s.offer))?.amountFrom).toBe('1');
    expect(await s.swap.myOffer('ab'.repeat(28))).toBeNull();
  });

  it('pages its own bids and the bids on its offers together, newest first', async () => {
    const s = await seller();
    s.node.fund('BTC', '10');
    const theirs = s.node.addOffer('BTCB2', 'BTC', '1000', '0.00382', { minBid: '0.001' });
    await s.swap.postOffer({ ...BY_HAND, mode: 'standing', amount: '0.01' });
    const mine = s.node.offers.find((o) => o.own)!.id;
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) ids.push(i % 2 ? s.node.addReceivedBid(mine, '0.01') : s.node.addBid(theirs, '0.01'));
    ids.reverse();
    await reread(s.swap);
    const shown = () => s.swap.state.bids.slice(0, s.swap.state.activityShown).map((b) => b.id);
    expect(shown()).toEqual(ids.slice(0, 10));
    expect(s.swap.state.bids.slice(0, 4).map((b) => b.received)).toEqual([true, false, true, false]);
    for (let i = 0; i < 3; i++) await s.swap.showMoreActivity();
    expect(shown()).toEqual(ids);
    expect(s.swap.moreActivity).toBe(false);
    expect(s.swap.bidsOn(mine)).toEqual({ count: 20, waiting: 20, all: true });
  });

  it('can’t say an offer has no bids when the node holds more bids than were read', async () => {
    const s = await seller();
    await s.swap.postOffer({ ...BY_HAND, mode: 'standing', amount: '0.01' });
    await s.swap.postOffer({ ...BY_HAND, mode: 'standing', amount: '0.01' });
    const [first, second] = s.node.offers.filter((o) => o.own).map((o) => o.id);
    s.node.addReceivedBid(first, '0.01');
    for (let i = 0; i < 60; i++) s.node.addReceivedBid(second, '0.01');
    await reread(s.swap);
    expect(s.swap.bidsOn(first)).toEqual({ count: 0, waiting: 0, all: false });
    expect(s.swap.moreActivity).toBe(true);
  });
});
