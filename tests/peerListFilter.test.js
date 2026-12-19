'use strict';

const assert = require('assert');
const { filterPeerRows, countPeerRowsByFilter, PEER_FILTERS } = require('../functions/peerListFormat');

const rows = [
  { id: 'tcp-on', address: 'hub.fabric.pub:7777', status: 'connected', alias: 'Alice' },
  { id: 'tcp-off', address: '192.0.2.9:7777', status: 'disconnected', nickname: 'lab box' },
  { id: 'web-on', status: 'connected', metadata: { transport: 'webrtc', webrtcSignalingId: 'fabric-bridge-123' } }
];

describe('peer list filter', function () {
  it('filters by status and transport', function () {
    assert.deepStrictEqual(PEER_FILTERS, ['all', 'online', 'direct', 'browser']);
    const ids = (f) => filterPeerRows(rows, { filter: f }).map((r) => r.id);
    assert.deepStrictEqual(ids('all'), ['tcp-on', 'tcp-off', 'web-on']);
    assert.deepStrictEqual(ids('online'), ['tcp-on', 'web-on']);
    assert.deepStrictEqual(ids('direct'), ['tcp-on', 'tcp-off']);
    assert.deepStrictEqual(ids('browser'), ['web-on']);
    assert.deepStrictEqual(ids('bogus'), ['tcp-on', 'tcp-off', 'web-on']);
  });

  it('matches every search term against ids, address, and names', function () {
    const ids = (q, f) => filterPeerRows(rows, { query: q, filter: f }).map((r) => r.id);
    assert.deepStrictEqual(ids('ALICE'), ['tcp-on']);
    assert.deepStrictEqual(ids('lab 192.0.2'), ['tcp-off']);
    assert.deepStrictEqual(ids('bridge-123'), ['web-on']);
    assert.deepStrictEqual(ids('alice', 'browser'), []);
  });

  it('counts rows per filter', function () {
    assert.deepStrictEqual(countPeerRowsByFilter(rows), { all: 3, online: 2, direct: 2, browser: 1 });
    assert.deepStrictEqual(countPeerRowsByFilter(null), { all: 0, online: 0, direct: 0, browser: 0 });
  });
});
