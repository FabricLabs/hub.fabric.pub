'use strict';

const assert = require('assert');
const Hub = require('../services/hub');

function bareHub (opts = {}) {
  const hub = Object.create(Hub.prototype);
  hub.bitcoin = { network: opts.network || 'regtest' };
  hub.settings = { bitcoin: {}, documents: opts.documents || {} };
  return hub;
}

function agentWith (listed = {}, rates = {}) {
  const calls = { published: [], withdrawn: [] };
  const agent = {
    _state: { content: { documentSealedBlobs: listed, documentRates: rates } },
    publishSealedDocument: (doc, o) => {
      calls.published.push({ id: o.documentId, rateSats: o.rateSats, blobTotal: doc.blobTotal });
      listed[o.documentId] = { record: doc.toRecord ? doc.toRecord() : { blobTotal: doc.blobTotal } };
      rates[o.documentId] = o.rateSats;
      return { ok: true };
    },
    withdrawSealedDocument: (id) => { calls.withdrawn.push(id); delete listed[id]; return true; }
  };
  return { agent, calls };
}

describe('Free documents through the document exchange', function () {
  it('lists a published free document at rate 0, on mainnet too', function () {
    for (const network of ['regtest', 'mainnet']) {
      const hub = bareHub({ network });
      const { agent, calls } = agentWith();
      hub.agent = agent;
      hub._state = { content: { collections: { documents: { free1: { published: true } } } } };
      hub._readDocumentFile = () => ({ contentBase64: Buffer.from('hello free world').toString('base64') });
      const out = hub._syncDocumentExchangeListings();
      assert.deepStrictEqual(calls.published.map((c) => [c.id, c.rateSats]), [['free1', 0]], network);
      assert.deepStrictEqual(out.listed, ['free1']);
      assert.deepStrictEqual(calls.withdrawn, []);
      // A second sync keeps the listing without resealing it.
      calls.published.length = 0;
      hub._readDocumentFile = () => { throw new Error('a listed free document is not reread'); };
      assert.deepStrictEqual(hub._syncDocumentExchangeListings(), { listed: [], withdrawn: [] });
    }
  });

  it('withdraws a free listing once the document is unpublished', function () {
    const hub = bareHub();
    const { agent, calls } = agentWith({ free1: { record: { blobTotal: 1 } } }, { free1: 0 });
    hub.agent = agent;
    hub._state = { content: { collections: { documents: { free1: { published: false } } } } };
    hub._readDocumentFile = () => null;
    hub._syncDocumentExchangeListings();
    assert.deepStrictEqual(calls.withdrawn, ['free1']);
  });

  it('respects the size and count bounds, and can be turned off', function () {
    const docs = { a: { published: true }, b: { published: true }, big: { published: true } };
    const bodies = { a: 'aaaa', b: 'bbbb', big: 'x'.repeat(64) };
    const run = (documents) => {
      const hub = bareHub({ documents });
      const { agent, calls } = agentWith();
      hub.agent = agent;
      hub._state = { content: { collections: { documents: docs } } };
      hub._readDocumentFile = (id) => ({ contentBase64: Buffer.from(bodies[id]).toString('base64') });
      hub._syncDocumentExchangeListings();
      return calls.published.map((c) => c.id).sort();
    };
    assert.deepStrictEqual(run({ freeExchange: { maxBytes: 16 } }), ['a', 'b']);
    assert.strictEqual(run({ freeExchange: { maxListings: 1 } }).length, 1);
    assert.deepStrictEqual(run({ freeExchange: { enable: false } }), []);
  });

  it('never lists a sealed file as free', function () {
    const hub = bareHub();
    const { agent, calls } = agentWith();
    hub.agent = agent;
    hub._state = { content: { collections: { documents: { s1: { published: true } } } } };
    hub._readDocumentFile = () => ({ encryption: { perBlob: true, blobTotal: 1 }, sealed: true });
    hub._syncDocumentExchangeListings();
    assert.deepStrictEqual(calls.published, []);
  });
});
