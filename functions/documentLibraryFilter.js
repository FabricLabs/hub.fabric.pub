'use strict';

/**
 * @fileoverview Library filter for the Documents page: which rows to show by
 * origin (private, published, offered by peers) and a name / id / MIME search.
 * Framework free; input rows are the merged `DocumentList` documents
 * (`isLocal`, `isPublished`, `isInventory`, `name`, `id`, `mime`).
 */

const LIBRARY_FILTER_ALL = 'all';
const LIBRARY_FILTER_PRIVATE = 'private';
const LIBRARY_FILTER_PUBLISHED = 'published';
const LIBRARY_FILTER_PEERS = 'peers';
const LIBRARY_FILTER_OPTIONS = Object.freeze([
  LIBRARY_FILTER_ALL,
  LIBRARY_FILTER_PRIVATE,
  LIBRARY_FILTER_PUBLISHED,
  LIBRARY_FILTER_PEERS
]);

/**
 * @param {Object} doc
 * @param {string} filter
 * @returns {boolean}
 */
function matchesLibraryFilter (doc, filter) {
  if (!doc) return false;
  switch (filter) {
    case LIBRARY_FILTER_PRIVATE: return !doc.isPublished && !!doc.isLocal;
    case LIBRARY_FILTER_PUBLISHED: return !!doc.isPublished;
    case LIBRARY_FILTER_PEERS: return !doc.isPublished && !doc.isLocal && !!doc.isInventory;
    default: return true;
  }
}

/**
 * @param {Object} doc
 * @param {string} query
 * @returns {boolean}
 */
function matchesLibraryQuery (doc, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return [doc.name, doc.id, doc.mime, doc.sha256]
    .some((v) => typeof v === 'string' && v.toLowerCase().includes(q));
}

/**
 * Rows to show, in input order.
 * @param {Object[]} docs
 * @param {string} [filter='all']
 * @param {string} [query='']
 * @returns {Object[]}
 */
function filterLibraryDocuments (docs, filter, query) {
  const list = Array.isArray(docs) ? docs : [];
  return list.filter((d) => matchesLibraryFilter(d, filter) && matchesLibraryQuery(d, query));
}

module.exports = {
  LIBRARY_FILTER_ALL,
  LIBRARY_FILTER_PRIVATE,
  LIBRARY_FILTER_PUBLISHED,
  LIBRARY_FILTER_PEERS,
  LIBRARY_FILTER_OPTIONS,
  matchesLibraryFilter,
  matchesLibraryQuery,
  filterLibraryDocuments
};
