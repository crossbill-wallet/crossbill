// Swap on DEX's client (src/core/basicswap.ts) against a pretend BasicSwap (tools/bsx-mock): reading addresses and
// amounts, signing in and signing in again when a session lapses, the order book, bids, Smart Buy, the wallets'
// lock, withdrawals, offers of the node's own with the bids on them, and what the client says when an answer is
// lost after the node acted.

import { existsSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BSX_COOKIE,
  BsxClient,
  BsxError,
  BsxUnreachable,
  BSX_COIN_ICONS,
  BSX_OFFER_LOCK_HOURS,
  bsxAcceptAll,
  bsxAmount,
  bsxBidCompleted,
  bsxBidSettled,
  bsxBidWaits,
  bsxMoreThan,
  bsxOfferStatus,
  bsxShownTicker,
  bsxTimes,
  bsxTrim,
  bsxUncertain,
  isBsxId,
  isBsxPath,
  isOnionAddress,
  parseBsxAddress,
  parseTimeline,
  type BsxHttp,
  type BsxHttpRequest,
  type BsxNewOffer,
} from '../src/core/basicswap';
import { MockBasicSwap } from '../tools/bsx-mock/mock';

const BASE = `https://${'a'.repeat(56)}.onion`;
/** The JSON sign-in, wherever the node serves it */
const isSignIn = (r: BsxHttpRequest) => /\/login$/.test(r.url) && r.headers['Content-Type'] === 'application/json';
const XBT = 22;
const BTC = 2;

/** A client wired straight to a pretend node, with a few ways for the wire to fail. */
function setup(o: ConstructorParameters<typeof MockBasicSwap>[0] = {}, password: string | null = 'website-password') {
  const node = new MockBasicSwap(o);
  const wire = {
    sent: [] as BsxHttpRequest[],
    /** The next request matching this reaches the node, and then its answer is lost */
    loseAnswerOf: null as RegExp | null,
    /** The next request matching this never leaves */
    dropRequestOf: null as RegExp | null,
    /** The next request matching this is answered by something in front of the node */
    proxyAnswerFor: null as RegExp | null,
  };
  const http: BsxHttp = async (req) => {
    wire.sent.push(req);
    const path = req.url.slice(BASE.length);
    if (!req.url.startsWith(BASE)) throw new Error('wrong host');
    if (wire.dropRequestOf?.test(path)) {
      wire.dropRequestOf = null;
      throw new Error('The request timed out.');
    }
    if (wire.proxyAnswerFor?.test(path)) {
      wire.proxyAnswerFor = null;
      await node.handle({ method: req.method, path, headers: req.headers, body: req.body });
      return { status: 502, body: '<html>Bad Gateway</html>' };
    }
    const res = await node.handle({ method: req.method, path, headers: req.headers, body: req.body });
    if (wire.loseAnswerOf?.test(path)) {
      wire.loseAnswerOf = null;
      throw new Error('The request timed out.');
    }
    return res;
  };
  return { node, wire, client: new BsxClient(BASE, http, password) };
}

describe('BasicSwap addresses', () => {
  it('takes the HTTPS onion StartOS shows, with or without the scheme', () => {
    const onion = `${'b'.repeat(56)}.onion`;
    expect(parseBsxAddress(`https://${onion}`)).toBe(`https://${onion}`);
    expect(parseBsxAddress(`  https://${onion}/offers?x=1 `)).toBe(`https://${onion}`);
    expect(parseBsxAddress(onion)).toBe(`https://${onion}`);
    expect(parseBsxAddress(`http://${onion}:12700`)).toBe(`http://${onion}:12700`);
    expect(isOnionAddress(`https://${onion}`)).toBe(true);
  });

  it('takes a home address over HTTPS and refuses plain http anywhere but an onion or this device', () => {
    expect(parseBsxAddress('https://my-server.local')).toBe('https://my-server.local');
    expect(parseBsxAddress('https://192.168.1.20:8443/')).toBe('https://192.168.1.20:8443');
    expect(parseBsxAddress('http://192.168.1.20:12700')).toBeNull();
    expect(parseBsxAddress('http://127.0.0.1:12700')).toBe('http://127.0.0.1:12700');
    expect(isOnionAddress('https://my-server.local')).toBe(false);
  });

  it('refuses what is not an address', () => {
    for (const bad of ['', 'ftp://example.com', 'https://user:pw@example.com', 'https://short.onion', 'not an address', 'basicswap://x']) {
      expect(parseBsxAddress(bad)).toBeNull();
    }
  });
});

describe('BasicSwap paths', () => {
  it('knows its own paths from the node’s and Lightning Fork’s', () => {
    for (const path of ['/login', '/json/coins', '/json/bids/new', '/json/wallets/BTCB2/withdraw']) expect(isBsxPath(path)).toBe(true);
    for (const path of ['/', '/wallet/cormorant', '/api/v1/wallet', '/api/mining/v1/status', '/json', '/loginx']) expect(isBsxPath(path)).toBe(false);
  });
});

