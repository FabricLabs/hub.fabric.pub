'use strict';

const assert = require('assert');
const { createHubDelegationClient, listDelegationRequests } = require('../functions/hubDelegationClient');

function fakeFetch (log, reply = { ok: true, requests: [{ hash: 'h' }] }, status = 200) {
  return async (url, init) => {
    log.push({ url, init });
    return { ok: status < 400, status, json: async () => reply };
  };
}

describe('hubDelegationClient', function () {
  it('uses base URL, path, token, and the injected fetch', async function () {
    const log = [];
    const client = createHubDelegationClient({
      baseUrl: 'https://app.example/',
      basePath: '/services/star-citizen/delegation',
      authToken: 'tok',
      fetchImpl: fakeFetch(log)
    });
    assert.deepStrictEqual(await client.listDelegationRequests(), [{ hash: 'h' }]);
    await client.answerDelegationRequest('a/b', 'sign');
    await client.request('POST', '/invitations', { hub: 'x' });
    assert.strictEqual(log[0].url, 'https://app.example/services/star-citizen/delegation/requests');
    assert.strictEqual(log[0].init.headers.Authorization, 'Bearer tok');
    assert.strictEqual(log[1].url, 'https://app.example/services/star-citizen/delegation/requests/a%2Fb/sign');
    assert.strictEqual(log[2].init.body, JSON.stringify({ hub: 'x' }));
  });

  it('cookie sessions may omit the token; admin calls may not', async function () {
    const log = [];
    await createHubDelegationClient({ requireAuth: false, fetchImpl: fakeFetch(log) }).getLinkedSigners();
    assert.strictEqual(log[0].init.headers.Authorization, undefined);
    await assert.rejects(() => listDelegationRequests(''), /admin token required/);
    await assert.rejects(() => createHubDelegationClient({ authToken: 't', fetchImpl: fakeFetch([]) }).answerDelegationRequest('h', 'x'), /sign or decline/);
  });

  it('throws with status on errors', async function () {
    const client = createHubDelegationClient({ authToken: 't', fetchImpl: fakeFetch([], { error: 'nope' }, 403) });
    await assert.rejects(() => client.getSignerRules(), (e) => e.status === 403 && /nope/.test(e.message));
  });
});
