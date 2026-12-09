'use strict';

/**
 * Identity Home view model: the browser's master key, every account the
 * vault knows, the keys each account derives, and the user's own labels and
 * notes, including links from legacy web origins to the Fabric pubkey Passport
 * shows them.
 *
 * Pure and framework-free. Notes live beside the vault in their own record
 * (`fabric.identity.notes`), unsealed: they hold public keys and the user's
 * text, never a private key. Account labels stay in the vault's public cache,
 * where `FabricAccountVault` already keeps them.
 *
 * Site identities follow Passport (`~/fabric-browser-extension`
 * `src/utils/siteIdentity.ts`, `fabricSiteMessage.ts`): `main` is the account
 * identity `m/7777'/F'/n'/0/0`; `pairwise` is the site's own key at
 * `m/7777'/F'/n'/0/<index>`, index from `sha256("fabric-passport:pairwise:1\n" + scope)`,
 * where scope is the origin, or `fabric-peer:<hubPubkey>` for a peer sign-in.
 *
 * @module functions/identityHomeView
 */

const { sha256 } = require('@noble/hashes/sha2.js');
const { ripemd160 } = require('@noble/hashes/legacy.js');
const Key = require('@fabric/core/types/key');

const accountKeys = Key.Accounts;

const NOTES_STORAGE_KEY = 'fabric.identity.notes';
const NOTES_TYPE = 'FabricIdentityNotes';
const NOTES_VERSION = 1;
const PAIRWISE_LABEL = 'fabric-passport:pairwise:1';
const LABEL_MAX = 64;
const NOTE_MAX = 2000;
const MAX_SITES = 500;
const MAX_KEYS = 500;
const SITE_KINDS = Object.freeze(['main', 'pairwise', 'manual']);
const PUBKEY_RE = /^0[23][0-9a-f]{64}$/;

/** @private */
function text (value, max) {
  return String(value == null ? '' : value).replace(/\r\n/g, '\n').trim().slice(0, max);
}

/**
 * @param {*} value
 * @returns {string} Lowercase compressed secp256k1 pubkey hex, or ''.
 */
function normalizePubkey (value) {
  const hex = String(value || '').trim().toLowerCase();
  return PUBKEY_RE.test(hex) ? hex : '';
}

/**
 * Vault key of an (account, network) pair: `network:account`.
 * @param {number} account
 * @param {string} network
 * @returns {string}
 */
function accountKey (account, network) {
  return accountKeys.vaultAccountKey(account, network);
}

/**
 * The scope a site identity is tied to: an origin (`https://example.com`) or
 * a Hub peer (`fabric-peer:<pubkey>`). A bare host becomes `https://host`.
 * @param {string} input
 * @returns {string} Canonical scope, or '' when it is neither.
 */
function normalizeSiteScope (input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const peer = /^fabric-peer:(0[23][0-9a-fA-F]{64})$/.exec(raw);
  if (peer) return `fabric-peer:${peer[1].toLowerCase()}`;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch (_) {
    return '';
  }
  if (!/^https?:$/.test(url.protocol) || !url.hostname) return '';
  return url.origin;
}

/**
 * Child index of the pairwise identity Passport shows `scope` (never 0, the
 * account identity).
 * @param {string} scope
 * @returns {number}
 */
function pairwiseIndex (scope) {
  const digest = sha256(new TextEncoder().encode(`${PAIRWISE_LABEL}\n${String(scope)}`));
  // First four digest bytes, big-endian, top bit cleared (a non-hardened index).
  const index = ((digest[0] & 0x7f) << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3];
  return index === 0 ? 1 : index;
}

/**
 * Derivation path of the identity Passport shows `scope`.
 * @param {string} identityPath The account identity path (`…/0/0`).
 * @param {string} scope
 * @returns {string}
 */
function pairwisePath (identityPath, scope) {
  return String(identityPath).replace(/\/0$/, `/${pairwiseIndex(scope)}`);
}

/**
 * The pubkey Passport shows `scope` for one pair of `master`.
 * @param {string} master Master xprv.
 * @param {{ account: number, network: string }} pair
 * @param {string} scope Canonical scope ({@link normalizeSiteScope}).
 * @param {('main'|'pairwise')} kind
 * @returns {{ pubkey: string, path: string }}
 */
