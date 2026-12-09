'use strict';

const assert = require('assert');
const Hub = require('../services/hub');

function bareHub (network, settingsNetwork) {
  const hub = Object.create(Hub.prototype);
  hub.bitcoin = network ? { network } : null;
  hub.settings = { bitcoin: settingsNetwork ? { network: settingsNetwork } : {} };
  hub.setup = { verifyAdminToken: (t) => t === 'admin' };
  return hub;
}

describe('Priced document sales on mainnet', function () {
  it('are refused on mainnet and allowed on test networks', function () {
    for (const net of ['mainnet', 'main', 'bitcoin', 'livenet']) {
      assert.match(bareHub(net)._documentSalesRefusal(), /not available on mainnet/);
    }
    assert.match(bareHub(null, 'mainnet')._documentSalesRefusal(), /not available on mainnet/);
    for (const net of ['regtest', 'signet', 'testnet', 'playnet']) {
      assert.strictEqual(bareHub(net)._documentSalesRefusal(), null);
    }
  });

  it('refuses to build an offer escrow on mainnet', function () {
    const escrow = bareHub('regtest')._buildDocumentOfferEscrow({ networkName: 'mainnet' });
    assert.strictEqual(escrow.status, 'error');
    assert.match(escrow.message, /not available on mainnet/);
  });

  it('lists no document exchange on mainnet and withdraws any listing', function () {
    const hub = bareHub('mainnet');
    const withdrawn = [];
    const published = [];
    hub._state = { content: { collections: { documents: { doc1: { published: true, purchasePriceSats: 5000 } } } } };
    hub._readDocumentFile = () => { throw new Error('a mainnet Hub must not read documents to list them'); };
    hub.agent = {
      _state: { content: { documentSealedBlobs: { doc1: { record: { blobTotal: 1 } } }, documentRates: { doc1: 5000 } } },
      publishSealedDocument: (doc, opts) => { published.push(opts.documentId); return { ok: true }; },
      withdrawSealedDocument: (id) => { withdrawn.push(id); return true; }
    };
    const out = hub._syncDocumentExchangeListings();
    assert.deepStrictEqual(published, []);
    assert.deepStrictEqual(withdrawn, ['doc1']);
    assert.deepStrictEqual(out, { listed: [], withdrawn: ['doc1'] });
  });
});
