'use strict';

/**
 * @fileoverview Hub side of the V1 L1:L2 swap market (typed bodies from `@fabric/core`,
 * `types/swap/bodies.js`; settlement machine in `types/settlement.js`).
 *
 * - **Opt-in.** Nothing is read from or sent to the mesh until a market is subscribed
 *   (`settings.markets` or {@link SwapService#subscribe}). Gossip relay is a separate Peer
 *   setting (`settings.swap.relay`). Requests, agreements, funding notices and cancels go to one
 *   peer and are never relayed.
 * - **Keys.** The author key and every per-swap escrow key derive from the Hub identity
 *   (`m/86'/coin'/0'/4/0` and `m/86'/coin'/0'/5/i`). Private keys are never stored or sent; a
 *   settlement stores only its derivation index.
 * - **Bytes, not JSON.** State is typed bytes in a sealed store under `swap/`. JSON appears only
 *   in the HTTP views built from `toObject()`.
 * - Regtest, signet and testnet only.
 */

const crypto = require('crypto');
const Service = require('@fabric/core/types/service');

const NETWORKS = Object.freeze(['regtest', 'signet', 'testnet']);
const TERMINAL = Object.freeze(['l1Claimed', 'refunded', 'closed', 'aborted']);
const COIN_TYPE = Object.freeze({ regtest: 1, signet: 1, testnet: 1 });
const AUTHOR_PATH = (net) => `m/86'/${COIN_TYPE[net]}'/0'/4/0`;
const ESCROW_PATH = (net, i) => `m/86'/${COIN_TYPE[net]}'/0'/5/${i}`;

let warnedMissingCore = false;

/** @private */
function loadCore () {
  try {
    return {
      Message: require('@fabric/core/types/message'),
      Settlement: require('@fabric/core/types/settlement'),
      bodies: require('@fabric/core/types/swap/bodies'),
      terms: require('@fabric/core/functions/swapTerms')
    };
  } catch (err) {
    return { error: `@fabric/core has no V1 swap pipeline (${err.message}); run npm run link:fabric` };
  }
}

/** @private */
function hex (b) { return Buffer.from(b).toString('hex'); }

class SwapService extends Service {
  /**
   * @param {Object} [settings]
   * @param {string} [settings.network='regtest']
   * @param {Array<string>} [settings.markets] hex market ids to follow (default none: opt-in)
   * @param {Object} [settings.policy]
   * @param {Object} [settings.ad] `{ entries, ttlMs }` the Hub's own offer, if any
   * @param {Object} [settings.core] core modules (tests)
   */
  constructor (settings = {}) {
    const { core: injectedCore, ...plain } = settings; // core modules hold bigints: keep them out of Service state
    super(plain);
    settings = plain;
    this.settings = Object.assign({
      name: 'Swap',
      enable: true,
      network: 'regtest',
      path: 'swap',
      markets: [],
      maxAds: 1000,
      maxActive: 8
    }, settings);
    this.settings.network = String(this.settings.network || 'regtest').toLowerCase();
    this.settings.policy = Object.assign({
      minSats: 100000, // sats (plain numbers: Service settings are serialised)
      maxSats: 10000000,
      maxPremiumPpm: 50000,
      allow: [], // hex author keys; when non-empty only these may trade with us
      deny: [], // hex author keys
      reserveSats: 0,
      oneActivePerChannel: true,
      advisoryDenyCodes: ['fraud']
    }, settings.policy || {});
    this.core = injectedCore || loadCore();
    this.fs = null;
    this.key = null;
    this.peer = null;
    this.adapters = null;
    this._send = null;
    this._now = () => Date.now();
    this._markets = new Set((this.settings.markets || []).map((m) => String(m).toLowerCase()));
    this._ads = new Map(); // adId hex -> { fields, bytes, receivedAt }
    this._advisories = new Map(); // subject hex -> Set(code)
    this._swaps = new Map(); // requestId hex -> { settlement, peer, channelId }
    this._started = false;
  }

  /** @returns {string|null} why the market cannot run here, else null */
  get unavailableReason () {
    if (this.core.error) return this.core.error;
    if (!NETWORKS.includes(this.settings.network)) return `swaps are not offered on ${this.settings.network}`;
    return null;
  }

  /** @returns {boolean} */
  get available () { return !this.unavailableReason; }