function siteIdentityFromMaster (master, pair, scope, kind) {
  const derived = accountKeys.deriveAccount(master, pair);
  if (kind !== 'pairwise') return { pubkey: derived.identity.pubkey, path: derived.identity.path };
  const path = pairwisePath(derived.identity.path, scope);
  const root = new Key({ xprv: accountKeys.normalizeMasterXprv(master) });
  return { pubkey: String(root.derive(path).pubkey).toLowerCase(), path };
}

/**
 * Fingerprint (BIP32: first 4 bytes of hash160 of the root pubkey) and root
 * xpub of a master.
 * @param {string} master
 * @returns {{ fingerprint: string, xpub: string }}
 */
function masterSummary (master) {
  const root = new Key({ xprv: accountKeys.normalizeMasterXprv(master) });
  const hex = String(root.pubkey);
  const pub = new Uint8Array(hex.length / 2);
  for (let i = 0; i < pub.length; i++) pub[i] = parseInt(hex.substr(i * 2, 2), 16);
  const fingerprint = Array.from(ripemd160(sha256(pub)).subarray(0, 4), (b) => b.toString(16).padStart(2, '0')).join('');
  return { fingerprint, xpub: String(root.xpub) };
}

/**
 * A master key typed or pasted by the user: an `xprv` / `tprv` at depth 0
 * (from another wallet, a hardware export, or `fabric setup`). Public keys and
 * child keys are refused.
 * @param {string} input
 * @returns {string} Normalized master xprv.
 */
function parseMasterKeyInput (input) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('Enter a master private key.');
  if (/\s/.test(raw)) throw new Error('That looks like a recovery phrase. Use Restore from recovery phrase instead.');
  if (/^[xtvuyz]pub/i.test(raw)) throw new Error('That is a public key. A master private key starts with xprv or tprv.');
  try {
    return accountKeys.normalizeMasterXprv(raw);
  } catch (e) {
    const why = e && /depth 0/.test(e.message)
      ? 'That key is a child key. Use the master (root) key it was derived from.'
      : 'Not a master private key (xprv or tprv).';
    throw new Error(why);
  }
}

/**
 * @returns {object} An empty notes record.
 */
function emptyNotes () {
  return { type: NOTES_TYPE, v: NOTES_VERSION, master: null, accounts: {}, keys: {}, sites: {} };
}

/** @private */
function normalizeSite (scope, row) {
  const canonical = normalizeSiteScope(scope);
  if (!canonical || !row || typeof row !== 'object') return null;
  const kind = SITE_KINDS.includes(row.kind) ? row.kind : 'pairwise';
  const account = Math.floor(Number(row.account));
  let network = '';
  try {
    network = accountKeys.normalizeAccountNetwork(row.network);
  } catch (_) {}
  const out = {
    scope: canonical,
    kind,
    account: Number.isFinite(account) && account >= 0 ? account : 0,
    network: network || 'mainnet',
    pubkey: normalizePubkey(row.pubkey),
    path: row.path ? text(row.path, 128) : '',
    label: text(row.label, LABEL_MAX),
    note: text(row.note, NOTE_MAX),
    addedAt: Number.isFinite(Number(row.addedAt)) ? Number(row.addedAt) : 0
  };
  if (kind === 'manual' && !out.pubkey) return null;
  return out;
}

/**
 * Read a stored notes record; anything malformed is dropped.
 * @param {*} raw
 * @returns {object}
 */
