'use strict';

/**
 * Payment channels view model: Lightning (Core Lightning `listfunds`
 * channels, via `GET /services/lightning/channels`) and Fabric (core
 * `ChannelBook#list()`, via `GET /services/market/channels`) as one row shape,
 * with liquidity totals for the Contracts → Payments view.
 *
 * Pure and framework-free.
 *
 * Row: `{ kind, id, peer, status, rawState, capacitySats, localSats,
 * remoteSats, localShare, liquidity, connected, shortChannelId,
 * pendingHtlcs, busy, href }`.
 * - `status`: `active` | `offline` | `pending` | `closing` | `closed`.
 * - `localSats` is what this Hub can send; `remoteSats` what it can receive.
 * - `liquidity`: `balanced` | `outbound` (mostly ours, little room to receive)
 *   | `inbound` (mostly the peer's, little room to send) | `empty`.
 *
 * @module functions/paymentChannelsView
 */

const KINDS = Object.freeze(['lightning', 'fabric']);
const STATUSES = Object.freeze(['active', 'offline', 'pending', 'closing', 'closed']);

/** Below this share on one side, a channel counts as lopsided. */
const LOPSIDED_SHARE = 0.2;

function sats (value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** CLN amounts are msat numbers or strings like `"1000msat"`. */
function msatToSats (value) {
  if (value == null) return null;
  const n = typeof value === 'string' ? Number(value.replace(/msat$/, '')) : Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n / 1000) : null;
}

/**
 * Liquidity class for a local share (0..1) of a channel's capacity.
 * @param {number|null} localShare
 * @returns {string}
 */
function liquidityClass (localShare) {
  if (localShare == null || !Number.isFinite(localShare)) return 'empty';
  if (localShare > 1 - LOPSIDED_SHARE) return 'outbound';
  if (localShare < LOPSIDED_SHARE) return 'inbound';
  return 'balanced';
}

/**
 * Core Lightning channel state → row status.
 * @param {string} state e.g. `CHANNELD_NORMAL`
 * @param {boolean|undefined} connected
 * @returns {string}
 */
function lightningStatus (state, connected) {
  const s = String(state || '').toUpperCase();
  if (s === 'CHANNELD_NORMAL') return connected === false ? 'offline' : 'active';
  if (s === 'ONCHAIN' || s === 'CLOSED') return 'closed';
  if (/AWAITING_LOCKIN|DUALOPEND|OPENINGD|AWAITING_SPLICE/.test(s)) return 'pending';
  if (/SHUTTING_DOWN|CLOSINGD|FUNDING_SPEND_SEEN|AWAITING_UNILATERAL/.test(s)) return 'closing';
  return s ? 'pending' : 'offline';
}

/**
 * Fabric `ChannelBook` session status → row status.
 * @param {string} status `opening` | `open` | `closing` | `closed`
 * @returns {string}
 */
function fabricStatus (status) {
  switch (String(status || '').toLowerCase()) {
    case 'open':
    case 'opened': return 'active';
    case 'closing': return 'closing';
    case 'closed': return 'closed';
    default: return 'pending';
  }
}

function withShares (row) {
  const capacity = row.capacitySats || (row.localSats + row.remoteSats);
  const localShare = capacity > 0 ? Math.min(1, row.localSats / capacity) : null;
  return Object.assign(row, {
    capacitySats: capacity,
    localShare,
    liquidity: liquidityClass(localShare)
  });
}

/**
 * @param {object} channel one CLN `listfunds` channel
 * @param {number} [index]
 * @returns {object} row
 */
function lightningChannelRow (channel, index = 0) {
  const c = channel && typeof channel === 'object' ? channel : {};
  const capacity = msatToSats(c.amount_msat) != null
    ? msatToSats(c.amount_msat)
    : sats(c.channel_sat != null ? c.channel_sat : c.channel_total_sat);
  const local = msatToSats(c.our_amount_msat) != null ? msatToSats(c.our_amount_msat) : sats(c.our_amount_sat);
  const localSats = Math.min(local, capacity || local);
  const id = String(c.channel_id || c.short_channel_id || c.funding_txid || `ln-${index}`);
  return withShares({
    kind: 'lightning',
    id,
    peer: c.peer_id ? String(c.peer_id) : '',
    status: lightningStatus(c.state, c.connected),
    rawState: c.state ? String(c.state) : '',
    capacitySats: capacity,
    localSats,
    remoteSats: Math.max(0, capacity - localSats),
    connected: c.connected !== false,
    shortChannelId: c.short_channel_id ? String(c.short_channel_id) : '',
    pendingHtlcs: 0,
    busy: false,
    href: `/services/bitcoin/channels/${encodeURIComponent(id)}`
  });
}