  /**
   * @param {Object} deps
   * @param {Object} [deps.fs] Hub `Filesystem`
   * @param {Object} [deps.key] Hub identity `Key` (needs `master`)
   * @param {Object} [deps.peer] Fabric `Peer` (subscribeMarket, unsubscribeMarket, broadcast)
   * @param {Function} [deps.send] `(connectionId, Message) => boolean` direct send
   * @param {Object} [deps.adapters] `{ bitcoin, lightning }` Settlement adapters
   * @param {Function} [deps.now] clock (ms)
   * @returns {SwapService}
   */
  attach (deps = {}) {
    if (deps.fs) this.fs = deps.fs;
    if (deps.key) this.key = deps.key;
    if (deps.peer) this.peer = deps.peer;
    if (typeof deps.send === 'function') this._send = deps.send;
    if (deps.adapters) this.adapters = deps.adapters;
    if (typeof deps.now === 'function') this._now = deps.now;
    if (this.peer && !this._listener && !this.core.error) {
      this._listener = (event) => this.handle(event).catch((err) => this.emit('warning', `[SWAP] ${err.message}`));
      this.peer.on('swap:message', this._listener);
    }
    return this;
  }

  async start () {
    if (this._started) return this;
    this._started = true;
    if (this.core.error) {
      if (!warnedMissingCore) this.emit('warning', `[SWAP] ${this.core.error}`);
      warnedMissingCore = true;
      return this;
    }
    for (const market of this._markets) if (this.peer) this.peer.subscribeMarket(market);
    this._loadAds();
    return this;
  }

  async stop () {
    if (this.peer && this._listener) this.peer.removeListener('swap:message', this._listener);
    this._listener = null;
    return this;
  }

  // ---------------------------------------------------------------------------
  // Markets (opt-in)

