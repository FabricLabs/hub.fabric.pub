'use strict';

const assert = require('assert');
const crypto = require('crypto');
const Hub = require('../services/hub');
const hubSealedDocument = require('../functions/hubSealedDocument');

function fakeRes () {
  const res = { statusCode: null, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

function setupHub ({ configured, admin = false, checks = [{ id: 'bitcoin', ok: true }] } = {}) {
  const hub = Object.create(Hub.prototype);
  let collected = 0;
  hub.http = { jsonOrShell: (req, res, fn) => fn() };
  hub.setup = {
    getSetupStatus: () => ({ configured, needsSetup: !configured }),
    verifyAdminToken: (token) => admin && token === 'admin'
  };
  hub._extractOptionalAdminTokenFromRequest = (req) => {
    const auth = String((req.headers && req.headers.authorization) || '');
    return auth.startsWith('Bearer ') ? auth.slice(7) : null;
  };
  hub.collectSystemChecks = async () => { collected++; return checks; };
  return { hub, collected: () => collected };
}

describe('Hub setup checks access', function () {
  it('answers this Hub\'s own page before setup, and refuses a cross-origin read', async function () {
    const { hub } = setupHub({ configured: false });
    const ok = fakeRes();
    await hub._handleSetupChecksRequest({ headers: { host: '127.0.0.1:8080' } }, ok);
    assert.strictEqual(ok.statusCode, 200);
    assert.deepStrictEqual(ok.body.checks, [{ id: 'bitcoin', ok: true }]);

    const cross = fakeRes();
    await hub._handleSetupChecksRequest({ headers: { host: '127.0.0.1:8080', origin: 'https://evil.example' } }, cross);
    assert.strictEqual(cross.statusCode, 403);
  });

  it('needs the admin token once the Hub is set up', async function () {
    const { hub } = setupHub({ configured: true, admin: true });
    const anon = fakeRes();
    await hub._handleSetupChecksRequest({ headers: { host: '127.0.0.1:8080' } }, anon);
    assert.strictEqual(anon.statusCode, 403);
    assert.strictEqual(anon.body.checks, undefined);

    const admin = fakeRes();
    await hub._handleSetupChecksRequest({ headers: { host: '127.0.0.1:8080', authorization: 'Bearer admin' } }, admin);
    assert.strictEqual(admin.statusCode, 200);
  });

  it('reuses a fresh result instead of dialing every service again', async function () {
    const { hub, collected } = setupHub({ configured: false });
    for (let i = 0; i < 5; i++) await hub._handleSetupChecksRequest({ headers: {} }, fakeRes());
    assert.strictEqual(collected(), 1);
  });
});

describe('Sealed document key paths', function () {
  it('refuses ids that could name another file', async function () {
    for (const bad of ['', '../x', 'a/b', 'a.b', 'doc\u0000', 'x'.repeat(129)]) {
      assert.throws(() => hubSealedDocument.keysPath(bad), /safe document id/, JSON.stringify(bad));
      assert.strictEqual(hubSealedDocument.readKeys({ readFile: () => assert.fail('read') }, bad), null);
      await assert.rejects(hubSealedDocument.writeKeys({ publish: () => assert.fail('write') }, bad, {}), /safe document id/);
    }
    assert.strictEqual(hubSealedDocument.keysPath('doc_1-A'), 'documents/doc_1-A.sealed');
  });
});

describe('Bought documents', function () {
  it('keep a document this Hub already holds instead of replacing it', async function () {
    const hub = Object.create(Hub.prototype);
    const buffer = Buffer.from('a document this Hub already sells');
    const sha = crypto.createHash('sha256').update(buffer).digest('hex');
    const held = { id: sha, sha256: sha, name: 'mine', published: true, purchasePriceSats: 5000 };
    hub._state = { documents: { [sha]: held } };
    hub._validateDocumentSize = () => null;
    hub._readDocumentFile = (id) => (id === sha ? { contentBase64: 'sealed', encryption: { perBlob: true } } : null);
    hub.fs = { publish: () => assert.fail('must not overwrite the held file') };
    hub.commit = () => assert.fail('nothing changes');
    const out = await hub._storeBoughtDocument({ documentId: 'theirs', buffer });
    assert.strictEqual(out, held);
    assert.strictEqual(hub._state.documents[sha].published, true);
  });
});
