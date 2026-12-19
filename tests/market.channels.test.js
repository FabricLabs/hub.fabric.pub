'use strict';

const assert = require('assert');
const crypto = require('crypto');
const bitcoin = require(require.resolve('bitcoinjs-lib', { paths: [require.resolve('@fabric/core/types/channel')] }));
const Key = require('@fabric/core/types/key');
const Message = require('@fabric/core/types/message');
const MarketService = require('../services/market');

const NET = bitcoin.networks.regtest;

function memoryFs () {
  const files = new Map();
  return {
    files,
    publish: async (path, data) => { files.set(path, JSON.stringify(data)); },
    readFile: (path) => files.get(path) || null
  };
}

describe('Hub MarketService payment channels (Phase 4)', function () {
  // Channel opens sign several Taproot PSBTs; slow CI runners exceed mocha's 2s default.
  this.timeout(20000);
  it('is disabled by default and refuses without a key', function () {
    const m = new MarketService();
    assert.strictEqual(m.channelsStatus().available, false);
    const on = new MarketService({ channels: { enable: true } });
    assert.strictEqual(on.channelsStatus().reason, 'unavailable');
  });

  it('creates the channel book on the first block, before any channel call', async function () {
    const key = new Key({ private: crypto.randomBytes(32).toString('hex') });
    const m = new MarketService({ channels: { enable: true } }).attach({ hub: { bitcoin: null }, fs: memoryFs(), key });
    assert.strictEqual(m.channels, null);
    await m.onBitcoinBlock({ height: 42 });
    assert.ok(m.channels, 'block hook initializes the book so the tip is recorded');
  });

  it('opens a channel as funder, mirrors the counterparty, routes bodies, persists', async function () {
    const fsA = memoryFs();
    const fsB = memoryFs();
    const keyA = new Key();
    const keyB = new Key();
    const relayed = { a: [], b: [] };
    const walletAddresses = [];
    const chain = {
      network: 'regtest',
      height: 0,
      getTransactionInfo: async () => ({ confirmations: 6 }),
      // Inbound channels pay the acceptor at a Hub wallet address (never one the opener names).
      getUnusedAddress: async () => {
        const address = bitcoin.payments.p2wpkh({ pubkey: Buffer.from(new Key().public.encodeCompressed('hex'), 'hex'), network: NET }).address;
        walletAddresses.push(address);
        return address;
      }
    };
    const hubFor = (sink) => ({ agent: { relayFrom: async (_from, msg) => { sink.push(Message.tryParseLegacyBody(msg).value.object); } }, bitcoin: chain, settings: { bitcoin: { network: 'regtest' } } });
    const A = new MarketService({ channels: { enable: true } }).attach({ hub: hubFor(relayed.a), fs: fsA, key: keyA });
    const B = new MarketService({ channels: { enable: true } }).attach({ hub: hubFor(relayed.b), fs: fsB, key: keyB });
    const pubB = keyB.public.encodeCompressed('hex');
    const addr = (k) => bitcoin.payments.p2wpkh({ pubkey: Buffer.from(k.public.encodeCompressed('hex'), 'hex'), network: NET }).address;

    // Funding tx paying the channel address this pair derives.
    const Channel = require('@fabric/core/types/channel');
    const funding = Channel.buildFunding({ network: 'regtest', localPubkey: keyA.public.encodeCompressed('hex'), remotePubkey: pubB, expireAfter: 9000 });
    const tx = new bitcoin.Transaction();
    tx.addInput(crypto.randomBytes(32), 0);
    tx.addOutput(bitcoin.address.toOutputScript(funding.address, NET), BigInt(30000));

    const opened = A.channelOpen({ remotePubkey: pubB, fundedTxHex: tx.toHex(), capacitySats: 30000, expireAfter: 9000, localAddress: addr(keyA), remoteAddress: addr(keyB), aliases: ['peer-b'] });
    assert.strictEqual(opened.open.type, 'ChannelOpen');
    assert.strictEqual(relayed.a.length, 1);

    // Pump the gossip both ways until quiet (open → reply → ack, later proposal → reply → revoke).
    const pump = () => {
      let moved = true;
      while (moved) {
        moved = false;
        while (relayed.a.length) { moved = true; B.ingestChannelMessage(relayed.a.shift(), { sellerId: 'peer-a' }); }
        while (relayed.b.length) { moved = true; A.ingestChannelMessage(relayed.b.shift(), { sellerId: 'peer-b' }); }
      }
    };
    // The funding is confirmed (the block hook feeds this from RPC on a real Hub).
    for (const m of [A, B]) m._ensureChannels().setConfirmations(tx.getId(), 6);
    // The acceptor checks the channel lifetime against its tip; the funder has none yet.
    await B.onBitcoinBlock({ height: 100 });
    pump();
    assert.strictEqual(A.channelsStatus().channels[0].fullySigned, true);
    assert.strictEqual(A.channelsStatus().channels[0].status, 'open');
    const opening = 30000 - B.channels.get(opened.channelId).state.feeSats - 2 * Channel.DEFAULTS.anchorSats;
    assert.strictEqual(B.channelsStatus().channels[0].balances.remoteSats, opening);
    assert.strictEqual(B.ingestChannelMessage({ type: 'ChannelOpen', channelId: 'nope' }), null);
    const payout = B.channels.get(opened.channelId).localAddress;
    assert.ok(walletAddresses.includes(payout), 'acceptor payout is a Hub wallet address');
    assert.notStrictEqual(payout, addr(keyB), 'not the address the opener named');
    assert.strictEqual(A.channels.get(opened.channelId).remoteAddress, payout, 'the funder adopted it');

    // No chain view yet → no new HTLCs (stale-tip guard). Hosts feed tips from the block hook.
    const sA = A.channels.get(opened.channelId);
    assert.throws(() => sA.offerHtlc({ amountSats: 1000, paymentHashHex: '11'.repeat(32), expireAfter: 8000 }), /tip unknown or stale/);
    await A.onBitcoinBlock({ height: 100 });
    await B.onBitcoinBlock({ height: 100 });

    // Seller-fulfils: B holds a preimage through its `preimageFor` hook; A
    // offers an HTLC for its hash, B's Book fulfils it, and A learns the
    // preimage from the `ChannelHtlcFulfill`. Nobody hands it over out of band.
    // (Sealed document keys are never released this way: documents are sold
    // through document exchanges.)
    const sB = B.channels.get(opened.channelId);
    const preimage = crypto.randomBytes(32);
    const paymentHashHex = crypto.createHash('sha256').update(preimage).digest('hex');
    B.settings.channels = Object.assign({}, B.settings.channels || {}, {
      preimageFor: (h) => (h === paymentHashHex ? preimage.toString('hex') : null)
    });
    const settled = [];
    A.on('channelHtlcSettled', (ev) => settled.push(ev));
    A.channels.publish(sA.offerHtlc({ amountSats: 2000, paymentHashHex, expireAfter: 8000 }), sA);
    // Step the gossip one hop at a time so we can snapshot A's commitment while
    // the HTLC is still pending (the seller fulfils as soon as it is committed).
    let staleA = null;
    for (let guard = 0; guard < 20 && !staleA; guard++) {
      if (relayed.a.length) B.ingestChannelMessage(relayed.a.shift(), { sellerId: 'peer-a' });
      else if (relayed.b.length) A.ingestChannelMessage(relayed.b.shift(), { sellerId: 'peer-b' });
      if (sA.state.htlcs.length === 1 && !sA.busy) staleA = sA.finalize();
    }
    assert.ok(staleA, 'captured the commitment with the HTLC pending');
    pump();
    assert.strictEqual(sB.state.htlcs.length, 0, 'seller fulfilled the committed HTLC itself');
    assert.strictEqual(sB.balances.localSats, 2000);
    assert.strictEqual(A.channelsStatus().channels[0].revokedStates, 2);
    assert.strictEqual(sA.busy, false);
    assert.strictEqual(settled.length, 1);
    assert.strictEqual(settled[0].preimageHex, preimage.toString('hex'), 'buyer learned the preimage from ChannelHtlcFulfill');
    assert.strictEqual(settled[0].paymentHashHex, paymentHashHex);

    // A broadcasts the revoked state; B's block hook detects it, builds justice, gossips a FraudProof
    // that carries an SPV inclusion proof when the host supplies the block header + txids.
    const { merkleRootFromTxids } = require('@fabric/core/types/block');
    const staleTxid = bitcoin.Transaction.fromHex(staleA.txHex).getId();
    const txids = [crypto.randomBytes(32).toString('hex'), staleTxid, crypto.randomBytes(32).toString('hex')];
    const header = Buffer.alloc(80);
    header.writeInt32LE(0x20000000, 0);
    Buffer.from(merkleRootFromTxids(txids), 'hex').reverse().copy(header, 36);
    header.writeUInt32LE(0x207fffff, 72); // regtest bits: the header must meet its own target
    const blockHashOf = (h) => Buffer.from(crypto.createHash('sha256').update(crypto.createHash('sha256').update(h).digest()).digest()).reverse().toString('hex');
    for (let nonce = 0; parseInt(blockHashOf(header).slice(0, 2), 16) > 0x7f; nonce++) header.writeUInt32LE(nonce, 76);
    const blockHash = blockHashOf(header);
    const breaches = [];
    B.on('channelBreach', (obs) => breaches.push(obs));
    const result = await B.onBitcoinBlock({ height: 120, txHexes: [staleA.txHex], blockHeaderHex: header.toString('hex'), txids });
    assert.strictEqual(result.observations.length, 1);
    assert.strictEqual(breaches[0].kind, 'stale');
    assert.strictEqual(breaches[0].number, 1);
    const proof = relayed.b.pop();
    assert.strictEqual(proof.type, 'FraudProof');
    const Witness = require('@fabric/core/types/witness');
    const fp = Witness.FraudProof.fromBody(proof);
    // Verifiers must know the header is on their chain (ChallengeService#chainViewFor resolves it via bitcoind).
    const chainView = { headerKnown: (h) => h === blockHash, confirmations: (h) => (h === blockHash ? 6 : 0) };
    assert.strictEqual(fp.verify(chainView).ok, true, 'inclusion proof against a known header establishes the broadcast');
    assert.strictEqual(fp.verify(chainView).evidence, 'inclusion');
    assert.ok(breaches[0].justice && breaches[0].justice.txHex, 'justice sweeps to a fresh Hub wallet address');

    await A._persist();
    assert.ok(fsA.files.has('fabric/market-channels.json'));
    const A2 = new MarketService({ channels: { enable: true } }).attach({ hub: hubFor([]), fs: fsA, key: keyA });
    await A2.start();
    assert.strictEqual(A2.channelsStatus().channels[0].channelId, opened.channelId);
    await A2.stop();
  });
});
