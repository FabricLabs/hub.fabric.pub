'use strict';

/**
 * Document library (catalog) filters for `DocumentList`. A thin view over
 * `functions/documentSearch`, the shared definition of document search,
 * kept for its option list and call shape.
 */

const { documentMatchesCriteria } = require('./documentSearch');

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
  return documentMatchesCriteria(doc, { status: filter || LIBRARY_FILTER_ALL });
}

/**
 * Every keyword must appear (name, id, sha256, mime, type, peer, price).
 * @param {Object} doc
 * @param {string} query
 * @returns {boolean}
 */
function matchesLibraryQuery (doc, query) {
  return documentMatchesCriteria(doc, { query });
}

/**
 * Rows to show, in input order.
 * @param {Object[]} docs
 * @param {string} [filter='all']
 * @param {string} [query='']
 * @param {string} [type='all'] `DOCUMENT_TYPE_FILTERS` key
 * @returns {Object[]}
 */
function filterLibraryDocuments (docs, filter, query, type) {
  const list = Array.isArray(docs) ? docs : [];
  const criteria = { status: filter || LIBRARY_FILTER_ALL, query, type: type || 'all' };
  return list.filter((d) => documentMatchesCriteria(d, criteria));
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
