'use strict';

const assert = require('assert');
const market = require('../functions/documentInventoryMarket');

describe('documentInventoryMarket', function () {
  it('is off by default and republish implies accumulate', function () {
    const off = market.normalizeMarketPolicy({}, {});
    assert.strictEqual(off.accumulatePeerInventories, false);
    assert.strictEqual(off.republishWithMarkup, false);
    assert.strictEqual(off.markupBps, 1000);

    const on = market.normalizeMarketPolicy({
      documents: { market: { republishWithMarkup: true, markupBps: 250, markupSats: 7 } }
    }, {});
    assert.strictEqual(on.accumulatePeerInventories, true);
    assert.strictEqual(on.republishWithMarkup, true);
    assert.strictEqual(on.markupBps, 250);
    assert.strictEqual(on.markupSats, 7);
  });

  it('computes markup list price from bps plus flat sats', function () {
    assert.strictEqual(market.markupListPrice(1000, { markupBps: 1000, markupSats: 0 }), 1100);
    assert.strictEqual(market.markupListPrice(0, { markupBps: 1000, markupSats: 800 }), 800);
    assert.strictEqual(market.markupListPrice(50, { markupBps: 0, markupSats: 0, minPriceSats: 2000 }), 2000);
  });

  it('never lists a paid price below the mainnet HTLC minimum', function () {
    assert.strictEqual(market.HTLC_MINIMUM_SATS, 716);
    assert.strictEqual(market.markupListPrice(1, { markupBps: 1000, markupSats: 0 }), 716);
    assert.strictEqual(market.markupListPrice(50, { markupBps: 0, markupSats: 0, minPriceSats: 80 }), 716);
    assert.strictEqual(market.markupListPrice(0, { markupBps: 1000, markupSats: 0 }), 0, 'free stays free');
  });

  it('replaces a peer snapshot and sorts cheapest first', function () {
    const map = {};
    const peerA = { peerPubkey: '02' + 'aa'.repeat(32), peerAlias: 'Wing' };
    const peerB = { peerPubkey: '02' + 'bb'.repeat(32), peerAlias: 'Ops' };
    const fileId = 'ab'.repeat(32);
    market.replacePeerOffers(map, peerA, [{
      id: fileId,
      name: 'brief.txt',
      mime: 'text/plain',
      purchasePriceSats: 25,
      published: true,
      size: 12
    }]);
    market.replacePeerOffers(map, peerB, [{
      id: fileId,
      name: 'brief.txt',
      mime: 'text/plain',
      rateSats: 10,
      published: true,
      size: 12
    }]);
    market.replacePeerOffers(map, peerA, []);
    const offers = market.offersForDocument(map, fileId);
    assert.strictEqual(offers.length, 1);
    assert.strictEqual(offers[0].peerAlias, 'Ops');
    assert.strictEqual(offers[0].purchasePriceSats, 10);

    const catalog = market.mergeCatalog([], market.listOffers(map));
    assert.strictEqual(catalog.length, 1);
    assert.strictEqual(catalog[0].local, false);
    assert.strictEqual(catalog[0].source, 'peer');
    assert.strictEqual(catalog[0].purchasePriceSats, 10);
  });

  it('drops address-only offers once their session closes and keeps signed and local ones', function () {
    const map = {
      a: { peerAddress: '127.0.0.1:50001' },
      b: { peerAddress: '127.0.0.1:50002' },
      c: { peerAddress: '127.0.0.1:50003', peerPubkey: '02' + 'ab'.repeat(32) },
      d: { local: true }
    };
    const dropped = market.dropClosedSessionOffers(map, (addr) => addr === '127.0.0.1:50002');
    assert.strictEqual(dropped, 1);
    assert.deepStrictEqual(Object.keys(map), ['b', 'c', 'd']);
  });

  it('keeps every page of one paged inventory and drops the previous snapshot', function () {
    const map = {};
    const peer = { peerPubkey: '02' + 'ab'.repeat(32), peerAlias: 'Relay' };
    const doc = (n) => ({ id: String(n).repeat(64).slice(0, 64), name: `build-${n}`, purchasePriceSats: 716, published: true });
    market.replacePeerOffers(map, peer, [doc(1), doc(2)], { inventoryId: 'aaaa' });
    market.replacePeerOffers(map, peer, [doc(3)], { inventoryId: 'aaaa' });
    assert.deepStrictEqual(market.listOffers(map).map((o) => o.name).sort(), ['build-1', 'build-2', 'build-3']);

    market.replacePeerOffers(map, peer, [doc(4)], { inventoryId: 'bbbb' });
    assert.deepStrictEqual(market.listOffers(map).map((o) => o.name), ['build-4'], 'a new snapshot replaces the old pages');

    market.replacePeerOffers(map, peer, [doc(5)]);
    assert.deepStrictEqual(market.listOffers(map).map((o) => o.name), ['build-5'], 'an unpaged response still replaces everything');
  });

  it('keys a seller by its authenticated peer id across reconnects', function () {
    const map = {};
    const doc = { id: 'ab'.repeat(32), name: 'build', purchasePriceSats: 900, published: true };
    market.replacePeerOffers(map, { peerId: 'id1seller', peerAddress: '127.0.0.1:50001' }, [doc]);
    market.replacePeerOffers(map, { peerId: 'id1seller', peerAddress: '127.0.0.1:50777' }, [doc]);
    const offers = market.listOffers(map);
    assert.strictEqual(offers.length, 1, 'a new session replaces the old row');
    assert.strictEqual(offers[0].peerAddress, '127.0.0.1:50777');
    assert.strictEqual(offers[0].peerId, 'id1seller');

    market.replacePeerOffers(map, { peerAddress: '127.0.0.1:50888' }, [doc]);
    assert.strictEqual(market.listOffers(map).length, 2, 'an address-only seller is someone else');
    assert.strictEqual(market.dropClosedSessionOffers(map, () => false), 1, 'only the address-only row goes with its session');

    market.replacePeerOffers(map, { peerId: 'id1seller', peerAddress: '127.0.0.1:51000' }, [doc]);
    assert.strictEqual(market.listOffers(map).find((o) => o.peerId === 'id1seller').peerAddress, '127.0.0.1:51000');
    market.replacePeerOffers(map, { peerId: 'id1seller', peerAddress: '127.0.0.1:51000' }, []);
    assert.ok(!market.listOffers(map).some((o) => o.peerId === 'id1seller'), 'an unlisted document drops its row');

    market.replacePeerOffers(map, { peerId: '../etc', peerAddress: '127.0.0.1:50999' }, [doc]);
    assert.ok(market.listOffers(map).every((o) => o.peerId !== '../etc'), 'an odd id is not a key');
  });

  it('decorates a local catalog row with cheapest remote without dropping the local listing', function () {
    const fileId = 'cd'.repeat(32);
    const map = {};
    market.replacePeerOffers(map, { peerPubkey: '02' + 'cc'.repeat(32), peerAlias: 'Relay' }, [{
      id: fileId,
      name: 'block.json',
      purchasePriceSats: 500,
      published: true
    }]);
    const merged = market.mergeCatalog([{
      id: fileId,
      name: 'block.json',
      purchasePriceSats: 1000,
      published: true
    }], market.listOffers(map), { includeRemoteOnly: true });
    assert.strictEqual(merged.length, 1);
    assert.strictEqual(merged[0].source, 'local');
    assert.strictEqual(merged[0].bestPeerPriceSats, 500);
    assert.ok(merged[0].offerCount >= 2);
  });

  it('republishes unpublished local files at cost plus markup', function () {
    const d = market.republishDecision({
      hasLocalFile: true,
      published: false,
      remoteOffers: [{ purchasePriceSats: 1000, local: false }],
      policy: { republishWithMarkup: true, markupBps: 1000, markupSats: 5 }
    });
    assert.strictEqual(d.action, 'publish');
    assert.strictEqual(d.costBasisSats, 1000);
    assert.strictEqual(d.purchasePriceSats, 1105);
  });

  it('raises an underpriced listing and never lowers an operator price', function () {
    const raise = market.republishDecision({
      hasLocalFile: true,
      published: true,
      publishedPriceSats: 500,
      remoteOffers: [{ purchasePriceSats: 1000 }],
      policy: { republishWithMarkup: true, markupBps: 1000, markupSats: 0 }
    });
    assert.strictEqual(raise.action, 'raise');
    assert.strictEqual(raise.purchasePriceSats, 1100);

    const keep = market.republishDecision({
      hasLocalFile: true,
      published: true,
      publishedPriceSats: 5000,
      remoteOffers: [{ purchasePriceSats: 1000 }],
      policy: { republishWithMarkup: true, markupBps: 1000, markupSats: 0 }
    });
    assert.strictEqual(keep.action, 'skip');
    assert.strictEqual(keep.reason, 'already-at-or-above-markup');

    const lower = market.republishDecision({
      hasLocalFile: true,
      published: true,
      publishedPriceSats: 5000,
      remoteOffers: [{ purchasePriceSats: 1000 }],
      policy: {
        republishWithMarkup: true,
        markupBps: 1000,
        markupSats: 0,
        neverLowerExistingPrice: false
      }
    });
    assert.strictEqual(lower.action, 'raise');
    assert.strictEqual(lower.purchasePriceSats, 1100);
  });

  it('does not invent a listing without a local blob or on free published docs', function () {
    const noFile = market.republishDecision({
      hasLocalFile: false,
      remoteOffers: [{ purchasePriceSats: 10 }],
      policy: { republishWithMarkup: true, markupBps: 1000 }
    });
    assert.strictEqual(noFile.action, 'skip');
    assert.strictEqual(noFile.reason, 'no-local-file');

    const free = market.republishDecision({
      hasLocalFile: true,
      published: true,
      publishedPriceSats: 0,
      remoteOffers: [{ purchasePriceSats: 10 }],
      policy: { republishWithMarkup: true, markupBps: 1000 }
    });
    assert.strictEqual(free.action, 'skip');
    assert.strictEqual(free.reason, 'unpriced-published');
  });

  it('requestConnectedInventories calls requestPeerInventory per live socket', function () {
    const asked = [];
    const peer = {
      connections: {
        '127.0.0.1:9': { _writeFabric: () => {} },
        dead: {}
      },
      requestPeerInventory (addr, opts) {
        asked.push({ addr, opts });
        return true;
      }
    };
    const out = market.requestConnectedInventories(peer);
    assert.strictEqual(out.requested, 1);
    assert.deepStrictEqual(out.peers, ['127.0.0.1:9']);
    assert.strictEqual(asked[0].opts.kind, 'documents');
  });

  it('reads policy from env when settings omit market flags', function () {
    const fromEnv = market.normalizeMarketPolicy({}, {
      FABRIC_DOCUMENT_MARKET_ACCUMULATE: '1',
      FABRIC_DOCUMENT_MARKET_MARKUP_BPS: '2500',
      FABRIC_DOCUMENT_MARKET_MARKUP_SATS: '3',
      FABRIC_DOCUMENT_MARKET_MIN_PRICE_SATS: '40'
    });
    assert.strictEqual(fromEnv.accumulatePeerInventories, true);
    assert.strictEqual(fromEnv.republishWithMarkup, false);
    assert.strictEqual(fromEnv.markupBps, 2500);
    assert.strictEqual(fromEnv.markupSats, 3);
    assert.strictEqual(fromEnv.minPriceSats, 40);
  });

  it('parses inventory items from GenericMessage and FABRIC offer envelopes', function () {
    const id = 'ef'.repeat(32);
    const fromObject = market.itemsFromInventoryMessage({
      object: { kind: 'documents', items: [{ id, purchasePriceSats: 9, name: 'a.txt' }] }
    });
    assert.strictEqual(fromObject.length, 1);
    assert.strictEqual(fromObject[0].id, id);

    const fromDocuments = market.itemsFromInventoryMessage({
      documents: [{ id, rateSats: 4 }]
    });
    assert.strictEqual(fromDocuments[0].rateSats, 4);

    assert.deepStrictEqual(market.itemsFromInventoryMessage(null), []);
  });

  it('omits remote-only rows when includeRemoteOnly is false', function () {
    const map = {};
    const fileId = '11'.repeat(32);
    market.replacePeerOffers(map, { peerPubkey: '02' + 'dd'.repeat(32) }, [{
      id: fileId,
      name: 'only-remote.txt',
      purchasePriceSats: 8,
      published: true
    }]);
    const hidden = market.mergeCatalog([], market.listOffers(map), { includeRemoteOnly: false });
    assert.strictEqual(hidden.length, 0);
  });

  it('formatPrice and peerLabel cover free, unset, and truncated pubkeys', function () {
    assert.strictEqual(market.formatPrice({ purchasePriceSats: 0 }), 'free');
    assert.strictEqual(market.formatPrice({}), 'unset');
    assert.ok(market.formatPrice({ purchasePriceSats: 1000 }).includes('1'));
    const pk = '02' + 'ab'.repeat(32);
    const label = market.peerLabel({ peerPubkey: pk });
    assert.ok(label.includes('…') || label.includes('\u2026'));
    assert.strictEqual(market.peerLabel({ local: true, peerAlias: 'me' }), 'me');
  });

  it('skips republish when the feature is off or no remote offers exist', function () {
    assert.strictEqual(market.republishDecision({
      hasLocalFile: true,
      remoteOffers: [{ purchasePriceSats: 10 }],
      policy: { republishWithMarkup: false }
    }).reason, 'disabled');
    assert.strictEqual(market.republishDecision({
      hasLocalFile: true,
      remoteOffers: [],
      policy: { republishWithMarkup: true, markupBps: 1000 }
    }).reason, 'no-remote-offers');
    assert.strictEqual(market.republishDecision({
      hasLocalFile: true,
      remoteOffers: [{ purchasePriceSats: -1, local: false }],
      policy: { republishWithMarkup: true, markupBps: 1000 }
    }).reason, 'no-cost');
  });

  it('omits costBasisSats and remote blobs from public catalog rows', function () {
    const local = market.omitPrivateMarketFields({
      id: 'aa',
      purchasePriceSats: 110,
      costBasisSats: 100,
      local: true,
      contentBase64: 'AAAA'
    });
    assert.strictEqual(local.purchasePriceSats, 110);
    assert.strictEqual(local.costBasisSats, undefined);
    assert.strictEqual(local.contentBase64, 'AAAA');

    const remote = market.omitPrivateMarketFields({
      id: 'bb',
      purchasePriceSats: 10,
      costBasisSats: 1,
      local: false,
      contentBase64: 'BBBB',
      ciphertext: 'cccc',
      content: 'plain'
    });
    assert.strictEqual(remote.costBasisSats, undefined);
    assert.strictEqual(remote.contentBase64, undefined);
    assert.strictEqual(remote.ciphertext, undefined);
    assert.strictEqual(remote.content, undefined);
    assert.strictEqual(market.omitPrivateMarketFields(null), null);
  });

  it('does not persist inbound blobs or cost basis on inventory snapshots', function () {
    const map = {};
    const fileId = '22'.repeat(32);
    const saved = market.replacePeerOffers(map, { peerPubkey: '02' + 'ee'.repeat(32) }, [{
      id: fileId,
      name: 'ops.txt',
      purchasePriceSats: 25,
      contentBase64: Buffer.from('secret').toString('base64'),
      costBasisSats: 1,
      published: true
    }]);
    assert.strictEqual(saved.length, 1);
    assert.strictEqual(saved[0].purchasePriceSats, 25);
    assert.strictEqual(saved[0].contentBase64, undefined);
    assert.strictEqual(saved[0].costBasisSats, undefined);
    assert.strictEqual(saved[0].local, false);
  });

  it('keeps the local list price when a cheaper remote offer exists', function () {
    const fileId = '33'.repeat(32);
    const map = {};
    market.replacePeerOffers(map, { peerPubkey: '02' + '11'.repeat(32), peerAlias: 'Ops' }, [{
      id: fileId,
      purchasePriceSats: 10,
      published: true
    }]);
    const merged = market.mergeCatalog([{
      id: fileId,
      name: 'held.txt',
      purchasePriceSats: 110,
      costBasisSats: 100,
      published: true
    }], market.listOffers(map));
    assert.strictEqual(merged[0].purchasePriceSats, 110);
    assert.strictEqual(merged[0].bestPeerPriceSats, 10);
    assert.strictEqual(merged[0].costBasisSats, undefined);
    assert.strictEqual(merged[0].source, 'local');
  });

  it('cheapestRemotePriceSats ignores this node and invalid prices', function () {
    assert.strictEqual(market.cheapestRemotePriceSats([
      { purchasePriceSats: 5, local: true },
      { purchasePriceSats: 40, local: false },
      { purchasePriceSats: 12, local: false }
    ]), 12);
    assert.ok(!Number.isFinite(market.cheapestRemotePriceSats([{ local: true, purchasePriceSats: 1 }])));
  });

  it('reads top-level documentMarket settings and invalid env ints fall back', function () {
    const top = market.normalizeMarketPolicy({
      documentMarket: { accumulatePeerInventories: true, markupBps: 500 }
    }, {});
    assert.strictEqual(top.accumulatePeerInventories, true);
    assert.strictEqual(top.markupBps, 500);

    const republishEnv = market.normalizeMarketPolicy({}, {
      FABRIC_DOCUMENT_MARKET_REPUBLISH: 'true'
    });
    assert.strictEqual(republishEnv.republishWithMarkup, true);
    assert.strictEqual(republishEnv.accumulatePeerInventories, true);

    const bad = market.normalizeMarketPolicy({}, {
      FABRIC_DOCUMENT_MARKET_MARKUP_BPS: 'nope',
      FABRIC_DOCUMENT_MARKET_MARKUP_SATS: '-3'
    });
    assert.strictEqual(bad.markupBps, 1000);
    assert.strictEqual(bad.markupSats, 0);
    assert.strictEqual(market.envFlag('X', true, { X: '' }), true);
    assert.strictEqual(market.envFlag('X', false, { X: 'false' }), false);
  });

  it('keys peers by address, fills aliases, and skips nameless inventory items', function () {
    assert.strictEqual(market.peerKey({ peerAddress: '10.8.8.8:7777' }), '10.8.8.8:7777');
    assert.strictEqual(market.peerKey({}), 'unknown');
    assert.strictEqual(market.normalizeInventoryItem({ name: 'no-id' }), null);
    assert.strictEqual(market.localOffer(null), null);

    const map = {};
    const fileId = '55'.repeat(32);
    const pk = '02' + '66'.repeat(32);
    market.replacePeerOffers(map, { peerPubkey: pk }, [{
      id: fileId,
      name: 'ops.txt',
      purchasePriceSats: 30,
      published: 'yes'
    }]);
    const offers = market.offersForDocument(map, fileId, {
      localDoc: { id: fileId, purchasePriceSats: 110, published: true },
      self: { peerAlias: 'this node' },
      aliases: { [pk]: 'Ops' }
    });
    assert.ok(offers.some((o) => o.peerAlias === 'Ops' && o.purchasePriceSats === 30));
    assert.ok(offers.some((o) => o.local === true && o.purchasePriceSats === 110));
    assert.strictEqual(market.peerLabel({ local: true }), 'this node');
    assert.strictEqual(market.peerLabel({ peerAddress: '10.0.0.1:9' }), '10.0.0.1:9');
  });

  it('keeps the editable-document contract and revision of an offer', function () {
    const fileId = '77'.repeat(32);
    const contractId = 'AB'.repeat(32);
    const row = market.normalizeInventoryItem({ id: fileId, name: 'v2.txt', contractId, revision: 2 }, { peerPubkey: '02' + '88'.repeat(32) });
    assert.strictEqual(row.contractId, contractId.toLowerCase());
    assert.strictEqual(row.revision, 2);
    const loose = market.normalizeInventoryItem({ id: fileId, contractId: 'not-hex', revision: 2 });
    assert.ok(!('contractId' in loose));
    assert.ok(!('revision' in loose));
    const noRevision = market.normalizeInventoryItem({ id: fileId, contractId, revision: -1 });
    assert.strictEqual(noRevision.contractId, contractId.toLowerCase());
    assert.ok(!('revision' in noRevision));
    const catalog = market.mergeCatalog([], [row]);
    assert.strictEqual(catalog[0].contractId, contractId.toLowerCase());
    assert.strictEqual(catalog[0].revision, 2);
  });

  it('carries a document exchange listing and drops a retired HTLC quote', function () {
    const fileId = 'cd'.repeat(32);
    const row = market.normalizeInventoryItem({
      id: fileId,
      name: 'priced.txt',
      purchasePriceSats: 2500,
      published: true,
      sealed: true,
      exchange: 1,
      blobTotal: 3,
      rateSats: 834,
      htlc: { settlementId: 'ab'.repeat(16), preimageHex: 'ff'.repeat(32) }
    }, { peerPubkey: '02' + 'bb'.repeat(32) });
    assert.ok(row);
    assert.strictEqual(row.sealed, true);
    assert.strictEqual(row.exchange, 1);
    assert.strictEqual(row.blobTotal, 3);
    assert.strictEqual(row.rateSats, 834);
    assert.ok(!Object.prototype.hasOwnProperty.call(row, 'htlc'));
    assert.strictEqual(market.compactInventoryHtlc, undefined);

    const plain = market.normalizeInventoryItem({ id: fileId, name: 'x', purchasePriceSats: 2500, published: true, blobTotal: 3 });
    assert.ok(!('exchange' in plain) && !('sealed' in plain), 'only a sealed exchange listing is one');
  });

  it('requestConnectedInventories skips throws and missing writers', function () {
    assert.deepStrictEqual(market.requestConnectedInventories(null), { requested: 0, peers: [] });
    const asked = [];
    const peer = {
      connections: {
        '127.0.0.1:9': { _writeFabric: () => {} },
        '127.0.0.1:10': { _writeFabric: () => {} }
      },
      requestPeerInventory (addr) {
        asked.push(addr);
        if (addr.endsWith(':10')) throw new Error('socket dead');
        return true;
      }
    };
    const out = market.requestConnectedInventories(peer);
    assert.strictEqual(out.requested, 1);
    assert.deepStrictEqual(out.peers, ['127.0.0.1:9']);
    assert.strictEqual(asked.length, 2);
  });

  describe('shared offers State', function () {
    const peer = { peerPubkey: '02' + 'aa'.repeat(32), peerAddress: '10.0.0.9:7777' };
    const docId = 'ab'.repeat(32);

    it('names each offer by its Fabric State path', function () {
      assert.strictEqual(market.STATE_PATH, '/collections/documentoffers');
      assert.strictEqual(market.offerStatePath('a/b~c'), '/collections/documentoffers/a~1b~0c');
    });

    it('collects RFC 6902 ops that reproduce the map change', function () {
      const map = {};
      market.replacePeerOffers(map, peer, [{ id: docId, name: 'x', purchasePriceSats: 5 }]);
      const before = JSON.parse(JSON.stringify(map));
      const patch = [];
      market.replacePeerOffers(map, peer, [{ id: 'cd'.repeat(32), name: 'y' }], { patch });
      const replay = JSON.parse(JSON.stringify(before));
      for (const op of patch) {
        const key = op.path.slice(market.STATE_PATH.length + 1).replace(/~1/g, '/').replace(/~0/g, '~');
        if (op.op === 'remove') delete replay[key];
        else replay[key] = op.value;
      }
      assert.deepStrictEqual(Object.keys(replay).sort(), Object.keys(map).sort());
      assert.deepStrictEqual(patch.map((o) => o.op), ['remove', 'add']);
    });

    it('offersForDocument takes positional or object arguments', function () {
      const map = {};
      market.replacePeerOffers(map, peer, [{ id: docId, name: 'x', purchasePriceSats: 5 }]);
      const a = market.offersForDocument(map, docId);
      const b = market.offersForDocument({ map, documentId: docId });
      assert.strictEqual(a.length, 1);
      assert.deepStrictEqual(a, b);
    });

    it('remoteDocument picks the cheapest peer offer', function () {
      const map = {};
      market.replacePeerOffers(map, peer, [{ id: docId, name: 'x', purchasePriceSats: 50 }]);
      market.replacePeerOffers(map, { peerPubkey: '03' + 'bb'.repeat(32) }, [{ id: docId, name: 'x', purchasePriceSats: 9 }]);
      const out = market.remoteDocument(map, docId);
      assert.strictEqual(out.document.purchasePriceSats, 9);
      assert.strictEqual(out.document.local, false);
      assert.strictEqual(market.remoteDocument(map, 'ef'.repeat(32)), null);
    });

    it('inventoryItemsFromLocal lists published local documents with blob and contract fields', function () {
      const items = market.inventoryItemsFromLocal([
        { id: docId, name: 'p', published: true, purchasePriceSats: 800, sealed: true, blobTotal: 2, merkleRootHex: 'ff', contractId: 'c1'.padEnd(64, '0'), revision: 2 },
        { id: 'cd'.repeat(32), published: false },
        { id: 'ef'.repeat(32), published: true, local: false }
      ]);
      assert.strictEqual(items.length, 1);
      assert.strictEqual(items[0].rateSats, 800);
      assert.strictEqual(items[0].blobTotal, 2);
      assert.strictEqual(items[0].merkleRootHex, 'ff');
      assert.strictEqual(items[0].contractId, 'c1'.padEnd(64, '0'));
    });

    it('replyInventory needs a Peer that can answer', function () {
      assert.strictEqual(market.replyInventory(null, 'x', []), false);
      let seen = null;
      const peerObj = { _sendLocalInventoryDocumentsWireResponse: (o, rows, opts) => { seen = { o, rows, opts }; return true; } };
      assert.strictEqual(market.replyInventory(peerObj, 'origin', [{ id: 1 }]), true);
      assert.deepStrictEqual(seen, { o: 'origin', rows: [{ id: 1 }], opts: { allowEmpty: true } });
    });
  });
});

describe('documentInventoryMarket mergeCatalog options', function () {
  it('adds bestPriceSats and sorts newest first with sortBy created', function () {
    const docId = 'ab'.repeat(32);
    const map = {};
    market.replacePeerOffers(map, { peerPubkey: '02' + 'aa'.repeat(32) }, [{ id: docId, name: 'x', purchasePriceSats: 9 }]);
    const rows = market.mergeCatalog([
      { id: docId, name: 'x', purchasePriceSats: 50, created: '2026-01-01' },
      { id: 'cd'.repeat(32), name: 'y', created: '2026-06-01' }
    ], market.listOffers(map), { sortBy: 'created' });
    assert.strictEqual(rows[0].id, 'cd'.repeat(32));
    const held = rows.find((r) => r.id === docId);
    assert.strictEqual(held.bestPeerPriceSats, 9);
    assert.strictEqual(held.bestPriceSats, 9);
  });
});
