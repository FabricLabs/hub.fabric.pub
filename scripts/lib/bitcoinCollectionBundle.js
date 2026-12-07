'use strict';

/**
 * A named Bitcoin collection (for example `utxo-935000`) as a Fabric bundle.
 *
 * The snapshot stays in the Bitcoin datadir. This module indexes it into a
 * Directory library under `~/.fabric/libraries/<id>/library.json` and, on a
 * Peer, publishes that collection name. The name's document is the bundle:
 * it points at the directory root. File chunks stay on disk and are sold
 * from there. The torrent infohash is ingress, not a payment hash.
 *
 * @fileoverview Named Bitcoin collection bundles for the Hub peer scripts.
 */

const fs = require('fs');
const path = require('path');

const { fabricHomeDir } = require('@fabric/core/types/environment');
const fabricCanonicalJson = require('@fabric/core/functions/fabricCanonicalJson');
const {
  hashFile,
  indexPath,
  prepareLibrary
} = require('@fabric/core/types/directory');

const BUNDLE_TYPE = 'BitcoinChainBundle';
const BUNDLE_VERSION = 1;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * @param {string} id
 * @returns {string}
 */
function assertCollectionId (id) {
  const text = String(id || '');
  if (!ID_PATTERN.test(text)) throw new Error('collection id must be one path segment');
  return text;
}

/**
 * @param {object} [opts]
 * @param {string} [opts.root] libraries directory (default `~/.fabric/libraries`)
 * @returns {string}
 */
function librariesDir (opts = {}) {
  if (opts.root) return path.resolve(opts.root);
  return path.join(fabricHomeDir(), 'libraries');
}

/**
 * @param {string} id
 * @param {object} [opts]
 * @returns {string}
 */
function libraryFile (id, opts = {}) {
  return path.join(librariesDir(opts), assertCollectionId(id), 'library.json');
}

/**
 * @param {string} id
 * @param {object} [opts]
 * @returns {boolean}
 */
function hasLibrary (id, opts = {}) {
  try {
    return fs.existsSync(libraryFile(id, opts));
  } catch (_) {
    return false;
  }
}

/**
 * @param {object} entry catalog row
 * @param {string} filePath
 * @param {fs.Stats} stat
 * @returns {object}
 */
function ingressFor (entry, filePath, stat) {
  return {
    transport: 'bittorrent',
    name: entry.id,
    infoHash: entry.infoHash || null,
    network: entry.network,
    height: entry.height,
    kind: entry.kind,
    filename: entry.filename,
    coreAssumeUtxo: entry.coreAssumeUtxo === true,
    path: filePath,
    bytes: stat.size,
    mtimeMs: stat.mtimeMs
  };
}

/**
 * What peers receive when they ask for the collection name.
 * No local path. The directory root is how they fetch the tree.
 * @param {object} entry
 * @param {object} library
 * @returns {object}
 */
function bundleDocument (entry, library) {
  const directory = library && library.directory;
  if (!directory || !directory.merkleRootHex) throw new Error('bundle is missing its directory');
  const files = (directory.children || []).filter((child) => child.kind === 'file');
  const fileSha256 = files.length && files.every((child) => child.fileSha256 === files[0].fileSha256)
    ? files[0].fileSha256
    : null;
  return {
    '@type': BUNDLE_TYPE,
    version: BUNDLE_VERSION,
    id: assertCollectionId(entry.id),
    network: entry.network,
    height: entry.height,
    kind: entry.kind,
    filename: entry.filename,
    infoHash: entry.infoHash || null,
    coreAssumeUtxo: entry.coreAssumeUtxo === true,
    directory: directory.merkleRootHex,
    fileSha256,
    size: directory.size
  };
}

/**
 * @param {object} entry
 * @param {string} filePath
 * @returns {Promise<void>}
 */
async function verifyFile (entry, filePath) {
  if (entry.sha256) {
    const got = await hashFile(filePath, 'sha256');
    if (got !== entry.sha256) throw new Error(`sha256 mismatch for ${entry.id}: ${got}`);
  }
  if (entry.sha1) {
    const got = await hashFile(filePath, 'sha1');
    if (got !== entry.sha1) throw new Error(`sha1 mismatch for ${entry.id}: ${got}`);
  }
}

