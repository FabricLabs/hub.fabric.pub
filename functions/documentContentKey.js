'use strict';

/**
 * Document sealing helpers from `@fabric/core/types/document`, plus the
 * Hub-local content-key store and blob-batch wraps this branch still uses.
 * Core removed `functions/documentSealedExchange` and the content-key store.
 */

const Document = require('@fabric/core/types/document');

const HEX64 = /^[0-9a-f]{64}$/;
const CONVERGENT_SCHEME = Document.SCHEME;

function contentKeyStorePath (documentId) {
  return `documents/${String(documentId)}.content-key`;
}

function readContentKey (fs, documentId) {
  if (!fs || typeof fs.readFile !== 'function') return null;
  try {
    const raw = fs.readFile(contentKeyStorePath(documentId));
    if (!raw) return null;
    let parsed = raw;
    if (Buffer.isBuffer(raw)) {
      try {
        parsed = JSON.parse(raw.toString('utf8'));
      } catch (_) {
        const hex = raw.toString('utf8').trim();
        if (/^[0-9a-fA-F]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
        return null;
      }
    } else if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw);
      } catch (_) {
        if (/^[0-9a-fA-F]{64}$/.test(raw.trim())) return Buffer.from(raw.trim(), 'hex');
        return null;
      }
    }
    const hex = parsed && (parsed.keyHex || parsed.preimageHex || parsed.key);
    if (!hex || !/^[0-9a-fA-F]{64}$/.test(String(hex))) return null;
    return Buffer.from(String(hex), 'hex');
  } catch (_) {
    return null;
  }
}

async function writeContentKey (fs, documentId, key32) {
  const key = Buffer.isBuffer(key32) ? key32 : Buffer.from(String(key32), 'hex');
  if (key.length !== 32) throw new Error('content key must be 32 bytes');
  await fs.publish(contentKeyStorePath(documentId), {
    type: 'DocumentContentKey',
    documentId: String(documentId),
    keyHex: key.toString('hex'),
    scheme: Document.SCHEME,
    created: new Date().toISOString()
  });
}

function createBlobBatch (opts = {}) {
  const documentId = String(opts.documentId || '').trim();
  if (!documentId) throw new Error('documentId required');
  const blobs = Array.isArray(opts.blobs) ? opts.blobs : [];
  if (!blobs.length) throw new Error('batch needs at least one blob');
  const secret = opts.secretHex
    ? Buffer.from(String(opts.secretHex), 'hex')
    : require('crypto').randomBytes(32);
  if (secret.length !== 32) throw new Error('secretHex must be 32 bytes');
  const secretHex = secret.toString('hex');
  const merkleRootHex = opts.merkleRootHex ? String(opts.merkleRootHex).toLowerCase() : null;
  let start = Infinity;
  let end = -1;
  for (const b of blobs) {
    const blobIndex = Math.round(Number(b.blobIndex));
    if (blobIndex < start) start = blobIndex;
    if (blobIndex > end) end = blobIndex;
  }
  const wrapped = blobs.map((b) => {
    const blobIndex = Math.round(Number(b.blobIndex));
    const keyHex = String(b.keyHex);
    return {
      blobIndex,
      blobHashHex: b.blobHashHex ? String(b.blobHashHex).toLowerCase() : null,
      keyHashHex: Document.paymentHashHexFromKey(Buffer.from(keyHex, 'hex')),
      wrappedKeyHex: Document.wrapBlobKey({ keyHex, secretHex, documentId, merkleRootHex, blobIndex })
    };
  });
  return {
    secretHex,
    batch: {
      type: Document.BLOB_BATCH_TYPE,
      documentId,
      merkleRootHex,
      start,
      end,
      paymentHashHex: Document.paymentHashHexFromKey(secret),
      amountSats: Math.max(0, Math.floor(Number(opts.amountSats) || 0)),
      expiresAt: Number(opts.expiresAt) > 0 ? Number(opts.expiresAt) : null,
      blobs: wrapped
    }
  };
}

function isWellFormedBlobBatch (batch) {
  if (!batch || batch.type !== Document.BLOB_BATCH_TYPE) return false;
  if (!String(batch.documentId || '').trim()) return false;
  if (!HEX64.test(String(batch.paymentHashHex || '').toLowerCase())) return false;
  if (!Number.isInteger(Number(batch.start)) || !Number.isInteger(Number(batch.end)) || Number(batch.end) < Number(batch.start)) return false;
  if (!Array.isArray(batch.blobs) || !batch.blobs.length) return false;
  return batch.blobs.every((b) => Number.isInteger(Number(b.blobIndex)) &&
    HEX64.test(String(b.keyHashHex || '').toLowerCase()) &&
    HEX64.test(String(b.wrappedKeyHex || '').toLowerCase()));
}

function openWithClaimPreimage (opts = {}) {
  const preimageHex = String(opts.preimageHex || '').trim().toLowerCase();
  if (!HEX64.test(preimageHex)) {
    return { ok: false, error: 'preimageHex must be 64 hex chars' };
  }
  const paymentHashHex = String(opts.paymentHashHex || '').trim().toLowerCase();
  if (paymentHashHex && Document.paymentHashHexFromKey(preimageHex) !== paymentHashHex) {
    return { ok: false, error: 'preimage does not match paymentHashHex' };
  }
  try {
    const plaintext = Document.openCiphertext(opts.ciphertext, preimageHex, opts.iv);
    if (opts.plaintextSha256) {
      const got = require('crypto').createHash('sha256').update(plaintext).digest('hex');
      if (got !== String(opts.plaintextSha256).toLowerCase()) {
        return { ok: false, error: 'plaintextSha256 mismatch' };
      }
    }
    return { ok: true, plaintext, keyHex: preimageHex };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

function openBlobBatch (opts = {}) {
  const batch = opts.batch;
  if (!isWellFormedBlobBatch(batch)) return { ok: false, error: 'malformed batch' };
  const preimageHex = String(opts.preimageHex || '');
  if (!HEX64.test(preimageHex.toLowerCase())) return { ok: false, error: 'preimageHex must be 32 bytes' };
  if (Document.paymentHashHexFromKey(Buffer.from(preimageHex, 'hex')) !== String(batch.paymentHashHex).toLowerCase()) {
    return { ok: false, error: 'preimage does not match batch paymentHashHex' };
  }
  const blobIndex = Math.round(Number(opts.blobIndex));
  const leaf = batch.blobs.find((b) => Number(b.blobIndex) === blobIndex);
  if (!leaf) return { ok: false, error: 'blob is not in this batch' };
  const out = Document.unwrapBlobKey({
    wrappedKeyHex: leaf.wrappedKeyHex,
    secretHex: preimageHex,
    documentId: batch.documentId,
    merkleRootHex: batch.merkleRootHex,
    blobIndex,
    keyHashHex: leaf.keyHashHex
  });
  return out && out.ok ? out : Object.assign({}, out, { fraud: true });
}

module.exports = Object.assign({}, Document, {
  CONVERGENT_SCHEME,
  contentKeyStorePath,
  readContentKey,
  writeContentKey,
  createBlobBatch,
  isWellFormedBlobBatch,
  openBlobBatch,
  openWithClaimPreimage
});
