'use strict';

/**
 * Gate for browser WebRTC data channels: nothing on a channel counts until
 * both ends ran the core channel-bound session handshake
 * (`@fabric/core/functions/channelSession`: signed `P2P_SESSION_OFFER` /
 * `P2P_SESSION_OPEN`, bound to the connection's DTLS fingerprints). The peer is
 * then known by the public key that signed it, never by the id the signaling
 * server gave the channel.
 *
 * Framework-free; Bridge feeds it the channel's bytes and SDP.
 */

const Key = require('@fabric/core/types/key');
const {
  ChannelSession,
  isSessionFrame,
  sdpFingerprint
} = require('@fabric/core/functions/channelSession');

/** Storage key of the WebRTC session key (private hex). */
const WEBRTC_SESSION_KEY_STORAGE = 'fabric:webrtc:sessionKey';

function randomPrivateHex () {
  const bytes = new Uint8Array(32);
  const c = (typeof globalThis !== 'undefined' && globalThis.crypto) || require('crypto').webcrypto;
  c.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The WebRTC session key: one random key, kept in `storage` (Bridge passes
 * `sessionStorage`, so each tab has its own and keeps it across reloads). It
 * is not the user's identity.
 * @param {{ getItem: Function, setItem: Function }|null} storage
 * @returns {Key}
 */
function loadWebRTCSessionKey (storage) {
  let hex = null;
  try {
    const saved = storage ? storage.getItem(WEBRTC_SESSION_KEY_STORAGE) : null;
    if (typeof saved === 'string' && /^[0-9a-f]{64}$/.test(saved)) hex = saved;
  } catch (_) {}
  if (hex) {
    try { return new Key({ private: hex }); } catch (_) {}
  }
  for (let i = 0; i < 4; i++) {
    const fresh = randomPrivateHex();
    try {
      const key = new Key({ private: fresh });
      try { if (storage) storage.setItem(WEBRTC_SESSION_KEY_STORAGE, fresh); } catch (_) {}
      return key;
    } catch (_) {}
  }
  throw new Error('could not make a WebRTC session key');
}

/** DTLS fingerprints of a connection's local and remote SDP, or null. */
function connectionBinding (pc) {
  if (!pc) return null;
  const local = pc.localDescription ? sdpFingerprint(pc.localDescription.sdp) : null;
  const remote = pc.remoteDescription ? sdpFingerprint(pc.remoteDescription.sdp) : null;
  return local && remote ? { localFingerprint: local, remoteFingerprint: remote } : null;
}

function toBuffer (data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

class WebRTCSessionGate {
  /**
   * @param {Object} settings
   * @param {Key} settings.key Session signing key.
   * @param {Function} [settings.now]
   */
  constructor (settings = {}) {
    if (!settings.key) throw new TypeError('WebRTCSessionGate: key required');
    this.key = settings.key;
    this.now = settings.now;
    this.channels = new Map();
  }

  /** x-only pubkey of this side. */
  get id () {
    return String(this.key.pubkey).toLowerCase().slice(2);
  }

  /**
   * A channel opened: returns the signed offer to send, or null when the
   * connection has no DTLS fingerprints (the channel must be closed).
   */
  open (channel, pc) {
    const binding = connectionBinding(pc);
    if (!binding) return null;
    const session = new ChannelSession(Object.assign({ key: this.key }, binding, this.now ? { now: this.now } : {}));
    this.channels.set(channel, { session, pubkey: null });
    return session.start();
  }

  close (channel) {
    this.channels.delete(channel);
  }

  /** Verified x-only pubkey of the peer on `channel`, or null. */
  peerOn (channel) {
    const state = this.channels.get(channel);
    return state && state.pubkey ? state.pubkey : null;
  }

  /**
   * Take inbound data.
   * @returns {{ pass: boolean, send: Buffer[], established: string|null, error: string|null }}
   *   `pass`: hand the data to the app (only for an established peer and non-handshake data).
   */
  receive (channel, data) {
    const state = this.channels.get(channel);
    const none = { pass: false, send: [], established: null, error: null };
    if (!state) return Object.assign(none, { error: 'no session on this channel' });
    const bytes = toBuffer(data);
    const handshake = bytes && isSessionFrame(bytes);
    if (!handshake) {
      return state.pubkey ? Object.assign(none, { pass: true }) : none;
    }
    const step = state.session.receive(bytes);
    if (step.error) {
      this.channels.delete(channel);
      return Object.assign(none, { error: step.error });
    }
    let established = null;
    if (step.established && !state.pubkey) {
      state.pubkey = state.session.remoteId;
      established = state.pubkey;
    }
    return Object.assign(none, { send: step.send, established });
  }
}

module.exports = {
  WEBRTC_SESSION_KEY_STORAGE,
  WebRTCSessionGate,
  connectionBinding,
  loadWebRTCSessionKey
};