/**
 * @param {object} channel one `ChannelBook#list()` summary
 * @param {number} [index]
 * @returns {object} row
 */
function fabricChannelRow (channel, index = 0) {
  const c = channel && typeof channel === 'object' ? channel : {};
  const b = c.balances && typeof c.balances === 'object' ? c.balances : {};
  const localSats = sats(b.localSats);
  const remoteSats = sats(b.remoteSats);
  return withShares({
    kind: 'fabric',
    id: String(c.channelId || `fabric-${index}`),
    peer: c.remotePubkey ? String(c.remotePubkey) : '',
    status: fabricStatus(c.status),
    rawState: c.status ? String(c.status) : '',
    capacitySats: localSats + remoteSats,
    localSats,
    remoteSats,
    connected: true,
    shortChannelId: '',
    pendingHtlcs: Math.max(0, Math.floor(Number(c.pendingHtlcs) || 0)),
    busy: !!c.busy,
    href: null
  });
}

const STATUS_ORDER = { active: 0, offline: 1, pending: 2, closing: 3, closed: 4 };

/**
 * Both kinds as rows, live channels first, then largest capacity.
 * @param {{ lightning?: object[], fabric?: object[] }} sources
 * @returns {object[]}
 */
function paymentChannelRows (sources = {}) {
  const ln = Array.isArray(sources.lightning) ? sources.lightning.map(lightningChannelRow) : [];
  const fab = Array.isArray(sources.fabric) ? sources.fabric.map(fabricChannelRow) : [];
  return ln.concat(fab).sort((a, b) => (
    (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) || (b.capacitySats - a.capacitySats)
  ));
}

/**
 * Liquidity totals over channels that can move money now (`active`), plus
 * counts by status and kind over every row.
 * @param {object[]} rows from {@link paymentChannelRows}
 * @returns {{ capacitySats: number, localSats: number, remoteSats: number, localShare: (number|null), liquidity: string, usable: number, total: number, byStatus: Object<string, number>, byKind: Object<string, number>, lopsided: number }}
 */
function summarizePaymentChannels (rows) {
  const list = Array.isArray(rows) ? rows : [];
  const byStatus = {};
  for (const s of STATUSES) byStatus[s] = 0;
  const byKind = {};
  for (const k of KINDS) byKind[k] = 0;
  let localSats = 0;
  let remoteSats = 0;
  let lopsided = 0;
  for (const r of list) {
    byStatus[r.status] = (byStatus[r.status] || 0) + 1;
    byKind[r.kind] = (byKind[r.kind] || 0) + 1;
    if (r.status !== 'active') continue;
    localSats += r.localSats;
    remoteSats += r.remoteSats;
    if (r.liquidity === 'outbound' || r.liquidity === 'inbound') lopsided += 1;
  }
  const capacitySats = localSats + remoteSats;
  const localShare = capacitySats > 0 ? localSats / capacitySats : null;
  return {
    capacitySats,
    localSats,
    remoteSats,
    localShare,
    liquidity: liquidityClass(localShare),
    usable: byStatus.active,
    total: list.length,
    byStatus,
    byKind,
    lopsided
  };
}

/**
 * Rows for one kind (`all` keeps every row).
 * @param {object[]} rows
 * @param {string} kind
 * @returns {object[]}
 */
function filterPaymentChannels (rows, kind) {
  const list = Array.isArray(rows) ? rows : [];
  return KINDS.includes(kind) ? list.filter((r) => r.kind === kind) : list;
}

/**
 * Widths (percent, summing to 100) for a two-part liquidity bar; a zero side
 * draws nothing.
 * @param {number} localSats
 * @param {number} remoteSats
 * @returns {{ local: number, remote: number }}
 */
function liquiditySplit (localSats, remoteSats) {
  const l = sats(localSats);
  const r = sats(remoteSats);
  const total = l + r;
  if (!total) return { local: 0, remote: 0 };
  const local = Math.round((l / total) * 1000) / 10;
  return { local, remote: Math.round((100 - local) * 10) / 10 };
}

module.exports = {
  KINDS,
  STATUSES,
  LOPSIDED_SHARE,
  msatToSats,
  liquidityClass,
  lightningStatus,
  fabricStatus,
  lightningChannelRow,
  fabricChannelRow,
  paymentChannelRows,
  summarizePaymentChannels,
  filterPaymentChannels,
  liquiditySplit
};
