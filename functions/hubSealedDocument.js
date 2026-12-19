'use strict';

/**
 * A priced Hub document, sealed for sale through document exchanges
 * (`@fabric/core` `types/documentExchange`).
 *
 * The public file `documents/<id>.json` holds only ciphertext: every blob
 * sealed with its own random key (`Document.seal`), with `parts` naming each
 * blob's hash, key hash, IV and size. The blob keys and the document record
 * live in a private file beside it, `documents/<id>.sealed`. With both the
 * Hub rebuilds the seller's {@link Document} (ciphertext and keys, never
 * plaintext) and lists it on its Peer with `publishSealedDocument`; each
 * buyer gets the document re-keyed inside its own exchange, so no key here
 * is ever revealed.
 */

const crypto = require('crypto');
const Document = require('@fabric/core/types/document');
const { HTLC_MINIMUM_SATS } = require('@fabric/core/constants');

const KEYS_TYPE = 'SealedDocumentKeys';
const HEX64 = /^[0-9a-f]{64}$/;
/** Document ids the Hub addresses (same rule as `services/hub.js`). */
const SAFE_DOCUMENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Path of the private keys file for a sealed document. Refuses an id that
 * could name another file.
 * @param {string} documentId
 * @returns {string}
 */
function keysPath (documentId) {
  const id = String(documentId == null ? '' : documentId);
  if (!SAFE_DOCUMENT_ID.test(id)) throw new TypeError('sealed document id is not a safe document id');
  return `documents/${id}.sealed`;
}

/**
 * Seal plaintext for sale.
 * @param {Buffer} plaintext
 * @param {Object} opts
 * @param {string} opts.documentId
 * @returns {{ doc: Document, stored: Object, keys: Object }} `stored` is the
 *   ciphertext fields of `documents/<id>.json`; `keys` is the private record.
 */
function sealForSale (plaintext, opts = {}) {
  const documentId = String(opts.documentId || '').trim();
  if (!documentId) throw new TypeError('documentId required');
  const doc = Document.seal(plaintext, { documentId });
  const parts = [];
  const bytes = [];
  for (const leaf of doc.blobs) {
    const ct = doc.bytesFor(leaf.index);
    bytes.push(ct);
    parts.push({
      index: leaf.index,
      blobHashHex: leaf.blobHashHex,
      keyHashHex: leaf.paymentHashHex,
      iv: leaf.iv,
      size: ct.length
    });
  }
  return {
    doc,
    stored: {
      contentBase64: Buffer.concat(bytes).toString('base64'),
      size: plaintext.length,
      encryption: {
        scheme: Document.SCHEME,
        perBlob: true,
        merkleRootHex: doc.merkleRootHex,
        blobTotal: doc.blobTotal
      },
      parts
    },
    keys: {
      type: KEYS_TYPE,
      documentId,
      record: doc.record(),
      keys: doc.blobs.map((leaf) => doc.keyFor(leaf.index))
    }
  };
}

/**
 * Parse a stored keys file (the Filesystem may hand back a string, a Buffer,
 * or JSON encoded twice).
 * @param {*} raw
 * @returns {Object|null}
 */
function parseKeys (raw) {
  if (raw == null) return null;
  let parsed = Buffer.isBuffer(raw) ? raw.toString('utf8') : raw;
  for (let i = 0; i < 2 && typeof parsed === 'string'; i++) {
    try {
      parsed = JSON.parse(parsed);
    } catch (_) {
      return null;
    }
  }
  if (!parsed || parsed.type !== KEYS_TYPE || !parsed.record || !Array.isArray(parsed.keys)) return null;
  return parsed;
}

/**
 * Read the private keys of a sealed document.
 * @param {{ readFile: Function }} fs
 * @param {string} documentId
 * @returns {Object|null}
 */
function readKeys (fs, documentId) {
  if (!fs || typeof fs.readFile !== 'function') return null;
  try {
    return parseKeys(fs.readFile(keysPath(documentId)));
  } catch (_) {
    return null;
  }
}

/**
 * Store the private keys of a sealed document.
 * @param {{ publish: Function }} fs
 * @param {string} documentId
 * @param {Object} keys from {@link sealForSale}
 * @returns {Promise<void>}
 */
async function writeKeys (fs, documentId, keys) {
  const result = await fs.publish(keysPath(documentId), JSON.stringify(keys));
  if (result === false || result?.ok === false) throw new Error('could not store sealed document keys');
}

/**
 * The seller's {@link Document} (ciphertext and blob keys) from the stored
 * file and its keys.
 * @param {Object} stored `documents/<id>.json` body
 * @param {Object} keys from {@link readKeys}
 * @returns {Document}
 */
function documentFromStore (stored, keys) {
  if (!stored || !stored.contentBase64 || !Array.isArray(stored.parts)) throw new Error('sealed document file is incomplete');
  if (!keys || !keys.record) throw new Error('sealed document keys are missing');
  const doc = Document.fromRecord(keys.record);
  if (!doc.sealed || doc.blobTotal !== stored.parts.length || keys.keys.length !== doc.blobTotal) {
    throw new Error('sealed document keys do not match its file');
  }
  const body = Buffer.from(String(stored.contentBase64), 'base64');
  let offset = 0;
  for (const part of [...stored.parts].sort((a, b) => Number(a.index) - Number(b.index))) {
    const size = Number(part.size);
    if (!Number.isSafeInteger(size) || size <= 0 || offset + size > body.length) throw new Error(`blob ${part.index} is outside the stored file`);
    const ct = body.subarray(offset, offset + size);
    offset += size;
    const key = String(keys.keys[Number(part.index)] || '').toLowerCase();
    if (!HEX64.test(key) || !doc.acceptBytes(Number(part.index), ct) || !doc.setKey(Number(part.index), key)) {
      throw new Error(`blob ${part.index} does not match the document root`);
    }
  }
  if (offset !== body.length) throw new Error('stored file has bytes outside its blobs');
  return doc;
}

/**
 * Plaintext of a sealed document this Hub holds the keys for.
 * @param {Object} stored `documents/<id>.json` body
 * @param {Object} keys from {@link readKeys}
 * @returns {Buffer}
 */
function openSealed (stored, keys) {
  const doc = documentFromStore(stored, keys);
  for (const leaf of doc.blobs) {
    const opened = doc.openBlob(leaf.index, doc.keyFor(leaf.index));
    if (!opened.ok) throw new Error(opened.error || `blob ${leaf.index} did not open`);
  }
  const plain = doc.content();
  if (!plain) throw new Error('sealed document did not open');
  return plain;
}

/**
 * Per-blob ask for a whole-document price: each blob settles with its own
 * HTLC, so no blob sells below `HTLC_MINIMUM_SATS`.
 * @param {number} priceSats
 * @param {number} blobTotal
 * @returns {number}
 */
function rateSatsPerBlob (priceSats, blobTotal) {
  const price = Math.max(0, Math.floor(Number(priceSats) || 0));
  if (price <= 0) return 0;
  return Math.max(HTLC_MINIMUM_SATS, Math.ceil(price / Math.max(1, Number(blobTotal) || 1)));
}

/**
 * SHA-256 of plaintext (hex).
 * @param {Buffer} buf
 * @returns {string}
 */
function sha256Hex (buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

module.exports = {
  KEYS_TYPE,
  keysPath,
  sealForSale,
  parseKeys,
  readKeys,
  writeKeys,
  documentFromStore,
  openSealed,
  rateSatsPerBlob,
  sha256Hex
};
