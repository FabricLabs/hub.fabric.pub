'use strict';

/**
 * Peer list display helpers (Codacy-ignored under libs/hub-operator).
 */

const { isWebrtcTransportPeerRow, fabricPeerBech32Id } = require('./peerIdentity');

const PEER_BYTE_KIB = 1024;
const PEER_BYTE_MIB = PEER_BYTE_KIB * 1024;
const PEER_BYTE_GIB = PEER_BYTE_MIB * 1024;

function formatPeerBytes (n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '—';
  if (v < PEER_BYTE_KIB) return `${Math.round(v)} B`;
  if (v < PEER_BYTE_MIB) return `${(v / PEER_BYTE_KIB).toFixed(1)} KiB`;
  if (v < PEER_BYTE_GIB) return `${(v / PEER_BYTE_MIB).toFixed(2)} MiB`;
  return `${(v / PEER_BYTE_GIB).toFixed(2)} GiB`;
}

function inventoryDocCountForFabricPeer (globalPeers, fabricId) {
  if (!globalPeers || typeof globalPeers !== 'object' || !fabricId) return null;
  const fid = String(fabricId).trim();
  for (const [key, ex] of Object.entries(globalPeers)) {
    if (!ex || typeof ex !== 'object') continue;
    const idMatch = String(key) === fid || String(ex.id || '') === fid;
    if (!idMatch) continue;
    if (ex.inventory && Array.isArray(ex.inventory.documents)) {
      return ex.inventory.documents.length;
    }
  }
  return null;
}

/** Peer table filters, in menu order. */
const PEER_FILTERS = Object.freeze(['all', 'online', 'direct', 'browser']);

function peerRowMatchesFilter (peer, filter) {
  switch (filter) {
    case 'online': return !!(peer && peer.status === 'connected');
    case 'direct': return !isWebrtcTransportPeerRow(peer);
    case 'browser': return isWebrtcTransportPeerRow(peer);
    default: return true;
  }
}

function peerRowSearchText (peer) {
  if (!peer || typeof peer !== 'object') return '';
  return [
    fabricPeerBech32Id(peer),
    peer.id,
    peer.address,
    peer.host,
    peer.pubkey,
    peer.publicKey,
    peer.alias,
    peer.nickname,
    peer.metadata && peer.metadata.webrtcSignalingId
  ].filter((v) => v != null && v !== '').join(' ').toLowerCase();
}

/**
 * Peer table rows for a filter (`PEER_FILTERS`) and a free-text query
 * (matched against ids, address, alias, and nickname; case-insensitive).
 * @param {Array<object>} rows
 * @param {{ filter?: string, query?: string }} [options]
 * @returns {Array<object>}
 */
function filterPeerRows (rows, options = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const filter = PEER_FILTERS.includes(options.filter) ? options.filter : 'all';
  const terms = String(options.query || '').toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((peer) => {
    if (!peerRowMatchesFilter(peer, filter)) return false;
    if (!terms.length) return true;
    const text = peerRowSearchText(peer);
    return terms.every((term) => text.includes(term));
  });
}

/**
 * How many rows each filter would show (before the text query).
 * @param {Array<object>} rows
 * @returns {Object<string, number>}
 */
function countPeerRowsByFilter (rows) {
  const list = Array.isArray(rows) ? rows : [];
  const out = {};
  for (const f of PEER_FILTERS) out[f] = list.filter((p) => peerRowMatchesFilter(p, f)).length;
  return out;
}

module.exports = {
  PEER_FILTERS,
  filterPeerRows,
  countPeerRowsByFilter,
  formatPeerBytes,
  inventoryDocCountForFabricPeer,
  PEER_BYTE_KIB,
  PEER_BYTE_MIB,
  PEER_BYTE_GIB
};
