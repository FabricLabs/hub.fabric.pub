'use strict';

const assert = require('assert');
const crypto = require('crypto');
const Key = require('@fabric/core/types/key');
const Htlc = require('@fabric/core/types/htlc');
const Hub = require('../services/hub');
const hubSealedDocument = require('../functions/hubSealedDocument');

const PRICE = 2000;

function sellerHub ({ tip = 100, confirmations = 1, valueSats = PRICE, payTo } = {}) {
  const seller = new Key();
  const buyer = new Key();
  const preimage = crypto.randomBytes(32);
  const paymentHashHex = crypto.createHash('sha256').update(preimage).digest('hex');
  const terms = {
    seller: seller.pubkey,
    buyer: buyer.pubkey,
    paymentHashHex,
    priceSats: PRICE,
    refundLocktime: tip + 144
  };
  const htlc = new Htlc({
    network: 'regtest',
    claimPubkey: terms.seller,
    refundPubkey: terms.buyer,
    paymentHash: paymentHashHex,
    refundLocktime: terms.refundLocktime
  });
  const txid = 'ab'.repeat(32);
  const chain = { tip, confirmations };
  const files = new Map();
  const revealed = [];
  const claimed = [];
  const hub = Object.create(Hub.prototype);
  hub.settings = { bitcoin: { network: 'regtest' } };
  hub.fs = {
    readFile: (p) => (files.has(p) ? files.get(p) : null),
    publish: (p, v) => { files.set(p, typeof v === 'string' ? v : JSON.stringify(v)); }
  };
  hub.bitcoin = {
    network: 'regtest',
    _makeRPCRequest: async (method) => {
      if (method === 'getblockcount') return chain.tip;
      if (method === 'getrawtransaction') {
        return {
          hex: '00',
          confirmations: chain.confirmations,
          vout: [{ n: 0, value: valueSats / 1e8, scriptPubKey: { address: payTo || htlc.address } }]
        };
      }
      throw new Error(`unexpected ${method}`);
    }
  };
  hub._getBitcoinService = () => hub.bitcoin;
  hub._mergePersistedTxLabel = () => {};
  hub._scheduleDocumentExchangePersist = () => {};
  hub._claimDocumentExchange = async (id) => {
    claimed.push(id);
    hub._documentExchangeClaims().get(id).claimTxid = 'cd'.repeat(32);
  };
  hub.agent = {
    key: { pubkey: seller.pubkey },
    documentExchangePreimage: (hash, opts) => (hash === paymentHashHex && opts.amountSats === PRICE ? preimage.toString('hex') : null),
    revealDocumentExchange: (id) => { revealed.push(id); return { ok: true }; }
  };
  const funded = (over = {}) => Object.assign({
    exchangeId: 'ee'.repeat(32),
    rail: 'htlc',
    funded: { txid, vout: 0 },
    terms
  }, over);
  return { hub, chain, files, revealed, claimed, funded, terms, htlc, preimage };
}