describe('amounts', () => {
  it('reads amounts as the node takes them', () => {
    expect(bsxAmount('0.5')).toBe('0.5');
    expect(bsxAmount(' .01 ')).toBe('0.01');
    expect(bsxAmount('1,25')).toBe('1.25');
    expect(bsxAmount('3.')).toBe('3');
    expect(bsxAmount('0.00000001')).toBe('0.00000001');
  });

  it('refuses zero and what is not an amount', () => {
    for (const bad of ['', '0', '0.000', '-1', '1e3', '1.2.3', '1,000.5', 'abc', '.']) expect(bsxAmount(bad)).toBeNull();
  });

  it('compares decimals without floating point', () => {
    expect(bsxMoreThan('0.3', '0.29999999')).toBe(true);
    expect(bsxMoreThan('0.1', '0.10')).toBe(false);
    expect(bsxMoreThan('10', '9.99999999')).toBe(true);
    expect(bsxMoreThan('0.00000001', '0.00000002')).toBe(false);
  });

  it('drops the padding the node puts on amounts, for showing', () => {
    expect(bsxTrim('0.20000000')).toBe('0.2');
    expect(bsxTrim('0.00000000')).toBe('0');
    expect(bsxTrim('0.000054810000')).toBe('0.00005481');
    expect(bsxTrim('100')).toBe('100');
    expect(bsxTrim('1.05')).toBe('1.05');
    expect(bsxTrim('')).toBe('');
  });

  it('shows XBT for the node’s BTCB2', () => {
    expect(bsxShownTicker('BTCB2')).toBe('XBT');
    expect(bsxShownTicker('USDC_ARC')).toBe('USDC');
    expect(bsxShownTicker('btc')).toBe('BTC');
  });
});

describe('signing in', () => {
  it('signs in once, then sends the session as a cookie and never the password again', async () => {
    const { client, wire } = setup();
    const coins = await client.coins();
    await client.balances();
    expect(coins.find((c) => c.id === XBT)).toMatchObject({ ticker: 'BTCB2', shown: 'XBT', name: 'Bitcoin Blake2b' });
    const logins = wire.sent.filter((r) => isSignIn(r));
    expect(logins).toHaveLength(1);
    expect(JSON.parse(logins[0].body)).toEqual({ password: 'website-password' });
    expect(logins[0].headers.Cookie).toBeUndefined();
    for (const r of wire.sent.filter((x) => !isSignIn(x))) {
      expect(r.headers.Cookie).toContain(`${BSX_COOKIE}=`);
      expect(r.body).not.toContain('website-password');
      expect(r.headers.Authorization).toBeUndefined();
    }
  });

  it('says so when the password is wrong, and holds no session', async () => {
    const { client } = setup({}, 'not-the-password');
    const e = await client.coins().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BsxError);
    expect((e as BsxError).badPassword).toBe(true);
    expect(client.signedIn).toBe(false);
  });

  it('refuses to start without a password', async () => {
    const { client, wire } = setup({}, null);
    await expect(client.coins()).rejects.toBeInstanceOf(BsxError);
    expect(wire.sent).toHaveLength(0);
  });

  it('does not take an answer that isn’t BasicSwap’s for a sign-in', async () => {
    const http: BsxHttp = async () => ({ status: 200, body: '{"ok":true}' });
    const client = new BsxClient(BASE, http, 'pw');
    await expect(client.coins()).rejects.toThrow(/not as BasicSwap does/);
  });

  it('signs in at /login, asked in JSON', async () => {
    const { client, wire } = setup();
    await client.coins();
    expect(wire.sent[0].url).toBe(`${BASE}/login`);
    expect(wire.sent[0].headers['Content-Type']).toBe('application/json');
    expect(wire.sent.filter(isSignIn)).toHaveLength(1);
  });

  it('falls back to /json/login on a build that signs in there, sending the password to that node only', async () => {
    const { client, wire } = setup({ signInUnderJson: true });
    expect(await client.coins()).toHaveLength(6);
    expect(wire.sent.filter(isSignIn).map((r) => r.url)).toEqual([`${BASE}/login`, `${BASE}/json/login`]);
  });

  it('does not call a password wrong when the path is what the node refused', async () => {
    // Something that answers 401 "Unauthorized" to both sign-in paths isn't saying anything about the password
    const http: BsxHttp = async () => ({ status: 401, body: '{"error":"Unauthorized"}' });
    const e = await new BsxClient(BASE, http, 'pw').coins().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BsxError);
    expect((e as BsxError).badPassword).toBe(false);
    expect((e as BsxError).message).toContain('not as BasicSwap does');
  });

  it('signs in again, once, when the session lapsed', async () => {
    const { client, node, wire } = setup();
    await client.coins();
    node.expireSessions();
    expect(await client.balances()).toHaveLength(6);
    expect(wire.sent.filter((r) => isSignIn(r))).toHaveLength(2);
  });

  it('makes one sign-in serve calls that start together', async () => {
    const { client, wire } = setup();
    await Promise.all([client.coins(), client.balances(), client.offers()]);
    expect(wire.sent.filter((r) => isSignIn(r))).toHaveLength(1);
  });
});