function normalizeNotes (raw) {
  const out = emptyNotes();
  if (!raw || typeof raw !== 'object' || raw.type !== NOTES_TYPE) return out;
  if (raw.master && typeof raw.master === 'object' && /^[0-9a-f]{8}$/.test(String(raw.master.fingerprint || ''))) {
    out.master = { fingerprint: String(raw.master.fingerprint), label: text(raw.master.label, LABEL_MAX), note: text(raw.master.note, NOTE_MAX) };
  }
  for (const [k, v] of Object.entries(raw.accounts || {})) {
    if (!/^[a-z0-9]+:\d+$/.test(k) || !v || typeof v !== 'object') continue;
    const note = text(v.note, NOTE_MAX);
    if (note) out.accounts[k] = { note };
  }
  for (const [k, v] of Object.entries(raw.keys || {}).slice(0, MAX_KEYS)) {
    const pubkey = normalizePubkey(k);
    if (!pubkey || !v || typeof v !== 'object') continue;
    const label = text(v.label, LABEL_MAX);
    const note = text(v.note, NOTE_MAX);
    if (label || note) out.keys[pubkey] = { label, note };
  }
  for (const [k, v] of Object.entries(raw.sites || {}).slice(0, MAX_SITES)) {
    const site = normalizeSite(k, v);
    if (site) out.sites[site.scope] = site;
  }
  return out;
}

/** @private */
function clone (notes) {
  return normalizeNotes(JSON.parse(JSON.stringify(notes || emptyNotes())));
}

/**
 * Label and note for the master key. Binds the notes to the master's
 * fingerprint so notes written for another master are recognised.
 * @param {object} notes
 * @param {{ fingerprint: string, label?: string, note?: string }} params
 * @returns {object}
 */
function setMasterNote (notes, params = {}) {
  const next = clone(notes);
  const fingerprint = String(params.fingerprint || (next.master && next.master.fingerprint) || '');
  if (!/^[0-9a-f]{8}$/.test(fingerprint)) throw new Error('master fingerprint required');
  next.master = { fingerprint, label: text(params.label, LABEL_MAX), note: text(params.note, NOTE_MAX) };
  return next;
}

/**
 * @param {object} notes
 * @param {number} account
 * @param {string} network
 * @param {string} note
 * @returns {object}
 */
function setAccountNote (notes, account, network, note) {
  const next = clone(notes);
  const key = accountKey(account, network);
  const value = text(note, NOTE_MAX);
  if (value) next.accounts[key] = { note: value };
  else delete next.accounts[key];
  return next;
}

/**
 * Label and note for any pubkey (a cosigner, a key another app showed you).
 * @param {object} notes
 * @param {string} pubkey
 * @param {{ label?: string, note?: string }} params
 * @returns {object}
 */
function setKeyNote (notes, pubkey, params = {}) {
  const hex = normalizePubkey(pubkey);
  if (!hex) throw new Error('Not a compressed secp256k1 public key.');
  const next = clone(notes);
  const label = text(params.label, LABEL_MAX);
  const note = text(params.note, NOTE_MAX);
  if (label || note) next.keys[hex] = { label, note };
  else delete next.keys[hex];
  return next;
}

/**
 * Add or replace a site link. `main` / `pairwise` links derive their pubkey
 * from `master` when it is given; without it a `main` link uses the cached
 * account identity and a `pairwise` link keeps any pubkey already known.
 * A `manual` link needs `pubkey` (a key Passport or another signer showed).
 * @param {object} notes
 * @param {object} params `{ scope, kind, account, network, pubkey?, label?, note? }`
 * @param {object} [context]
 * @param {string} [context.master]
 * @param {object} [context.vault] for the cached account identity
 * @param {number} [context.now]
 * @returns {object}
 */
function upsertSiteLink (notes, params = {}, context = {}) {
  const scope = normalizeSiteScope(params.scope);
  if (!scope) throw new Error('Enter a web origin (https://example.com) or fabric-peer:<pubkey>.');
  const kind = SITE_KINDS.includes(params.kind) ? params.kind : 'pairwise';
  const account = Math.floor(Number(params.account));
  if (!Number.isFinite(account) || account < 0) throw new RangeError('invalid account index');
  const network = accountKeys.normalizeAccountNetwork(params.network || 'mainnet');
  const next = clone(notes);
  const prior = next.sites[scope];
  let pubkey = '';
  let path = '';
  if (kind === 'manual') {
    pubkey = normalizePubkey(params.pubkey);
    if (!pubkey) throw new Error('A manual link needs the public key the site saw.');
  } else if (context.master) {
    const derived = siteIdentityFromMaster(context.master, { account, network }, scope, kind);
    pubkey = derived.pubkey;
    path = derived.path;
  } else if (kind === 'main') {
    const cached = context.vault && context.vault.accounts && context.vault.accounts[accountKey(account, network)];
    pubkey = cached && cached.identity ? normalizePubkey(cached.identity.pubkey) : '';
  } else if (prior && prior.kind === 'pairwise' && prior.account === account && prior.network === network) {
    pubkey = prior.pubkey;
    path = prior.path;
  }
  next.sites[scope] = normalizeSite(scope, {
    kind,
    account,
    network,
    pubkey,
    path,
    label: params.label != null ? params.label : (prior && prior.label),
    note: params.note != null ? params.note : (prior && prior.note),
    addedAt: prior && prior.addedAt ? prior.addedAt : (context.now || Date.now())
  });
  return next;
}