  /** @param {string|Buffer} marketId @returns {SwapService} */
  subscribe (marketId) {
    const id = Buffer.isBuffer(marketId) ? hex(marketId) : String(marketId).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(id)) throw new TypeError('marketId must be 32 bytes of hex');
    this._markets.add(id);
    if (this.peer) this.peer.subscribeMarket(id);
    return this;
  }

  /** @param {string|Buffer} marketId @returns {SwapService} */
  unsubscribe (marketId) {
    const id = Buffer.isBuffer(marketId) ? hex(marketId) : String(marketId).toLowerCase();
    this._markets.delete(id);
    if (this.peer) this.peer.unsubscribeMarket(id);
    for (const [adId, ad] of this._ads) if (hex(ad.fields.marketId) === id) this._ads.delete(adId);
    return this;
  }

  /** @returns {Array<string>} */
  markets () { return [...this._markets]; }

  // ---------------------------------------------------------------------------
  // Keys: derived on demand, never stored

  /** @private */
  _derive (path) {
    const master = this.key && this.key.master;
    if (!master || typeof master.derivePath !== 'function') return null;
    const node = master.derivePath(path);
    return node && node.privateKey ? Buffer.from(node.privateKey) : null;
  }

  /** @private */
  _authorSecret () {
    const secret = this._derive(AUTHOR_PATH(this.settings.network));
    if (!secret) throw new Error('the Hub identity has no HD key to derive a swap author key from');
    return secret;
  }

  /** @returns {Buffer} 32-byte x-only author key. */
  get author () {
    const { schnorr } = require('@noble/curves/secp256k1.js');
    return Buffer.from(schnorr.getPublicKey(this._authorSecret()));
  }

  // ---------------------------------------------------------------------------
  // Ad book

  /**
   * Publish the Hub's own offer to subscribed peers.
   * @param {string|Buffer} marketId
   * @param {Array<Object>} entries SwapAd entries
   * @param {{ ttlMs?: number }} [opts]
   * @returns {Object} the ad fields
   */
  publishAd (marketId, entries, opts = {}) {
    const { bodies, Message } = this.core;
    const id = Buffer.isBuffer(marketId) ? marketId : Buffer.from(String(marketId), 'hex');
    if (!this._markets.has(hex(id))) throw new Error('subscribe to the market before publishing to it');
    const now = BigInt(Math.floor(this._now() / 1000));
    const secret = this._authorSecret();
    const fields = bodies.SwapAd.sign({
      marketId: id,
      author: this.author,
      network: this.settings.network,
      createdAt: now,
      expiresAt: now + BigInt(Math.floor((opts.ttlMs || 3600000) / 1000)),
      nonce: crypto.randomBytes(32),
      entries
    }, secret);
    const verdict = bodies.validate('SwapAd', fields);
    if (!verdict.ok) throw new Error(`invalid ad: ${verdict.error || 'rejected'}`);
    this._remember(fields);
    if (this.peer && typeof this.peer.broadcast === 'function') {
      const message = Message.fromFields('SwapAd', fields);
      this.peer.broadcast(message);
    }
    return fields;
  }

  /** @private */
  _remember (fields) {
    const { bodies } = this.core;
    const adId = hex(bodies.SwapAd.id(fields));
    if (this._ads.size >= this.settings.maxAds && !this._ads.has(adId)) {
      const oldest = [...this._ads.entries()].sort((a, b) => a[1].receivedAt - b[1].receivedAt)[0];
      if (oldest) this._ads.delete(oldest[0]);
    }
    this._ads.set(adId, { fields, bytes: bodies.SwapAd.encode(fields), receivedAt: this._now() });
    return adId;
  }

  /** @private Drop expired ads. */
  _prune () {
    const nowS = BigInt(Math.floor(this._now() / 1000));
    for (const [id, ad] of this._ads) if (ad.fields.expiresAt <= nowS) this._ads.delete(id);
  }

  /** @private */
  _denied (authorHex) {
    if (this.settings.policy.deny.includes(authorHex)) return 'denied';
    const codes = this._advisories.get(authorHex);
    if (codes && this.settings.policy.advisoryDenyCodes.some((c) => codes.has(c))) return 'advisory';
    return null;
  }

  /**
   * Ads from subscribed markets that are live and not from a denied author.
   * @param {{ marketId?: string }} [query]
   * @returns {Array<Object>} JSON-safe views
   */
  listAds (query = {}) {
    this._prune();
    const out = [];
    for (const [adId, ad] of this._ads) {
      const f = ad.fields;
      if (query.marketId && hex(f.marketId) !== String(query.marketId).toLowerCase()) continue;
      if (this._denied(hex(f.author))) continue;
      out.push({
        id: adId,
        marketId: hex(f.marketId),
        author: hex(f.author),
        network: f.network,
        expiresAt: Number(f.expiresAt),
        entries: f.entries.map((e) => ({
          slot: e.slot, asset: e.asset, side: e.side, premiumPpm: e.premiumPpm,
          feeSats: e.feeSats.toString(), minSats: e.minSats.toString(), maxSats: e.maxSats.toString(),
          prepaySats: e.prepaySats.toString(), refundLockBlocks: e.refundLockBlocks
        }))
      });
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Inbound messages

  /**
   * Handle a decoded, signature-checked body from Peer (`swap:message`).
   * @param {{ name: string, fields: Object, origin?: Object }} event
   * @returns {Promise<void>}
   */
  async handle (event) {
    const f = event.fields;
    switch (event.name) {
      case 'SwapAd': {
        if (!this._markets.has(hex(f.marketId))) return;
        if (f.network !== this.settings.network) return;
        if (this._denied(hex(f.author))) return;
        this._prune();
        if (f.expiresAt <= BigInt(Math.floor(this._now() / 1000))) return;
        this._remember(f);
        await this._saveAds();
        this.emit('ad', { author: hex(f.author), marketId: hex(f.marketId) });
        return;
      }
      case 'SwapAdvisory': {
        if (!this._markets.has(hex(f.marketId))) return;
        const key = hex(f.subject);
        if (!this._advisories.has(key)) this._advisories.set(key, new Set());
        this._advisories.get(key).add(f.code);
        return;
      }
      case 'SwapRequest':
        return this._onRequest(event);
      default:
        // Agreement, Funded, Cancel and Coop drive an existing settlement.
        this.emit('swap', { name: event.name, requestId: f.requestId ? hex(f.requestId) : f.swapId ? hex(f.swapId) : null });
    }
  }

  /**
   * Policy for an incoming request.
   * @param {Object} fields SwapRequest fields
   * @param {Object} ad the ad entry it answers
   * @returns {string|null} a refusal reason, or null to accept
   */
  evaluate (fields, ad) {
    const p = this.settings.policy;
    const authorHex = hex(fields.author);
    const denied = this._denied(authorHex);
    if (denied) return denied;
    if (p.allow.length && !p.allow.includes(authorHex)) return 'notAllowed';
    if (fields.amountSats < BigInt(p.minSats) || fields.amountSats > BigInt(p.maxSats)) return 'amount';
    if (ad && (fields.amountSats < ad.minSats || fields.amountSats > ad.maxSats)) return 'amount';
    if (ad && fields.premiumPpm !== ad.premiumPpm) return 'terms';
    if (Math.abs(fields.premiumPpm) > p.maxPremiumPpm) return 'premium';
    const active = [...this._swaps.values()].filter((s) => !TERMINAL.includes(s.settlement.phase));
    if (active.length >= this.settings.maxActive) return 'busy';
    if (p.oneActivePerChannel && fields.channelId && active.some((s) => s.channelId === fields.channelId)) return 'channelBusy';
    return null;
  }

  /** @private */
  async _onRequest (event) {
    const { bodies, Message } = this.core;
    const f = event.fields;
    const reply = (reason) => {
      if (!this._send || !event.origin) return;
      const secret = this._authorSecret();
      const cancel = bodies.SwapCancel.sign({ swapId: bodies.SwapRequest.id(f), author: this.author, reason, createdAt: BigInt(Math.floor(this._now() / 1000)) }, secret);
      this._send(event.origin.name, Message.fromFields('SwapCancel', cancel));
    };
    const ours = [...this._ads.values()].find((a) => hex(a.fields.author) === hex(this.author) && hex(a.fields.marketId) === hex(f.marketId) && hex(bodies.SwapAd.id(a.fields)) === hex(f.adId));
    if (!ours) return reply('declined');
    const entry = ours.fields.entries.find((e) => e.slot === f.slot);
    const why = this.evaluate(f, entry);
    if (why) {
      const reason = why === 'amount' || why === 'terms' || why === 'premium' ? 'declined' : 'policy';
      this.emit('refused', { reason: why });
      return reply(reason);
    }
    this.emit('request', { requestId: hex(bodies.SwapRequest.id(f)), author: hex(f.author), amountSats: f.amountSats.toString() });
  }

  // ---------------------------------------------------------------------------
  // Persistence: typed bytes, no JSON

  /** @private */
  async _saveAds () {
    if (!this.fs || typeof this.fs.publish !== 'function') return;
    const chunks = [];
    for (const ad of this._ads.values()) {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(ad.bytes.length);
      chunks.push(len, ad.bytes);
    }
    await this.fs.publish(`${this.settings.path}/ads.bin`, Buffer.concat(chunks));
  }

  /** @private */
  _loadAds () {
    if (!this.fs || typeof this.fs.readFile !== 'function' || this.core.error) return;
    const raw = this.fs.readFile(`${this.settings.path}/ads.bin`);
    if (!raw) return;
    const buf = Buffer.from(raw);
    const nowS = BigInt(Math.floor(this._now() / 1000));
    let at = 0;
    while (at + 4 <= buf.length) {
      const len = buf.readUInt32BE(at);
      at += 4;
      if (at + len > buf.length) break;
      try {
        const fields = this.core.bodies.SwapAd.decode(buf.subarray(at, at + len));
        if (this.core.bodies.SwapAd.verify(fields) && fields.expiresAt > nowS && this._markets.has(hex(fields.marketId))) this._remember(fields);
      } catch (err) {
        this.emit('warning', `[SWAP] dropped a stored ad: ${err.message}`);
      }
      at += len;
    }
  }

  // ---------------------------------------------------------------------------
  // Views (the only place JSON-safe shapes are made)

  /** @returns {Object} */
  status () {
    return {
      type: 'SwapStatus',
      available: this.available,
      reason: this.unavailableReason,
      network: this.settings.network,
      markets: this.markets(),
      ads: this._ads.size,
      active: [...this._swaps.values()].filter((s) => !TERMINAL.includes(s.settlement.phase)).length
    };
  }

  /** @returns {Array<Object>} settlement views without secrets */
  listSwaps () {
    return [...this._swaps.entries()].map(([id, s]) => Object.assign({ id }, s.settlement.toObject()));
  }
}

SwapService.NETWORKS = NETWORKS;
SwapService.ESCROW_PATH = ESCROW_PATH;

module.exports = SwapService;