describe('the order book', () => {
  it('lists offers for a pair, cheapest first, without expired, revoked or own ones', async () => {
    const { client, node } = setup();
    const dear = node.addOffer('BTCB2', 'BTC', '0.5', '0.00394');
    const cheap = node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    node.addOffer('BTCB2', 'BTC', '1', '0.001', { own: true });
    node.addOffer('BTCB2', 'BTC', '1', '0.001', { expired: true });
    node.addOffer('BTCB2', 'BTC', '1', '0.001', { revoked: true });
    node.addOffer('BTCB2', 'XMR', '1', '1.1');
    const book = await client.offers({ coinFrom: XBT, coinTo: BTC });
    expect(book.map((o) => o.id)).toEqual([cheap, dear]);
    expect(book[0]).toMatchObject({ coinFrom: 'Bitcoin Blake2b', coinTo: 'Bitcoin', amountFrom: '0.25', rate: '0.00382', amountTo: '0.000955', minBid: '0.01', own: false });
    expect(isBsxId(book[0].id)).toBe(true);
  });

  it('reads one offer by its id', async () => {
    const { client, node } = setup();
    const id = node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    expect((await client.offer(id))?.rate).toBe('0.00382');
    expect(await client.offer('ab'.repeat(28))).toBeNull();
    await expect(client.offer('nope')).rejects.toThrow('Not an offer or bid id');
  });
});

describe('bids', () => {
  it('places a bid and finds it among the node’s own bids', async () => {
    const { client, node } = setup();
    node.fund('BTC', '0.015');
    const offer = node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    const bidId = await client.placeBid(offer, '0.25');
    const mine = await client.myBids();
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: bidId, offerId: offer, amountFrom: '0.25', amountTo: '0.000955', state: 'Sent', planId: null });
    expect((await client.balances()).find((b) => b.ticker === 'BTC')?.balance).toBe('0.014045');
  });

  it('gives the node’s own reason when it refuses, and that is not uncertain', async () => {
    const { client, node } = setup();
    const offer = node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    const e = await client.placeBid(offer, '0.25').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BsxError);
    expect((e as BsxError).message).toBe('Insufficient funds: Bitcoin');
    expect((e as BsxError).fromNode).toBe(true);
    expect(bsxUncertain(e)).toBe(false);
    expect(await client.myBids()).toHaveLength(0);
  });

  it('sends nothing for an amount or an id that can’t be right', async () => {
    const { client, node, wire } = setup();
    const offer = node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    await expect(client.placeBid(offer, '0')).rejects.toThrow('Not an amount');
    await expect(client.placeBid('xyz', '0.1')).rejects.toThrow('Not an offer or bid id');
    expect(wire.sent.filter((r) => r.url.includes('/json/bids'))).toHaveLength(0);
  });

  it('calls a bid uncertain when its answer was lost, and the bid is there to be found', async () => {
    const { client, node, wire } = setup();
    node.fund('BTC', '0.015');
    const offer = node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    await client.coins();
    wire.loseAnswerOf = /^\/json\/bids\/new$/;
    const e = await client.placeBid(offer, '0.1').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BsxUnreachable);
    expect(bsxUncertain(e)).toBe(true);
    expect(wire.sent.filter((r) => r.url.endsWith('/json/bids/new'))).toHaveLength(1);
    expect((await client.myBids()).map((b) => b.amountFrom)).toEqual(['0.1']);
  });

  it('calls a bid uncertain when a proxy answered in the node’s place', async () => {
    const { client, node, wire } = setup();
    node.fund('BTC', '0.015');
    const offer = node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    await client.coins();
    wire.proxyAnswerFor = /^\/json\/bids\/new$/;
    const e = await client.placeBid(offer, '0.1').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BsxError);
    expect((e as BsxError).status).toBe(502);
    expect(bsxUncertain(e)).toBe(true);
  });

  it('does not call a lost read uncertain', async () => {
    const { client, wire } = setup();
    await client.coins();
    wire.dropRequestOf = /^\/json\/walletbalances$/;
    const e = await client.balances().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BsxUnreachable);
    expect(bsxUncertain(e)).toBe(false);
  });

  it('signs in again and still places the bid once when the session had lapsed', async () => {
    const { client, node, wire } = setup();
    node.fund('BTC', '0.015');
    const offer = node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    await client.coins();
    node.expireSessions();
    await client.placeBid(offer, '0.1');
    expect(node.bids).toHaveLength(1);
    expect(wire.sent.filter((r) => r.url.endsWith('/json/bids/new'))).toHaveLength(2);
  });

  it('follows a bid’s timeline and gives it up', async () => {
    const { client, node } = setup();
    node.fund('BTC', '0.015');
    const offer = node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    const bidId = await client.placeBid(offer, '0.1');
    node.advance(bidId, 'Accepted');
    const line = await client.timeline(bidId);
    expect(line.filter((e) => e.kind === 'state').map((e) => e.text)).toEqual(['Sent', 'Accepted']);
    expect(line.some((e) => e.kind === 'event')).toBe(true);
    await client.abandonBid(bidId);
    expect((await client.myBids())[0].state).toBe('Abandoned');
  });

  it('passes on the node’s refusal to give up a swap with coins locked', async () => {
    const { client, node } = setup();
    node.fund('BTC', '0.015');
    const bidId = await client.placeBid(node.addOffer('BTCB2', 'BTC', '0.25', '0.00382'), '0.1');
    node.advance(bidId, 'Script coin locked');
    await expect(client.abandonBid(bidId)).rejects.toThrow('Cannot abandon a bid with coins locked');
  });

  it('knows which of the node’s states are final', () => {
    for (const s of ['Completed', 'Abandoned', 'Timed-out', 'Expired', 'Failed, refunded', 'Rejected']) expect(bsxBidSettled(s)).toBe(true);
    for (const s of ['Sent', 'Accepted', 'Script coin locked', 'Error', 'Failed', 'Delaying']) expect(bsxBidSettled(s)).toBe(false);
    expect(bsxBidCompleted('Completed')).toBe(true);
    expect(bsxBidCompleted('Failed, refunded')).toBe(false);
  });

  it('reads a timeline with or without events', () => {
    expect(parseTimeline('[[20,"Accepted"],[10,"Sent"]]')).toEqual([
      { at: 10, kind: 'state', text: 'Sent' },
      { at: 20, kind: 'state', text: 'Accepted' },
    ]);
    expect(parseTimeline('[[10,"state","Sent"],[12,"event","Lock tx seen"],["x"]]')).toEqual([
      { at: 10, kind: 'state', text: 'Sent' },
      { at: 12, kind: 'event', text: 'Lock tx seen' },
    ]);
  });
});