describe('Hub document exchange seller', function () {
  it('reveals and claims a confirmed HTLC that pays the price, keeping the secret on disk', async function () {
    const t = sellerHub();
    const record = await t.hub._onDocumentExchangeFunded(t.funded());
    assert.strictEqual(record.paymentAddress, t.htlc.address);
    assert.strictEqual(record.preimageHex, t.preimage.toString('hex'));
    assert.ok(record.revealedAt);
    assert.deepStrictEqual(t.revealed, [t.funded().exchangeId]);
    assert.deepStrictEqual(t.claimed, [t.funded().exchangeId]);
    const saved = JSON.parse(t.files.get('bitcoin/exchange-claims.json'));
    assert.strictEqual(saved.claims[t.funded().exchangeId].preimageHex, t.preimage.toString('hex'));

    const again = await t.hub._onDocumentExchangeFunded(t.funded());
    assert.strictEqual(again, record, 'a repeated notice is the same claim');
    assert.strictEqual(t.revealed.length, 1, 'revealed once');
  });

  it('waits for the claim write and retries if publishing rejects', async function () {
    const t = sellerHub();
    const publish = t.hub.fs.publish;
    let rejectWrite;
    let started;
    const writing = new Promise((resolve) => { started = resolve; });
    t.hub.fs.publish = () => new Promise((resolve, reject) => {
      rejectWrite = reject;
      started();
    });
    const funding = t.hub._onDocumentExchangeFunded(t.funded());
    await writing;
    assert.deepStrictEqual(t.revealed, []);
    rejectWrite(new Error('disk unavailable'));
    assert.strictEqual((await funding).status, 'pending');
    assert.deepStrictEqual(t.revealed, []);
    t.hub.fs.publish = publish;
    const reveal = t.hub.agent.revealDocumentExchange;
    t.hub.agent.revealDocumentExchange = (id) => {
      const saved = JSON.parse(t.files.get('bitcoin/exchange-claims.json')).claims[id];
      assert.strictEqual(saved.preimageHex, t.preimage.toString('hex'));
      assert.strictEqual(saved.revealedAt, undefined);
      return reveal(id);
    };
    await t.hub._tickDocumentExchanges();
    const saved = JSON.parse(t.files.get('bitcoin/exchange-claims.json'));
    assert.ok(saved.claims[t.funded().exchangeId].revealedAt);
  });

  it('looks for confirmed funding by block hash when txindex is unavailable', async function () {
    const t = sellerHub();
    const rpc = t.hub.bitcoin._makeRPCRequest;
    const txid = t.funded().funded.txid;
    t.hub.bitcoin._makeRPCRequest = async (method, args) => {
      if (method === 'getblockhash') return `block-${args[0]}`;
      if (method === 'getblock') return { tx: args[0] === 'block-99' ? [txid] : [] };
      if (method === 'getrawtransaction' && args[2] !== 'block-99') throw new Error('no txindex');
      return rpc(method, args);
    };
    const record = await t.hub._onDocumentExchangeFunded(t.funded());
    assert.ok(record.revealedAt);
    assert.deepStrictEqual(t.claimed, [t.funded().exchangeId]);
  });

  it('waits for a confirmation, then settles on the next block', async function () {
    const t = sellerHub({ confirmations: 0 });
    const pending = await t.hub._onDocumentExchangeFunded(t.funded());
    assert.strictEqual(pending.status, 'pending');
    assert.deepStrictEqual(t.revealed, []);
    t.chain.confirmations = 1;
    await t.hub._tickDocumentExchanges();
    assert.deepStrictEqual(t.revealed, [t.funded().exchangeId]);
    assert.deepStrictEqual(t.claimed, [t.funded().exchangeId]);
  });

  it('gives up on an unconfirmed payment once inside the refund-lock margin', async function () {
    const t = sellerHub({ confirmations: 0 });
    await t.hub._onDocumentExchangeFunded(t.funded());
    t.chain.tip = t.terms.refundLocktime - Htlc.CLAIM_SAFETY_BLOCKS + 1;
    t.chain.confirmations = 1;
    await t.hub._tickDocumentExchanges();
    const record = t.hub._documentExchangeClaims().get(t.funded().exchangeId);
    assert.strictEqual(record.claimAbandoned, true);
    assert.deepStrictEqual(t.revealed, [], 'never reveals what it cannot claim in time');
  });

  it('reveals nothing for an output that underpays or pays elsewhere', async function () {
    const short = sellerHub({ valueSats: PRICE - 1 });
    assert.match((await short.hub._onDocumentExchangeFunded(short.funded())).message, /price is 2000/);
    const elsewhere = sellerHub({ payTo: 'bcrt1qsomewhereelse' });
    assert.match((await elsewhere.hub._onDocumentExchangeFunded(elsewhere.funded())).message, /does not pay the exchange HTLC/);
    assert.deepStrictEqual(short.revealed.concat(elsewhere.revealed), []);
  });

  it('abandons missing and underpaid funding when the refund lock approaches', async function () {
    const missing = sellerHub();
    const short = sellerHub({ valueSats: PRICE - 1 });
    missing.hub.bitcoin._makeRPCRequest = async (method) => {
      if (method === 'getblockcount') return missing.chain.tip;
      throw new Error('transaction unavailable');
    };
    for (const t of [missing, short]) {
      assert.strictEqual((await t.hub._onDocumentExchangeFunded(t.funded())).status, 'pending');
      t.chain.tip = t.terms.refundLocktime - Htlc.CLAIM_SAFETY_BLOCKS + 1;
      await t.hub._tickDocumentExchanges();
      assert.strictEqual(t.hub._documentExchangeClaims().get(t.funded().exchangeId).claimAbandoned, true);
      assert.deepStrictEqual(t.revealed, []);
    }
  });

  it('refuses terms for another seller key, and leaves other rails to the channel book', async function () {
    const t = sellerHub();
    const other = await t.hub._onDocumentExchangeFunded(t.funded({ terms: Object.assign({}, t.terms, { seller: new Key().pubkey }) }));
    assert.match(other.message, /another seller key/);
    const channel = await t.hub._onDocumentExchangeFunded(t.funded({ rail: 'channel' }));
    assert.strictEqual(channel.status, 'ignored');
    assert.deepStrictEqual(t.revealed, []);
  });
});