/**
 * @param {object} notes
 * @param {string} scope
 * @returns {object}
 */
function removeSiteLink (notes, scope) {
  const next = clone(notes);
  delete next.sites[normalizeSiteScope(scope)];
  return next;
}

/**
 * Fill in pubkeys of `pairwise` / `main` links that were added while locked.
 * @param {object} notes
 * @param {string} master
 * @returns {object}
 */
function deriveSiteLinks (notes, master) {
  const next = clone(notes);
  for (const site of Object.values(next.sites)) {
    if (site.kind === 'manual') continue;
    const derived = siteIdentityFromMaster(master, { account: site.account, network: site.network }, site.scope, site.kind);
    site.pubkey = derived.pubkey;
    site.path = derived.path;
  }
  return next;
}

/**
 * Rename an account in the vault's public cache. No key is needed: the label
 * is public data the vault already stores unsealed.
 * @param {object} vault
 * @param {number} account
 * @param {string} network
 * @param {string} label
 * @returns {object} New vault.
 */
function setVaultAccountLabel (vault, account, network, label) {
  if (!vault || !vault.accounts) throw new TypeError('account vault required');
  const key = accountKey(account, network);
  if (!vault.accounts[key]) throw new Error('That account is not in this vault yet. Switch to it once to add it.');
  const value = text(label, LABEL_MAX) || `Account ${Math.floor(Number(account))}`;
  return Object.assign({}, vault, {
    accounts: Object.assign({}, vault.accounts, { [key]: Object.assign({}, vault.accounts[key], { label: value }) })
  });
}

/** @private */
function keyRow (role, pubkey, path, notes) {
  const hex = normalizePubkey(pubkey);
  const n = hex && notes.keys[hex];
  return { role, pubkey: hex, path: path || '', label: n ? n.label : '', note: n ? n.note : '' };
}

/**
 * Everything Identity Home shows.
 * @param {object} params
 * @param {object|null} params.vault Stored `FabricAccountVault` (or null).
 * @param {object|null} params.identity The shell's in-memory identity.
 * @param {object|null} params.notes Notes record.
 * @returns {object}
 */