/**
 * @param {string} id
 * @param {object} library
 * @param {object} [opts]
 * @returns {string} written path
 */
function writeLibrary (id, library, opts = {}) {
  const file = libraryFile(id, opts);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(library), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return file;
}

/**
 * @param {string} id
 * @param {object} [opts]
 * @returns {object|null} parsed library, not yet checked
 */
function readLibraryRaw (id, opts = {}) {
  const file = libraryFile(id, opts);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * Load a saved bundle and check it against the file it names.
 * @param {string} id
 * @param {object} [opts]
 * @param {number|string} [opts.rateSats] replace the stored per-chunk rate
 * @returns {object|null}
 */
function loadLibrary (id, opts = {}) {
  const raw = readLibraryRaw(id, opts);
  if (!raw) return null;
  return prepareLibrary(raw, { rateSats: opts.rateSats });
}

/**
 * Index `filePath` as `entry.id`, reusing a saved library when the file is unchanged.
 * @param {object} entry
 * @param {string} filePath
 * @param {object} [opts]
 * @param {number|string} [opts.rateSats]
 * @param {boolean} [opts.force] re-read the file
 * @param {boolean} [opts.verified] checksum already checked
 * @param {string} [opts.root]
 * @returns {Promise<{ library: object, file: string, reused: boolean }>}
 */
async function ensureBundle (entry, filePath, opts = {}) {
  if (!entry || !entry.id) throw new Error('catalog entry is missing an id');
  assertCollectionId(entry.id);
  const resolved = path.resolve(filePath);
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) throw new Error(`${entry.id} is not a file`);
  const existing = opts.force === true ? null : readLibraryRaw(entry.id, opts);
  const same = existing && existing.ingress &&
    existing.ingress.path === resolved &&
    existing.ingress.bytes === stat.size &&
    existing.ingress.mtimeMs === stat.mtimeMs;
  if (same) {
    const library = prepareLibrary(existing, { rateSats: opts.rateSats });
    const file = opts.rateSats != null && library.rateSats !== existing.rateSats
      ? writeLibrary(entry.id, library, opts)
      : libraryFile(entry.id, opts);
    return { library, file, reused: true };
  }
  if (!opts.verified) await verifyFile(entry, resolved);
  const indexed = indexPath(resolved, {
    directoryName: entry.id,
    rateSats: opts.rateSats,
    ingress: ingressFor(entry, resolved, stat)
  });
  const library = prepareLibrary(indexed);
  const file = writeLibrary(entry.id, library, opts);
  return { library, file, reused: false };
}

/**
 * Publish the library and the collection name on a Peer.
 * The name is free to read. Chunk price is the library rate.
 * @param {object} peer
 * @param {object} entry
 * @param {object} library
 * @returns {{ id: string, directory: string, documents: number }}
 */
function publishOnto (peer, entry, library) {
  if (!peer || typeof peer.publishLibrary !== 'function' || typeof peer._publishDocument !== 'function') {
    throw new Error('peer cannot publish a bundle');
  }
  const published = peer.publishLibrary(library);
  const body = fabricCanonicalJson(bundleDocument(entry, library));
  const ok = peer._publishDocument(entry.id, body, 0);
  if (ok === false) throw new Error(`could not publish ${entry.id}`);
  const docs = peer._state.content.collections.documents;
  const prev = docs[entry.id] || {};
  const row = Object.assign({}, prev, {
    published: true,
    retained: false,
    name: entry.id,
    bundle: true,
    directoryRoot: library.directory.merkleRootHex
  });
  if (Number.isSafeInteger(Number(entry.height)) && Number(entry.height) >= 0) {
    row.bitcoinHeight = Math.round(Number(entry.height));
  }
  docs[entry.id] = row;
  if (typeof peer.commit === 'function') peer.commit();
  return {
    id: entry.id,
    directory: published.root,
    documents: published.documents
  };
}

module.exports = {
  BUNDLE_TYPE,
  BUNDLE_VERSION,
  assertCollectionId,
  librariesDir,
  libraryFile,
  hasLibrary,
  bundleDocument,
  ensureBundle,
  loadLibrary,
  publishOnto
};
