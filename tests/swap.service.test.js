'use strict';

// Hub swap service over the V1 typed bodies from a sibling `@fabric/core` checkout
// (`FABRIC_CORE`, default `../fabric-clean`); skipped without one.

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

const SwapService = require('../services/swap');

const CORE_DIR = path.resolve(process.env.FABRIC_CORE || path.join(__dirname, '..', '..', 'fabric-clean'));
const HAS_CORE = fs.existsSync(path.join(CORE_DIR, 'types', 'swap', 'bodies.js'));

function loadCore () {
  return {
    Message: require(path.join(CORE_DIR, 'types', 'message')),
    Settlement: require(path.join(CORE_DIR, 'types', 'settlement')),
    bodies: require(path.join(CORE_DIR, 'types', 'swap', 'bodies')),
    terms: require(path.join(CORE_DIR, 'functions', 'swapTerms'))
  };
}

function memoryFs () {
  const files = new Map();
  return {
    files,
    async publish (name, doc) { files.set(name, Buffer.from(doc)); },
    readFile (name) { return files.has(name) ? files.get(name) : null; }
  };
}

class FakePeer extends EventEmitter {
  constructor () { super(); this.markets = new Set(); this.sent = []; }
  subscribeMarket (m) { this.markets.add(Buffer.from(m, 'hex').toString('hex')); }
  unsubscribeMarket (m) { this.markets.delete(m); }
  broadcast (message) { this.sent.push(message.type); }
}

describe('services/swap', function () {
  this.timeout(20000);
  let core;
  let bip32;
  const market = crypto.randomBytes(32).toString('hex');

  before(function () {
    if (!HAS_CORE) return this.skip();
    core = loadCore();
    const Key = require(path.join(CORE_DIR, 'types', 'key'));
    bip32 = new Key({ seed: 'swap service test seed' });
  });

  function service (extra = {}) {
    const peer = new FakePeer();
    const files = memoryFs();
    const svc = new SwapService(Object.assign({ network: 'regtest', core, markets: [market] }, extra));
    svc.attach({ peer, fs: files, key: bip32, now: () => 1000000 });
    return { svc, peer, files };
  }

  const entry = { slot: 0, asset: 'btc', side: 'ask', premiumPpm: 1000, feeSats: 0n, minSats: 100000n, maxSats: 500000n, prepaySats: 0n, refundLockBlocks: 144 };

  it('refuses mainnet', async function () {
    const svc = new SwapService({ network: 'mainnet', core });
    assert.strictEqual(svc.available, false);
    assert.match(svc.unavailableReason, /mainnet/);
  });

  it('subscribes only to markets it was told to follow', async function () {
    const { svc, peer } = service();
    await svc.start();
    assert.deepStrictEqual([...peer.markets], [market]);
    assert.deepStrictEqual(svc.markets(), [market]);
    const other = crypto.randomBytes(32).toString('hex');
    assert.throws(() => svc.publishAd(other, [entry]), /subscribe/);
  });

  it('publishes a signed ad to subscribed peers and lists it', async function () {
    const { svc, peer } = service();
    await svc.start();
    const ad = svc.publishAd(market, [entry]);
    assert.ok(core.bodies.SwapAd.verify(ad));
    assert.deepStrictEqual(peer.sent, ['SWAP_AD']);
    const ads = svc.listAds();
    assert.strictEqual(ads.length, 1);
    assert.strictEqual(ads[0].entries[0].minSats, '100000');
  });

  it('keeps remote ads only for followed markets and drops expired or denied ones', async function () {
    const { svc } = service();
    await svc.start();
    const secret = crypto.randomBytes(32);
    const { schnorr } = require('@noble/curves/secp256k1.js');
    const author = Buffer.from(schnorr.getPublicKey(secret));
    const mk = (marketId, expiresAt = 2000n) => core.bodies.SwapAd.sign({
      marketId: Buffer.from(marketId, 'hex'), author, network: 'regtest', createdAt: 900n, expiresAt, nonce: crypto.randomBytes(32), entries: [entry]
    }, secret);
    await svc.handle({ name: 'SwapAd', fields: mk(market) });
    await svc.handle({ name: 'SwapAd', fields: mk(crypto.randomBytes(32).toString('hex')) });
    await svc.handle({ name: 'SwapAd', fields: mk(market, 950n) });
    assert.strictEqual(svc.listAds().length, 1);
    // advisory against the author hides it
    const advisory = core.bodies.SwapAdvisory.sign({ marketId: Buffer.from(market, 'hex'), subject: author, author: crypto.randomBytes(32), code: 'fraud', text: '', createdAt: 1n }, secret);
    await svc.handle({ name: 'SwapAdvisory', fields: advisory });
    assert.strictEqual(svc.listAds().length, 0);
  });

  it('stores ads as bytes and reloads them', async function () {
    const a = service();
    await a.svc.start();
    a.svc.publishAd(market, [entry]);
    await a.svc._saveAds();
    const raw = a.files.files.get('swap/ads.bin');
    assert.ok(Buffer.isBuffer(raw) && raw.length > 0);
    assert.notStrictEqual(raw[0], 0x7b, 'no JSON on disk');
    const b = new SwapService({ network: 'regtest', core, markets: [market] });
    b.attach({ peer: new FakePeer(), fs: a.files, key: bip32, now: () => 1000000 });
    await b.start();
    assert.strictEqual(b.listAds().length, 1);
  });

  it('applies policy to requests', async function () {
    const { svc } = service({ policy: { minSats: 100000, maxSats: 500000, deny: ['aa'.repeat(32)] } });
    const base = { author: Buffer.alloc(32, 1), amountSats: 200000n, premiumPpm: 1000, channelId: 0n };
    assert.strictEqual(svc.evaluate(base, entry), null);
    assert.strictEqual(svc.evaluate(Object.assign({}, base, { amountSats: 10n }), entry), 'amount');
    assert.strictEqual(svc.evaluate(Object.assign({}, base, { premiumPpm: 5 }), entry), 'terms');
    assert.strictEqual(svc.evaluate(Object.assign({}, base, { author: Buffer.alloc(32, 0xaa) }), entry), 'denied');
  });
});