describe('Hub document exchange listings', function () {
  it('withdraws a stale listing with missing keys and avoids rereading known plaintext files', function () {
    const { hub } = sellerHub();
    const listed = { sealed: { record: { blobTotal: 1 } } };
    hub._state = { content: { collections: { documents: {
      sealed: { published: true, purchasePriceSats: PRICE + 1 },
      plaintext: { published: true, purchasePriceSats: PRICE }
    } } } };
    hub._documentSalesRefusal = () => null;
    hub.agent._state = { content: { documentSealedBlobs: listed, documentRates: { sealed: PRICE } } };
    hub.agent.publishSealedDocument = () => assert.fail('neither document has keys');
    hub.agent.withdrawSealedDocument = (id) => delete listed[id];
    const sealed = hubSealedDocument.sealForSale(Buffer.from('sealed'), { documentId: 'sealed' }).stored;
    let plaintextReads = 0;
    hub._readDocumentFile = (id) => {
      if (id === 'sealed') return sealed;
      plaintextReads++;
      return { contentBase64: 'YQ==' };
    };
    assert.deepStrictEqual(hub._syncDocumentExchangeListings().withdrawn, ['sealed']);
    hub._syncDocumentExchangeListings();
    assert.strictEqual(plaintextReads, 1);
  });
});

describe('hubSealedDocument', function () {
  it('seals for sale, rebuilds the seller Document from the stored file, and opens it', function () {
    const plain = crypto.randomBytes(70 * 1024 + 3);
    const { doc, stored, keys } = hubSealedDocument.sealForSale(plain, { documentId: 'doc1' });
    assert.strictEqual(stored.encryption.perBlob, true);
    assert.strictEqual(stored.parts.length, doc.blobTotal);
    assert.ok(!Buffer.from(stored.contentBase64, 'base64').includes(plain.subarray(0, 64)), 'the stored file is ciphertext');

    const files = new Map();
    const fs = { readFile: (p) => files.get(p), publish: async (p, v) => { files.set(p, v); } };
    return hubSealedDocument.writeKeys(fs, 'doc1', keys).then(() => {
      assert.ok(files.has(hubSealedDocument.keysPath('doc1')));
      const read = hubSealedDocument.readKeys(fs, 'doc1');
      const rebuilt = hubSealedDocument.documentFromStore(stored, read);
      assert.strictEqual(rebuilt.merkleRootHex, doc.merkleRootHex);
      assert.ok(hubSealedDocument.openSealed(stored, read).equals(plain));
    });
  });

  it('refuses keys that do not match the stored file', function () {
    const a = hubSealedDocument.sealForSale(Buffer.from('first document'), { documentId: 'a' });
    const b = hubSealedDocument.sealForSale(Buffer.from('second document'), { documentId: 'b' });
    assert.throws(() => hubSealedDocument.documentFromStore(a.stored, b.keys), /does not match|do not match/);
    assert.strictEqual(hubSealedDocument.parseKeys('{"type":"other"}'), null);
    assert.strictEqual(hubSealedDocument.readKeys({ readFile: () => null }, 'x'), null);
  });

  it('never prices a blob below the HTLC minimum', function () {
    const { HTLC_MINIMUM_SATS } = require('@fabric/core/constants');
    assert.strictEqual(hubSealedDocument.rateSatsPerBlob(0, 3), 0);
    assert.strictEqual(hubSealedDocument.rateSatsPerBlob(900, 3), HTLC_MINIMUM_SATS);
    assert.strictEqual(hubSealedDocument.rateSatsPerBlob(30000, 3), 10000);
  });
});
