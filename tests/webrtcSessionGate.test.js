'use strict';

const assert = require('assert');
const crypto = require('crypto');
const Message = require('@fabric/core/types/message');
const Key = require('@fabric/core/types/key');
const {
  WEBRTC_SESSION_KEY_STORAGE,
  WebRTCSessionGate,
  connectionBinding,
  loadWebRTCSessionKey
} = require('../functions/webrtcSessionGate');

function fingerprint () {
  return crypto.randomBytes(32).toString('hex').toUpperCase().match(/../g).join(':');
}

function sdp (fp) {
  return `v=0\r\na=fingerprint:sha-256 ${fp}\r\n`;
}

/** Two RTCPeerConnection-shaped objects that see each other's SDP. */
function connectionPair () {
  const a = fingerprint();
  const b = fingerprint();
  return [
    { localDescription: { sdp: sdp(a) }, remoteDescription: { sdp: sdp(b) } },
    { localDescription: { sdp: sdp(b) }, remoteDescription: { sdp: sdp(a) } }
  ];
}

function storage () {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

describe('WebRTC session gate (functions/webrtcSessionGate)', function () {
  it('keeps one session key per browser', function () {
    const store = storage();
    const first = loadWebRTCSessionKey(store);
    assert.match(store.getItem(WEBRTC_SESSION_KEY_STORAGE), /^[0-9a-f]{64}$/);
    assert.strictEqual(loadWebRTCSessionKey(store).pubkey, first.pubkey);
  });

  it('passes nothing until both ends proved their keys, then names the peer by key', function () {
    const [pcA, pcB] = connectionPair();
    const a = new WebRTCSessionGate({ key: loadWebRTCSessionKey(storage()) });
    const b = new WebRTCSessionGate({ key: loadWebRTCSessionKey(storage()) });
    const aOffer = a.open('fabric-bridge-b', pcA);
    const bOffer = b.open('fabric-bridge-a', pcB);

    const chat = Message.fromVector(['P2P_CHAT_MESSAGE', '{"content":"hi"}']).toBuffer();
    assert.strictEqual(a.receive('fabric-bridge-b', chat).pass, false, 'no app data before the handshake');

    const aStep = a.receive('fabric-bridge-b', bOffer);
    const bStep = b.receive('fabric-bridge-a', aOffer);
    const aDone = a.receive('fabric-bridge-b', bStep.send[0]);
    const bDone = b.receive('fabric-bridge-a', aStep.send[0]);
    assert.strictEqual(aDone.established, b.id);
    assert.strictEqual(bDone.established, a.id);
    assert.strictEqual(a.peerOn('fabric-bridge-b'), b.id);
    assert.strictEqual(a.receive('fabric-bridge-b', chat).pass, true);
  });

  it('refuses a handshake from another connection, and needs SDP fingerprints', function () {
    const [pcA] = connectionPair();
    const [, pcOther] = connectionPair();
    const a = new WebRTCSessionGate({ key: new Key() });
    const c = new WebRTCSessionGate({ key: new Key() });
    a.open('x', pcA);
    const step = a.receive('x', c.open('y', pcOther));
    assert.match(step.error, /channel binding/);
    assert.strictEqual(a.peerOn('x'), null);
    assert.strictEqual(connectionBinding({ localDescription: null, remoteDescription: null }), null);
    assert.strictEqual(a.open('z', { localDescription: { sdp: 'v=0' }, remoteDescription: { sdp: 'v=0' } }), null);
  });
});