describe('Smart Buy', () => {
  function book(node: MockBasicSwap): string[] {
    node.fund('BTC', '0.015');
    return [node.addOffer('BTCB2', 'BTC', '0.25', '0.00382'), node.addOffer('BTCB2', 'BTC', '0.15', '0.00387'), node.addOffer('BTCB2', 'BTC', '0.4', '0.00394')];
  }

  it('plans a buy across the cheapest offers and moves nothing', async () => {
    const { client, node } = setup();
    const [a, b, c] = book(node);
    const plan = await client.plan({ coinFrom: XBT, coinTo: BTC, receive: '0.5' });
    expect(plan.legs.map((l) => [l.offerId, l.amount])).toEqual([
      [a, '0.25'],
      [b, '0.15'],
      [c, '0.1'],
    ]);
    expect(plan).toMatchObject({ totalReceive: '0.5', totalSpend: '0.0019295', unfilled: '0', coinFrom: 'Bitcoin Blake2b', coinTo: 'Bitcoin' });
    expect(node.bids).toHaveLength(0);
  });

  it('says what the book could not fill', async () => {
    const { client, node } = setup();
    book(node);
    const plan = await client.plan({ coinFrom: XBT, coinTo: BTC, receive: '1' });
    expect(plan.totalReceive).toBe('0.8');
    expect(plan.unfilled).toBe('0.2');
  });

  it('asks for exactly one target', async () => {
    const { client, wire } = setup();
    await expect(client.plan({ coinFrom: XBT, coinTo: BTC })).rejects.toThrow(/one of receive, spend or spendAll/);
    await expect(client.plan({ coinFrom: XBT, coinTo: BTC, receive: '1', spend: '1' })).rejects.toThrow(/one of receive, spend or spendAll/);
    expect(wire.sent).toHaveLength(0);
  });

  it('places a plan’s bids under one plan id', async () => {
    const { client, node } = setup();
    book(node);
    const plan = await client.plan({ coinFrom: XBT, coinTo: BTC, receive: '0.5' });
    const done = await client.placePlan(plan.legs);
    expect(done.placed).toHaveLength(3);
    expect(done.failed).toHaveLength(0);
    const mine = await client.myBids();
    expect(mine).toHaveLength(3);
    expect(new Set(mine.map((b) => b.planId))).toEqual(new Set([done.planId]));
    expect(mine[0].planTarget).toBe('0.5');
  });

  it('reports the parts that failed beside the ones placed, and joins a second try to the same buy', async () => {
    const { client, node } = setup();
    const [, b] = book(node);
    const plan = await client.plan({ coinFrom: XBT, coinTo: BTC, receive: '0.5' });
    node.refuseBidsOn.add(b);
    const done = await client.placePlan(plan.legs);
    expect(done.placed).toHaveLength(2);
    expect(done.failed).toEqual([{ offerId: b, amount: '0.15', error: 'Offer has no remaining amount' }]);
    const again = await client.placePlan([{ offerId: b, amount: '0.15' }], { planId: done.planId });
    expect(again.planId).toBe(done.planId);
    expect(node.bids.filter((x) => x.planId === done.planId)).toHaveLength(3);
  });

  it('calls a plan uncertain when its answer was lost, with the bids there to be found', async () => {
    const { client, node, wire } = setup();
    book(node);
    const plan = await client.plan({ coinFrom: XBT, coinTo: BTC, receive: '0.5' });
    wire.loseAnswerOf = /^\/json\/bids\/bulk$/;
    const e = await client.placePlan(plan.legs).catch((x: unknown) => x);
    expect(bsxUncertain(e)).toBe(true);
    expect(await client.myBids()).toHaveLength(3);
  });
});

