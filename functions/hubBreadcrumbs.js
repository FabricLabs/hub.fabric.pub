'use strict';

/**
 * Breadcrumb trail for a Hub UI location.
 *
 * Pure: takes a pathname (and optional query string) plus a label table and
 * returns `[{ label, to }]` from Home down to the current page. The last
 * crumb is the current page and has `to: null`. Home (`/`) returns `[]`, so
 * the breadcrumb panel stays hidden there.
 *
 * Top-level menu sections (Peers, Documents, Contracts, Settings, and the
 * More menu pages) are the second crumb; paths under them add one crumb per
 * segment. Record ids are shortened for display.
 *
 * @module functions/hubBreadcrumbs
 */

/** Paths whose first crumb is Bitcoin rather than their own segment. */
const BITCOIN_ROOT = '/services/bitcoin';

/**
 * Crumbs that only group pages and have no page of their own: link them to
 * the page that lists them, or (null) leave them as plain text.
 */
const GROUP_TARGETS = Object.freeze({
  '/services/bitcoin/channels': '/services/bitcoin/lightning',
  '/settings/admin/peers': '/peers',
  '/collections': null
});

/** `/collections/:kind` has no page either. */
const UNLINKED = [/^\/collections\/[^/]+$/];

/**
 * Shorten a long id (hash, pubkey, txid) for a crumb.
 * @param {string} value
 * @returns {string}
 */
function shortId (value) {
  const text = String(value || '');
  if (text.length <= 18) return text;
  return `${text.slice(0, 8)}…${text.slice(-6)}`;
}

function decode (segment) {
  try {
    return decodeURIComponent(segment);
  } catch (e) {
    return segment;
  }
}

/**
 * Title-case a path segment that has no label (`beacon-federation` → `Beacon federation`).
 * @param {string} segment
 * @returns {string}
 */
function humanize (segment) {
  const text = decode(segment).replace(/[-_]+/g, ' ').trim();
  if (!text) return '';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function readQuery (search, name) {
  const text = String(search || '').replace(/^\?/, '');
  if (!text) return '';
  for (const part of text.split('&')) {
    const [k, v = ''] = part.split('=');
    if (decode(k) === name) return decode(v.replace(/\+/g, ' '));
  }
  return '';
}

/**
 * @param {string} pathname
 * @param {object} [options]
 * @param {string} [options.search] - query string (`?view=storage`), used for Contracts sections
 * @param {object} options.labels - label table (see `locales/en/shell.js` `breadcrumbs`)
 * @returns {Array<{label: string, to: (string|null)}>}
 */
function hubBreadcrumbs (pathname, options = {}) {
  const labels = options.labels || {};
  const sections = labels.sections || {};
  const segmentLabels = labels.segments || {};
  const raw = String(pathname || '/').split('?')[0].split('#')[0];
  const path = raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
  if (!path || path === '/') return [];

  const parts = path.split('/').filter(Boolean);
  const crumbs = [{ label: labels.home || 'Home', to: '/' }];
  const push = (label, to) => { if (label) crumbs.push({ label, to }); };

  let start = 0;
  let base = '';
  if (path === BITCOIN_ROOT || path.startsWith(`${BITCOIN_ROOT}/`)) {
    push(sections.bitcoin || 'Bitcoin', BITCOIN_ROOT);
    start = 2;
    base = BITCOIN_ROOT;
  } else if (parts[0] === 'services' && parts.length > 1) {
    // Other services (`/services/coinjoin`, `/services/sidechain`) are their own section.
    start = 1;
    base = '/services';
  }

  for (let i = start; i < parts.length; i++) {
    const seg = parts[i];
    const href = `${base}/${parts.slice(start, i + 1).join('/')}`;
    let label;
    if (i === start && sections[seg]) {
      label = sections[seg];
    } else if (segmentLabels[seg]) {
      label = segmentLabels[seg];
    } else if (i > start) {
      // A record under a known collection: `/peers/:id`, `/documents/:id`, `/blocks/:hash`.
      label = shortId(decode(seg));
    } else {
      label = humanize(seg);
    }
    push(label, href);
  }

  // Contracts sections live in `?view=` rather than the path.
  if (path === '/contracts') {
    const view = readQuery(options.search, 'view');
    const viewLabels = labels.contractViews || {};
    const viewLabel = view && view !== 'overview' ? (viewLabels[view] || humanize(view)) : '';
    if (viewLabel) push(viewLabel, `/contracts?view=${encodeURIComponent(view)}`);
  }

  for (const c of crumbs) {
    if (!c.to) continue;
    if (Object.prototype.hasOwnProperty.call(GROUP_TARGETS, c.to)) c.to = GROUP_TARGETS[c.to];
    else if (UNLINKED.some((re) => re.test(c.to))) c.to = null;
  }

  crumbs[crumbs.length - 1].to = null;
  return crumbs;
}

module.exports = {
  hubBreadcrumbs,
  shortId,
  humanize
};
