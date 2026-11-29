'use strict';

const assert = require('assert');
const Key = require('@fabric/core/types/key');
const Token = require('@fabric/core/types/token');
const SetupService = require('../services/setup');

describe('SetupService.verifyAdminToken', function () {
  it('accepts OP_IDENTITY / admin and rejects other signed capabilities', function () {
    const key = new Key();
    const setup = new SetupService({ key });
    const admin = new Token({
      capability: 'OP_IDENTITY',
      issuer: key,
      subject: 'admin'
    }).toSignedString();
    const other = new Token({
      capability: 'OP_0',
      issuer: key,
      subject: 'admin'
    }).toSignedString();
    const wrongSubject = new Token({
      capability: 'OP_IDENTITY',
      issuer: key,
      subject: 'peer'
    }).toSignedString();
    assert.strictEqual(setup.verifyAdminToken(admin), true);
    assert.strictEqual(setup.verifyAdminToken(other), false);
    assert.strictEqual(setup.verifyAdminToken(wrongSubject), false);
    assert.strictEqual(setup.verifyAdminToken('not-a-token'), false);
  });

  it('signs the admin token at startup and setup returns that same token', async function () {
    const key = new Key();
    const setup = new SetupService({ key });
    const issued = setup.issueStartupAdminToken();
    assert.ok(issued && issued.token);
    assert.strictEqual(setup.getSetupStatus().configured, false);
    assert.strictEqual(setup.verifyAdminToken(issued.token), true);
    assert.strictEqual(setup.issueStartupAdminToken().token, issued.token);

    const saved = await setup.createAdminToken({ NODE_NAME: 'Startup Hub' });
    assert.strictEqual(saved.configured, true);
    assert.strictEqual(saved.token, issued.token);
    assert.strictEqual(setup.verifyAdminToken(saved.token), true);
    assert.strictEqual(setup._startupAdminToken, null);
  });

  it('redacts BITCOIN_PASSWORD unless the caller is admin', function () {
    const setup = new SetupService({});
    const listed = setup.redactSettingsForHttp({
      NODE_NAME: 'Hub',
      BITCOIN_PASSWORD: 'rpc-secret'
    }, false);
    assert.strictEqual(listed.NODE_NAME, 'Hub');
    assert.strictEqual(listed.BITCOIN_PASSWORD, '');
    assert.strictEqual(setup.redactSettingValue('BITCOIN_PASSWORD', 'rpc-secret', true), 'rpc-secret');
  });
});