describe('the wallets’ lock', () => {
  it('sees closed wallets, and reads that as locked and not as a failure', async () => {
    const { client } = setup({ locked: true });
    expect(await client.walletsOpen()).toBe(false);
    const e = await client.offers().catch((x: unknown) => x);
    expect((e as BsxError).locked).toBe(true);
    const w = await client.wallet('BTC').catch((x: unknown) => x);
    expect((w as BsxError).locked).toBe(true);
  });

  it('opens them by signing in at the StartOS package’s page, sending the password nowhere else', async () => {
    const { client, wire } = setup({ locked: true });
    await client.openWalletsBySigningIn();
    expect(await client.walletsOpen()).toBe(true);
    const form = wire.sent.find((r) => r.url.endsWith('/login') && r.headers['Content-Type'] !== 'application/json')!;
    expect(form.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(form.body).toBe('password=website-password&unlock_wallets=1');
  });

  it('finds them still closed on a BasicSwap without that page, and opens them with the wallet password', async () => {
    const { client } = setup({ locked: true, startosSignIn: false });
    await client.openWalletsBySigningIn();
    expect(await client.walletsOpen()).toBe(false);
    await expect(client.openWallets('wrong')).rejects.toThrow('Invalid password');
    await client.openWallets('wallet-password');
    expect(await client.walletsOpen()).toBe(true);
  });

  it('closes them again', async () => {
    const { client } = setup();
    await client.closeWallets();
    expect(await client.walletsOpen()).toBe(false);
  });
});

describe('wallets and withdrawals', () => {
  it('reads every balance and one wallet’s deposit address', async () => {
    const { client, node } = setup();
    node.fund('BTCB2', '1.25');
    node.fund('XMR', '2.4');
    const all = await client.balances();
    expect(all.map((b) => b.shown)).toEqual(['BTC', 'LTC', 'XMR', 'ETH', 'USDC', 'XBT']);
    expect(all.find((b) => b.ticker === 'BTCB2')).toMatchObject({ balance: '1.25', name: 'Bitcoin Blake2b', locked: false, haveData: true });
    expect(await client.wallet('BTCB2')).toMatchObject({ balance: '1.25', depositAddress: 'pretend-btcb2-address', expectedSeed: true });
  });

  it('reads what is on its way into a wallet beside what it holds', async () => {
    const { client, node } = setup();
    node.fund('BTCB2', '1.25');
    node.incoming('BTCB2', '0.5');
    const all = await client.balances();
    expect(all.find((b) => b.ticker === 'BTCB2')).toMatchObject({ balance: '1.25', pending: '0.5' });
    expect(all.find((b) => b.ticker === 'BTC')?.pending).toBe('0.0');
    expect((await client.wallet('BTCB2')).unconfirmed).toBe('0.5');
  });

  it('asks for a new deposit address, which the wallet shows from then on', async () => {
    const { client, wire } = setup();
    const first = (await client.wallet('BTCB2')).depositAddress;
    const second = await client.newDepositAddress('btcb2');
    expect(second).toBe('pretend-btcb2-address-2');
    expect(second).not.toBe(first);
    expect((await client.wallet('BTCB2')).depositAddress).toBe(second);
    const sent = wire.sent.find((r) => r.url.endsWith('/nextdepositaddr'))!;
    expect(sent.method).toBe('POST');
    expect(sent.url).toBe(`${BASE}/json/wallets/BTCB2/nextdepositaddr`);
  });

  it('sends nothing for a coin that can’t be one, and passes on why the node made no address', async () => {
    const { client, wire } = setup();
    await client.signIn();
    wire.sent.length = 0;
    await expect(client.newDepositAddress('../getcoinseed')).rejects.toThrow('Not a coin');
    expect(wire.sent).toHaveLength(0);
    const closed = setup({ locked: true });
    const e = await closed.client.newDepositAddress('BTCB2').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BsxError);
    expect((e as BsxError).locked).toBe(true);
    await expect(client.newDepositAddress('DOGE')).rejects.toThrow('Unknown coin');
  });

  it('reads prices in dollars by the node’s ticker', async () => {
    const { client } = setup();
    expect(await client.prices(['BTCB2', 'BTC'])).toEqual({ BTCB2: '184.2', BTC: '48180' });
    expect(await client.prices([])).toEqual({});
  });

  it('withdraws XBT with the fee taken from the amount or not, as asked', async () => {
    const { client, node } = setup();
    node.fund('BTCB2', '1.25');
    const txid = await client.withdraw({ ticker: 'BTCB2', address: 'bc1qexample', amount: '0.25', feeFromAmount: true });
    expect(txid).toMatch(/^[0-9a-f]{64}$/);
    expect(node.withdrawals[0].body).toEqual({ address: 'bc1qexample', value: '0.25', subfee: true });
    await client.withdraw({ ticker: 'btcb2', address: 'bc1qexample', amount: '0.5' });
    expect(node.withdrawals[1].body).toEqual({ address: 'bc1qexample', value: '0.5', subfee: false });
    expect((await client.wallet('BTCB2')).balance).toBe('0.5');
  });

  it('sweeps Monero, or sends an amount of it', async () => {
    const { client, node } = setup();
    node.fund('XMR', '2.4');
    await client.withdraw({ ticker: 'XMR', address: '4Aexample', amount: '0.4' });
    expect(node.withdrawals[0].body).toEqual({ address: '4Aexample', sweepall: false, value: '0.4' });
    await client.withdraw({ ticker: 'XMR', address: '4Aexample', all: true });
    expect(node.withdrawals[1].body).toEqual({ address: '4Aexample', sweepall: true });
    expect((await client.wallet('XMR')).balance).toBe('0');
  });

  it('sends Litecoin from its ordinary balance', async () => {
    const { client, node } = setup();
    node.fund('LTC', '3');
    await client.withdraw({ ticker: 'LTC', address: 'ltc1qexample', amount: '1' });
    expect(node.withdrawals[0].body).toEqual({ address: 'ltc1qexample', value: '1', subfee: false, type_from: 'plain' });
  });

  it('sends nothing for an address or amount that can’t be right', async () => {
    const { client, node, wire } = setup();
    node.fund('BTC', '1');
    await expect(client.withdraw({ ticker: 'BTC', address: '  ', amount: '0.1' })).rejects.toThrow('Not an address');
    await expect(client.withdraw({ ticker: 'BTC', address: 'bc1q two words', amount: '0.1' })).rejects.toThrow('Not an address');
    await expect(client.withdraw({ ticker: 'BTC', address: 'bc1qexample' })).rejects.toThrow('Not an amount');
    await expect(client.withdraw({ ticker: '../x', address: 'bc1qexample', amount: '0.1' })).rejects.toThrow('Not a coin');
    expect(wire.sent.filter((r) => r.url.includes('/withdraw'))).toHaveLength(0);
  });

  it('calls a withdrawal uncertain when its answer was lost, and sends it only once', async () => {
    const { client, node, wire } = setup();
    node.fund('BTC', '1');
    await client.coins();
    wire.loseAnswerOf = /\/withdraw$/;
    const e = await client.withdraw({ ticker: 'BTC', address: 'bc1qexample', amount: '0.4' }).catch((x: unknown) => x);
    expect(bsxUncertain(e)).toBe(true);
    expect(node.withdrawals).toHaveLength(1);
    expect((await client.wallet('BTC')).balance).toBe('0.6');
  });

  it('gives the node’s refusal of a withdrawal as certain', async () => {
    const { client } = setup();
    const e = await client.withdraw({ ticker: 'BTC', address: 'bc1qexample', amount: '0.4' }).catch((x: unknown) => x);
    expect((e as BsxError).message).toBe('Insufficient funds');
    expect(bsxUncertain(e)).toBe(false);
  });
});