function identityHomeModel (params = {}) {
  const vault = params.vault && params.vault.type === 'FabricAccountVault' ? params.vault : null;
  const identity = params.identity || null;
  const notes = normalizeNotes(params.notes);
  const master = identity && identity.masterXprv ? String(identity.masterXprv).trim() : '';

  let state = 'none';
  if (identity && identity.linkedFromPassport) state = 'passport';
  else if (master) state = 'unlocked';
  else if (vault) state = 'locked';

  let summary = null;
  if (master) {
    try {
      summary = masterSummary(master);
    } catch (_) {}
  }
  const masterRow = {
    state,
    fingerprint: summary ? summary.fingerprint : (notes.master ? notes.master.fingerprint : ''),
    fingerprintVerified: !!summary,
    xpub: summary ? summary.xpub : '',
    label: notes.master ? notes.master.label : '',
    note: notes.master ? notes.master.note : '',
    notesForOtherMaster: !!(summary && notes.master && notes.master.fingerprint !== summary.fingerprint)
  };

  const current = vault && vault.current
    ? { account: vault.current.account, network: vault.current.network }
    : (identity && (identity.fabricIdentityMode === 'account' || master)
      ? { account: identity.fabricAccountIndex || 0, network: identity.network || 'mainnet' }
      : null);

  const views = vault ? Object.values(vault.accounts || {}).filter(Boolean) : [];
  const inVault = new Set(views.map((v) => accountKey(v.account, v.network)));
  // A master held only in memory (dev seed, or a pair not cached yet) still
  // shows the current account, derived from it.
  if (master && current) {
    try {
      const key = accountKey(current.account, current.network);
      if (!inVault.has(key)) {
        views.push(accountKeys.accountPublicView(accountKeys.deriveAccount(master, current), identity.label));
      }
    } catch (_) {}
  }
  const sites = Object.values(notes.sites);
  const accounts = views.map((v) => {
    const key = accountKey(v.account, v.network);
    let identityPath = '';
    let cosignerPath = '';
    if (master) {
      try {
        const derived = accountKeys.deriveAccount(master, { account: v.account, network: v.network });
        identityPath = derived.identity.path;
        cosignerPath = derived.cosigner.path;
      } catch (_) {}
    }
    const wallet = v.wallet || {};
    return {
      key,
      account: v.account,
      network: v.network,
      label: v.label || `Account ${v.account}`,
      note: notes.accounts[key] ? notes.accounts[key].note : '',
      current: !!(current && current.account === v.account && current.network === v.network),
      inVault: inVault.has(key),
      id: v.identity ? v.identity.id : '',
      keys: [
        keyRow('identity', v.identity && v.identity.pubkey, identityPath, notes),
        keyRow('cosigner', v.cosigner && v.cosigner.pubkey, cosignerPath, notes)
      ],
      wallet: ['segwit', 'taproot', 'standard']
        .filter((side) => wallet[side] && wallet[side].xpub)
        .map((side) => ({ side, path: wallet[side].path || '', xpub: wallet[side].xpub })),
      sites: sites.filter((s) => s.account === v.account && s.network === v.network)
    };
  }).sort((a, b) => (a.network === b.network ? a.account - b.account : a.network.localeCompare(b.network)));

  const known = new Set(accounts.map((a) => a.key));
  return {
    master: masterRow,
    current,
    accounts,
    sites: sites.slice().sort((a, b) => a.scope.localeCompare(b.scope)),
    orphanSites: sites.filter((s) => !known.has(accountKey(s.account, s.network))),
    keys: Object.entries(notes.keys).map(([pubkey, n]) => ({ pubkey, label: n.label, note: n.note })),
    unverifiedCache: state === 'locked'
  };
}

/**
 * Where a pubkey shows up: account identities, cosigners, site links, and
 * labelled keys.
 * @param {object} model {@link identityHomeModel}
 * @param {string} pubkey
 * @returns {Array<{ kind: string, account?: number, network?: string, scope?: string, label: string }>}
 */
function findPubkey (model, pubkey) {
  const hex = normalizePubkey(pubkey);
  if (!hex || !model) return [];
  const out = [];
  for (const a of model.accounts || []) {
    for (const k of a.keys) {
      if (k.pubkey === hex) out.push({ kind: k.role, account: a.account, network: a.network, label: a.label });
    }
  }
  for (const s of model.sites || []) {
    if (s.pubkey === hex) out.push({ kind: `site:${s.kind}`, account: s.account, network: s.network, scope: s.scope, label: s.label || s.scope });
  }
  for (const k of model.keys || []) {
    if (k.pubkey === hex) out.push({ kind: 'labelled', label: k.label || k.note.slice(0, 32) });
  }
  return out;
}

module.exports = {
  NOTES_STORAGE_KEY,
  NOTES_TYPE,
  PAIRWISE_LABEL,
  SITE_KINDS,
  LABEL_MAX,
  NOTE_MAX,
  normalizePubkey,
  accountKey,
  normalizeSiteScope,
  pairwiseIndex,
  pairwisePath,
  siteIdentityFromMaster,
  masterSummary,
  parseMasterKeyInput,
  emptyNotes,
  normalizeNotes,
  setMasterNote,
  setAccountNote,
  setKeyNote,
  upsertSiteLink,
  removeSiteLink,
  deriveSiteLinks,
  setVaultAccountLabel,
  identityHomeModel,
  findPubkey
};
