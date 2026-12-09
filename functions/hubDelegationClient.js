'use strict';

/**
 * @fileoverview Browser client for the Hub operator's delegation routes
 * (`functions/fabricDelegateHub.js`): requests waiting on the operator,
 * signer rules, recent decisions, linked signers. Every call needs the admin token.
 */

const BASE = '/services/delegation';

/**
 * Delegation client with injectable transport, shared by Hub and applications
 * that mount the same routes under another path (GoonCitizen
 * `/services/star-citizen/delegation`).
 * @param {Object} [opts]
 * @param {string} [opts.baseUrl] Origin; '' = same origin.
 * @param {string} [opts.basePath] Route prefix (default `/services/delegation`).
 * @param {string} [opts.authToken] Bearer token (admin token, or a native client's token).
 * @param {Function} [opts.getAuthToken] Called per request instead of `authToken`.
 * @param {boolean} [opts.requireAuth] Refuse calls without a token (default true; false for cookie sessions).
 * @param {Function} [opts.fetchImpl] `fetch` (default global).
 * @returns {Object} `request` plus the route methods below, without the token argument.
 */
function createHubDelegationClient (opts = {}) {
  const baseUrl = String(opts.baseUrl || '').replace(/\/$/, '');
  const basePath = opts.basePath || BASE;
  const requireAuth = opts.requireAuth !== false;

  async function request (method, path, body) {
    const fetchImpl = opts.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable');
    const raw = typeof opts.getAuthToken === 'function' ? opts.getAuthToken() : opts.authToken;
    const token = String(raw || '').trim();
    if (!token && requireAuth) throw new Error('admin token required');
    const res = await fetchImpl(`${baseUrl}${basePath}${path}`, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: Object.assign(
        { Accept: 'application/json' },
        token ? { Authorization: `Bearer ${token}` } : {},
        body !== undefined ? { 'Content-Type': 'application/json' } : {}
      ),
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.ok === false) {
      throw Object.assign(new Error(json.error || `HTTP ${res.status}`), { status: res.status, body: json });
    }
    return json;
  }

  const enc = encodeURIComponent;
  return {
    request,
    listDelegationRequests: async () => (await request('GET', '/requests')).requests || [],
    answerDelegationRequest: async (hash, action) => {
      if (action !== 'sign' && action !== 'decline') throw new Error('sign or decline');
      return request('POST', `/requests/${enc(hash)}/${action}`, {});
    },
    getSignerRules: () => request('GET', '/rules'),
    putSignerRules: (rules) => request('PUT', '/rules', { rules }),
    listSignerDecisions: async (limit = 50) => (await request('GET', `/decisions?limit=${Number(limit) || 50}`)).decisions || [],
    getLinkedSigners: () => request('GET', '/signers'),
    revokeSignerGrant: (hash) => request('POST', `/grants/${enc(hash)}/revoke`, {})
  };
}

/** @private */
function call (adminToken, method, path, body) {
  return createHubDelegationClient({ authToken: adminToken }).request(method, path, body);
}

/**
 * Requests from linked signers waiting on the operator.
 * @param {string} adminToken
 * @returns {Promise<Array<Object>>}
 */
async function listDelegationRequests (adminToken) {
  return (await call(adminToken, 'GET', '/requests')).requests || [];
}

/**
 * Sign or decline a waiting request.
 * @param {string} adminToken
 * @param {string} hash Request frame hash.
 * @param {string} action `sign` or `decline`.
 * @returns {Promise<Object>}
 */
async function answerDelegationRequest (adminToken, hash, action) {
  if (action !== 'sign' && action !== 'decline') throw new Error('sign or decline');
  return call(adminToken, 'POST', `/requests/${encodeURIComponent(hash)}/${action}`, {});
}

/**
 * Signer rules: `{ rules, valid, invalid }`.
 * @param {string} adminToken
 * @returns {Promise<Object>}
 */
async function getSignerRules (adminToken) {
  return call(adminToken, 'GET', '/rules');
}

/**
 * Replace the signer rules.
 * @param {string} adminToken
 * @param {Array<Object>} rules
 * @returns {Promise<Object>} `{ rules, valid, invalid }`
 */
async function putSignerRules (adminToken, rules) {
  return call(adminToken, 'PUT', '/rules', { rules });
}

/**
 * Recent decisions, newest first.
 * @param {string} adminToken
 * @param {number} [limit]
 * @returns {Promise<Array<Object>>}
 */
async function listSignerDecisions (adminToken, limit = 50) {
  return (await call(adminToken, 'GET', `/decisions?limit=${Number(limit) || 50}`)).decisions || [];
}

/**
 * Linked signers: pairings and grants both ways.
 * @param {string} adminToken
 * @returns {Promise<Object>}
 */
async function getLinkedSigners (adminToken) {
  return call(adminToken, 'GET', '/signers');
}

/**
 * Revoke a grant this Hub gave.
 * @param {string} adminToken
 * @param {string} hash
 * @returns {Promise<Object>}
 */
async function revokeSignerGrant (adminToken, hash) {
  return call(adminToken, 'POST', `/grants/${encodeURIComponent(hash)}/revoke`, {});
}

module.exports = {
  createHubDelegationClient,
  listDelegationRequests,
  answerDelegationRequest,
  getSignerRules,
  putSignerRules,
  listSignerDecisions,
  getLinkedSigners,
  revokeSignerGrant
};