/** Selling one XBT for BTC, once, for an hour, with every matching bid accepted. */
const ONE_XBT: BsxNewOffer = { coinFrom: XBT, coinTo: BTC, amount: '1', rate: '0.00385', mode: 'one_time', validHours: 1, strategyId: 1 };
const offerPosts = (sent: BsxHttpRequest[]) => sent.filter((r) => r.url.endsWith('/json/offers/new'));

describe('offers of this node’s own', () => {
  it('multiplies an amount by a rate exactly, cut the way the node cuts it', () => {
    expect(bsxTimes('1', '0.00385', 8)).toBe('0.00385');
    expect(bsxTimes('0.25', '0.00382', 8)).toBe('0.000955');
    expect(bsxTimes('0.1', '0.00000001', 8)).toBe('0');
    expect(bsxTimes('3', '0.33333333', 8)).toBe('0.99999999');
    expect(bsxTimes('1.5', '1.21', 12)).toBe('1.815');
    expect(bsxTimes('123456789.12345678', '0.12345678', 8)).toBe('15241577.65432099');
    expect(bsxTimes('', '1', 8)).toBeNull();
    expect(bsxTimes('1', 'x', 8)).toBeNull();
  });

  it('posts an offer with the terms BasicSwap’s own page sends, and finds it among its own', async () => {
    const { client, node, wire } = setup();
    node.fund('BTCB2', '3.25');
    const id = await client.postOffer(ONE_XBT);
    expect(isBsxId(id)).toBe(true);
    expect(JSON.parse(offerPosts(wire.sent)[0].body)).toEqual({
      coin_from: 22,
      coin_to: 2,
      amt_from: '1',
      rate: '0.00385',
      offer_mode: 'one_time',
      validhrs: 1,
      lockhrs: BSX_OFFER_LOCK_HOURS,
      automation_strat_id: 1,
    });
    const mine = await client.myOffers();
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id, coinFrom: 'Bitcoin Blake2b', coinTo: 'Bitcoin', amountFrom: '1', amountTo: '0.00385', rate: '0.00385', own: true, autoAccept: true, mode: 'one_time', fills: 0 });
    expect(bsxOfferStatus(mine[0])).toBe('up');
    // The order book is other people's offers
    expect(await client.offers({ coinFrom: XBT, coinTo: BTC })).toHaveLength(0);
    // Nothing moved: posting an offer commits no coins
    expect((await client.balances()).find((b) => b.ticker === 'BTCB2')?.balance).toBe('3.25');
  });

  it('sends the smallest bid, the total and the reserve only when they are set', async () => {
    const { client, node, wire } = setup();
    node.fund('BTCB2', '3.25');
    await client.postOffer({ ...ONE_XBT, minBid: '0.25', strategyId: null });
    await client.postOffer({ ...ONE_XBT, mode: 'fixed_total', total: '3', validHours: 48 });
    await client.postOffer({ ...ONE_XBT, mode: 'standing', reserve: '0.5' });
    await client.postOffer({ ...ONE_XBT, mode: 'standing' });
    const [a, b, c, d] = offerPosts(wire.sent).map((r) => JSON.parse(r.body) as Record<string, unknown>);
    expect(a).toMatchObject({ amt_bid_min: '0.25', automation_strat_id: -1 });
    expect('total_to_sell' in a).toBe(false);
    expect(b).toMatchObject({ offer_mode: 'fixed_total', total_to_sell: '3', validhrs: 48 });
    expect('amt_bid_min' in b).toBe(false);
    expect(c).toMatchObject({ offer_mode: 'standing', min_wallet_reserve: '0.5' });
    expect('min_wallet_reserve' in d).toBe(false);
    const mine = await client.myOffers();
    expect(mine.map((o) => o.mode)).toEqual(['standing', 'standing', 'fixed_total', 'one_time']);
    expect(mine[2]).toMatchObject({ total: '3', remaining: '3', autoAccept: true });
    expect(mine[3]).toMatchObject({ minBid: '0.25', autoAccept: false });
    expect((await client.myOffers({ limit: 2 })).map((o) => o.mode)).toEqual(['standing', 'standing']);
  });

  it('reads the node’s rules for accepting bids, and finds the one its own page picks', async () => {
    const { client, node } = setup();
    const rules = await client.strategies();
    expect(rules).toEqual([
      { id: 1, label: 'Accept All' },
      { id: 2, label: 'Accept Known' },
    ]);
    expect(bsxAcceptAll(rules)).toEqual({ id: 1, label: 'Accept All' });
    node.strategies = [[7, 'Accept Known', 2]];
    expect(bsxAcceptAll(await client.strategies())).toBeNull();
  });

  it('sends nothing for terms that can’t be right', async () => {
    const { client, node, wire } = setup();
    node.fund('BTCB2', '3.25');
    await expect(client.postOffer({ ...ONE_XBT, coinTo: XBT })).rejects.toThrow('two different coins');
    await expect(client.postOffer({ ...ONE_XBT, validHours: 0 })).rejects.toThrow('1 to 48 hours');
    await expect(client.postOffer({ ...ONE_XBT, validHours: 49 })).rejects.toThrow('1 to 48 hours');
    await expect(client.postOffer({ ...ONE_XBT, amount: '0' })).rejects.toThrow('Not an amount');
    await expect(client.postOffer({ ...ONE_XBT, rate: 'cheap' })).rejects.toThrow('Not an amount');
    await expect(client.postOffer({ ...ONE_XBT, mode: 'fixed_total' })).rejects.toThrow('Not an amount');
    await expect(client.revokeOffer('xyz')).rejects.toThrow('Not an offer or bid id');
    await expect(client.acceptBid('xyz')).rejects.toThrow('Not an offer or bid id');
    expect(wire.sent.filter((r) => /offers\/new|revokeoffer|\/json\/bids/.test(r.url))).toHaveLength(0);
  });

  it('gives the node’s refusal of an offer as certain', async () => {
    const { client, node } = setup();
    node.fund('BTCB2', '1');
    // The whole balance can't be offered: the network fee comes on top
    const e = await client.postOffer(ONE_XBT).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BsxError);
    expect((e as BsxError).message).toContain('Insufficient funds: 1 Bitcoin Blake2b');
    expect(bsxUncertain(e)).toBe(false);
    expect(await client.myOffers()).toHaveLength(0);
  });

  it('calls an offer uncertain when its answer was lost, sends it only once, and the offer is there to be found', async () => {
    const { client, node, wire } = setup();
    node.fund('BTCB2', '3.25');
    await client.coins();
    wire.loseAnswerOf = /^\/json\/offers\/new$/;
    const e = await client.postOffer(ONE_XBT).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BsxUnreachable);
    expect(bsxUncertain(e)).toBe(true);
    expect(offerPosts(wire.sent)).toHaveLength(1);
    expect(await client.myOffers()).toHaveLength(1);
  });

  it('lists the bids on its offers apart from its own bids, and accepts one', async () => {
    const { client, node } = setup();
    node.fund('BTCB2', '3.25');
    node.fund('BTC', '0.015');
    const theirs = node.addOffer('BTCB2', 'BTC', '0.25', '0.00382');
    const sent = await client.placeBid(theirs, '0.1');
    const mine = await client.postOffer({ ...ONE_XBT, strategyId: null });
    const got = node.addReceivedBid(mine, '1');
    expect((await client.myBids()).map((b) => b.id)).toEqual([sent]);
    const bids = await client.receivedBids();
    expect(bids).toHaveLength(1);
    // The coins read the offer's way round: what this node sends, then what it gets
    expect(bids[0]).toMatchObject({ id: got, offerId: mine, coinFrom: 'Bitcoin Blake2b', coinTo: 'Bitcoin', amountFrom: '1', amountTo: '0.00385', state: 'Received' });
    expect(bsxBidWaits(bids[0], node.now)).toBe(true);
    expect((await client.receivedBids({ offerId: mine })).map((b) => b.id)).toEqual([got]);
    expect(await client.receivedBids({ offerId: theirs })).toHaveLength(1);

    await client.acceptBid(got);
    const after = (await client.receivedBids())[0];
    expect(after.state).toBe('Accepted');
    expect(bsxBidWaits(after, node.now)).toBe(false);
    expect((await client.balances()).find((b) => b.ticker === 'BTCB2')?.balance).toBe('2.25');
    // All of a one-time offer is in a swap: neither up nor filled yet
    expect(bsxOfferStatus((await client.myOffers())[0])).toBe('swapping');
    node.advance(got, 'Completed');
    const done = (await client.myOffers())[0];
    // The node took the sold offer off the book by itself, and it still reads as filled
    expect(done).toMatchObject({ revoked: true, exhausted: true, fills: 1 });
    expect(bsxOfferStatus(done)).toBe('filled');
  });

  it('accepts a matching bid by itself on an offer posted with that rule', async () => {
    const { client, node } = setup();
    node.fund('BTCB2', '3.25');
    const mine = await client.postOffer(ONE_XBT);
    node.addReceivedBid(mine, '1');
    const bids = await client.receivedBids();
    expect(bids[0].state).toBe('Accepted');
    expect(bsxBidWaits(bids[0], node.now)).toBe(false);
  });

  it('knows which bids still wait for their maker', () => {
    expect(bsxBidWaits({ state: 'Received', expireAt: 2000 }, 1000)).toBe(true);
    expect(bsxBidWaits({ state: 'Auto accept failed', expireAt: 2000 }, 1000)).toBe(true);
    expect(bsxBidWaits({ state: 'Received', expireAt: null }, 1000)).toBe(true);
    expect(bsxBidWaits({ state: 'Received', expireAt: 1000 }, 1000)).toBe(false);
    for (const state of ['Sent', 'Accepted', 'Auto accept delay', 'Completed', 'Expired', 'Script coin locked']) expect(bsxBidWaits({ state, expireAt: 2000 }, 1000)).toBe(false);
  });

  it('passes on the node’s refusal to accept a bid, as certain', async () => {
    const { client, node } = setup();
    node.fund('BTCB2', '3.25');
    const mine = await client.postOffer({ ...ONE_XBT, strategyId: null });
    const got = node.addReceivedBid(mine, '1');
    node.now += 700;
    const e = await client.acceptBid(got).catch((x: unknown) => x);
    expect((e as BsxError).message).toBe('Bid expired');
    expect(bsxUncertain(e)).toBe(false);
    expect((await client.receivedBids())[0].state).toBe('Received');
  });

  it('calls an accept uncertain when its answer was lost, sends it only once, and the bid’s state tells', async () => {
    const { client, node, wire } = setup();
    node.fund('BTCB2', '3.25');
    const mine = await client.postOffer({ ...ONE_XBT, strategyId: null });
    const got = node.addReceivedBid(mine, '1');
    wire.loseAnswerOf = new RegExp(`^/json/bids/${got}$`);
    const e = await client.acceptBid(got).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BsxUnreachable);
    expect(bsxUncertain(e)).toBe(true);
    expect(wire.sent.filter((r) => r.url.endsWith(`/json/bids/${got}`))).toHaveLength(1);
    expect((await client.receivedBids())[0].state).toBe('Accepted');
  });

  it('takes an offer off the book, and reads one that ran out of time as ended', async () => {
    const { client, node } = setup();
    node.fund('BTCB2', '3.25');
    const first = await client.postOffer(ONE_XBT);
    const second = await client.postOffer({ ...ONE_XBT, mode: 'standing' });
    await client.revokeOffer(first);
    node.now += 2 * 3600;
    const mine = await client.myOffers();
    expect(mine.map((o) => [o.id, bsxOfferStatus(o)])).toEqual([
      [second, 'ended'],
      [first, 'revoked'],
    ]);
    const e = await client.revokeOffer('ab'.repeat(28)).catch((x: unknown) => x);
    expect((e as BsxError).message).toBe('Offer not found');
  });

  it('reads an offer the node keeps no count for as up, ended or revoked and nothing more', async () => {
    const { client, node } = setup();
    node.addOffer('BTCB2', 'BTC', '0.25', '0.00382', { own: true });
    node.addOffer('BTCB2', 'BTC', '0.25', '0.00382', { own: true, expired: true });
    node.addOffer('BTCB2', 'BTC', '0.25', '0.00382', { own: true, revoked: true });
    const mine = await client.myOffers();
    expect(mine.map((o) => o.mode)).toEqual([null, null, null]);
    expect(mine.map(bsxOfferStatus)).toEqual(['revoked', 'ended', 'up']);
  });
});

describe('coin pictures', () => {
  it('has a picture in public/coins for every coin on the list, and no picture left off it', () => {
    for (const ticker of BSX_COIN_ICONS) expect(existsSync(`public/coins/${ticker}.png`)).toBe(true);
    const files = readdirSync('public/coins').filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4));
    expect(files.sort()).toEqual([...BSX_COIN_ICONS].sort());
  });

  it('covers every coin the pretend BasicSwap has a wallet for', async () => {
    const { client } = setup();
    for (const c of await client.coins()) expect(BSX_COIN_ICONS.has(c.ticker)).toBe(true);
  });
});
