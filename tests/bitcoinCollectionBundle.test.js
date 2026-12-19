'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const Message = require('@fabric/core/types/message');
const Peer = require('@fabric/core/types/peer');
const { HTLC_MINIMUM_SATS } = require('@fabric/core/constants');
const bundles = require('../scripts/lib/bitcoinCollectionBundle');
const { parseArgv } = require('../scripts/fetch-magnet');

function tempDir () {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hub-bundle-'));
}

function entryFor (id, extra = {}) {
  return Object.assign({
    id,
    network: 'mainnet',
    height: 935000,
    kind: 'assumeutxo',
    filename: `${id}.dat`,
    infoHash: 'ab'.repeat(20),
    coreAssumeUtxo: true
  }, extra);
}

function offlinePeer (extra = {}) {
  return new Peer(Object.assign({
    listen: false,
    networking: false,
    peersDb: null,
    upnp: false,
    peers: [],
    debug: false,
    reconnectToKnownPeers: false,
    autoFulfillDocumentRequests: true,
    serveLocalDocumentInventory: true
  }, extra));
}

describe('Bitcoin collection bundles', function () {
  it('parses bundle and serve as collection commands', function () {
    const bundle = parseArgv(['bundle', 'utxo-935000', '--serve', '--rate', '0', '--force']);
    assert.strictEqual(bundle.command, 'bundle');
    assert.deepStrictEqual(bundle.positionals, ['utxo-935000']);
    assert.strictEqual(bundle.serve, true);
    assert.strictEqual(bundle.rate, '0');
    assert.strictEqual(bundle.force, true);
    const serve = parseArgv(['serve', 'utxo-935000', '--port', '7778']);
    assert.strictEqual(serve.command, 'serve');
    assert.strictEqual(serve.positionals[0], 'utxo-935000');
    assert.strictEqual(serve.port, 7778);
  });

  it('indexes a named collection in place and reuses the saved bundle', async function () {
    const home = tempDir();
    const file = path.join(tempDir(), 'utxo-935000.dat');
    const bytes = crypto.randomBytes(40);
    fs.writeFileSync(file, bytes);
    const entry = entryFor('utxo-935000', {
      sha256: crypto.createHash('sha256').update(bytes).digest('hex')
    });
    const first = await bundles.ensureBundle(entry, file, { root: home, rateSats: 0 });
    assert.strictEqual(first.reused, false);
    assert.strictEqual(first.library.directory.name, 'utxo-935000');
    assert.strictEqual(first.library.directory.children.length, 1);
    assert.ok(!JSON.stringify(first.library.directory).includes(entry.infoHash));
    assert.strictEqual(first.library.documents[first.library.directory.children[0].documentId].path, path.resolve(file));
    const again = await bundles.ensureBundle(entry, file, { root: home, rateSats: String(HTLC_MINIMUM_SATS) });
    assert.strictEqual(again.reused, true);
    assert.strictEqual(again.library.directory.merkleRootHex, first.library.directory.merkleRootHex);
    assert.strictEqual(again.library.rateSats, HTLC_MINIMUM_SATS);
    const loaded = bundles.loadLibrary('utxo-935000', { root: home });
    assert.strictEqual(loaded.directory.merkleRootHex, first.library.directory.merkleRootHex);
    const doc = bundles.bundleDocument(entry, loaded);
    assert.strictEqual(doc['@type'], 'BitcoinChainBundle');
    assert.strictEqual(doc.directory, loaded.directory.merkleRootHex);
    assert.strictEqual(doc.fileSha256, entry.sha256);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(doc, 'path'), false);
    fs.writeFileSync(file, crypto.randomBytes(40));
    await assert.rejects(
      () => bundles.ensureBundle(entry, file, { root: home, force: true }),
      /sha256 mismatch/
    );
    assert.throws(() => bundles.libraryFile('../utxo', { root: home }), /path segment/);
  });

  it('publishes the collection name and serves a free chunk from disk', function () {
    const dir = tempDir();
    const file = path.join(dir, 'utxo-935000.dat');
    fs.writeFileSync(file, Buffer.from('hello fabric market'));
    const entry = entryFor('utxo-935000');
    const library = require('@fabric/core/types/directory').indexPath(file, {
      directoryName: entry.id,
      chunkBytes: 8,
      rateSats: 0,
      ingress: { infoHash: entry.infoHash }
    });
    const peer = offlinePeer();
    const published = bundles.publishOnto(peer, entry, library);
    assert.strictEqual(published.id, 'utxo-935000');
    assert.strictEqual(published.directory, library.directory.merkleRootHex);
    const items = peer._collectDocumentCatalogInventoryItems();
    const named = items.find((item) => item.id === 'utxo-935000');
    const directory = items.find((item) => item.directory === true);
    const chunk = items.find((item) => item.id === library.directory.children[0].documentId);
    assert.ok(named);
    assert.strictEqual(named.bitcoinHeight, 935000);
    assert.strictEqual(directory.name, 'utxo-935000');
    assert.ok(chunk);
    assert.strictEqual(chunk.contentBase64, undefined);
    const body = JSON.parse(peer._state.content.documents['utxo-935000']);
    assert.strictEqual(body.directory, library.directory.merkleRootHex);
    assert.strictEqual(body.infoHash, entry.infoHash);
    assert.strictEqual(peer.getDocumentBuffer(chunk.id), null);
    const frames = [];
    peer.connections.buyer = { _writeFabric (buf) { frames.push(buf); return true; } };
    const ask = () => {
      const msg = Message.fromLegacyBody('DocumentRequest', { document: chunk.id, blobIndex: 0 });
      msg.signWithKey(peer.key);
      peer._handleFabricMessage(msg.toBuffer(), { name: 'buyer' }, null);
    };
    ask();
    assert.strictEqual(frames.length, 1);
  });

  it('lists a priced chunk and holds it until settlement', function () {
    const dir = tempDir();
    const file = path.join(dir, 'utxo-935000.dat');
    fs.writeFileSync(file, Buffer.from('priced-chunk-bytes'));
    const entry = entryFor('utxo-935000');
    const library = require('@fabric/core/types/directory').indexPath(file, {
      directoryName: entry.id,
      chunkBytes: 8,
      rateSats: HTLC_MINIMUM_SATS
    });
    const peer = offlinePeer();
    bundles.publishOnto(peer, entry, library);
    const chunk = peer._collectDocumentCatalogInventoryItems()
      .find((item) => item.part === 0 && item.directory !== true);
    assert.strictEqual(chunk.purchasePriceSats, HTLC_MINIMUM_SATS);
    let written = 0;
    peer.connections.buyer = { _writeFabric () { written += 1; return true; } };
    const ask = (routeId) => {
      const msg = Message.fromLegacyBody('DocumentRequest', { document: chunk.id, blobIndex: 0, routeId });
      msg.signWithKey(peer.key);
      peer._handleFabricMessage(msg.toBuffer(), { name: 'buyer' }, null);
    };
    ask('before-settlement');
    assert.strictEqual(written, 0);
    assert.strictEqual(peer.authorizeSpanDelivery({
      documentId: chunk.id,
      blobIndex: 0,
      txid: 'cd'.repeat(32)
    }).ok, true);
    ask('after-settlement');
    assert.strictEqual(written, 1);
  });
});
