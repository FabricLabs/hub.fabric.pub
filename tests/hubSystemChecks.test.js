'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const {
  systemChecksFromBinariesStatus,
  collectHubSystemChecks,
  fabricSystemCheck,
  setupBlockedBySystemChecks
} = require('../functions/hubSystemChecks');

describe('hub system checks', function () {
  it('requires Bitcoin and marks it missing when it is not installed', function () {
    const checks = systemChecksFromBinariesStatus({
      bitcoin: { installed: false, version: '29.4' },
      lightning: { supported: true, installed: true, version: '26.06.6' }
    });
    const bitcoin = checks.find((row) => row.id === 'bitcoin');
    assert.strictEqual(bitcoin.required, true);
    assert.strictEqual(bitcoin.ok, false);
    assert.match(bitcoin.detail, /not installed/);
  });

  it('does not fail Lightning when this platform cannot run it', function () {
    const checks = systemChecksFromBinariesStatus({
      bitcoin: { installed: true, version: '29.4' },
      lightning: { supported: false, installed: false, reason: 'No official build for this system' }
    });
    const lightning = checks.find((row) => row.id === 'lightning');
    assert.strictEqual(lightning.required, false);
    assert.strictEqual(lightning.ok, true);
    assert.strictEqual(lightning.detail, 'No official build for this system');
  });

  it('requires Lightning when the platform supports it and it is missing', function () {
    const checks = systemChecksFromBinariesStatus({
      bitcoin: { installed: true, version: '29.4' },
      lightning: { supported: true, installed: false, version: '26.06.6' }
    });
    const lightning = checks.find((row) => row.id === 'lightning');
    assert.strictEqual(lightning.required, true);
    assert.strictEqual(lightning.ok, false);
  });

  it('lists Tor as optional and does not block setup when it is missing', function () {
    const checks = systemChecksFromBinariesStatus({
      bitcoin: { installed: true, version: '29.4' },
      lightning: { supported: false, installed: false, reason: 'Not used on this system' }
    }, false);
    const tor = checks.find((row) => row.id === 'tor');
    assert.strictEqual(tor.required, false);
    assert.strictEqual(tor.ok, false);
    assert.match(tor.detail, /Optional/);
    assert.strictEqual(setupBlockedBySystemChecks(checks, { binaries: false }), null);
  });

  it('lets setup continue when missing binaries will be downloaded', function () {
    const checks = systemChecksFromBinariesStatus({
      bitcoin: { installed: false },
      lightning: { supported: true, installed: false }
    });
    assert.strictEqual(setupBlockedBySystemChecks(checks, {}), null);
  });

  it('stops setup when binaries will not be downloaded and Bitcoin is missing', function () {
    const checks = systemChecksFromBinariesStatus({
      bitcoin: { installed: false },
      lightning: { supported: false, installed: false, reason: 'Not used on this system' }
    });
    const message = setupBlockedBySystemChecks(checks, { binaries: false });
    assert.match(message, /Bitcoin Core/);
  });

  it('accepts an external bitcoind without a local binary', function () {
    const checks = systemChecksFromBinariesStatus({
      bitcoin: { installed: false },
      lightning: { supported: true, installed: false }
    });
    assert.strictEqual(setupBlockedBySystemChecks(checks, { 'bitcoin-rpc': 'http://127.0.0.1:8332' }), null);
  });

  it('stops when Lightning was requested and will not be downloaded', function () {
    const checks = systemChecksFromBinariesStatus({
      bitcoin: { installed: true, version: '29.4' },
      lightning: { supported: true, installed: false }
    }, false);
    const message = setupBlockedBySystemChecks(checks, {
      binaries: false,
      'bitcoin-rpc': 'http://127.0.0.1:8332',
      lightning: true
    });
    assert.match(message, /Core Lightning/);
  });

  it('reports Fabric from a sealed wallet and does not include the path', function () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-fabric-check-'));
    const walletPath = path.join(dir, 'wallet.json');
    fs.writeFileSync(walletPath, JSON.stringify({
      passwordProtected: true,
      format: 'aes-256-gcm-pbkdf2-sha256',
      ciphertext: 'not-a-key'
    }));
    const row = fabricSystemCheck({ walletPath });
    assert.strictEqual(row.id, 'fabric');
    assert.strictEqual(row.ok, true);
    assert.strictEqual(row.detail, 'Configured (sealed)');
    assert.ok(!JSON.stringify(row).includes(dir));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('records connection attempts before setup and still allows a stopped Bitcoin node', async function () {
    const checks = await collectHubSystemChecks({
      bitcoin: { installed: true, version: '29.4' },
      lightning: { supported: true, installed: true, version: '26.06.6' }
    }, {
      torInstalled: false,
      timeoutMs: 20,
      probeTcp: async (host, port) => port === 8332,
      fabric: { walletPath: path.join(os.tmpdir(), 'hub-no-such-wallet.json') }
    });
    const bitcoin = checks.find((row) => row.id === 'bitcoin');
    const lightning = checks.find((row) => row.id === 'lightning');
    const tor = checks.find((row) => row.id === 'tor');
    const fabric = checks.find((row) => row.id === 'fabric');
    assert.strictEqual(bitcoin.ok, true);
    assert.strictEqual(bitcoin.detail, 'Installed. Connected');
    assert.strictEqual(lightning.detail, 'Installed. Not accepting connections');
    assert.strictEqual(tor.ok, false);
    assert.strictEqual(tor.required, false);
    assert.strictEqual(fabric.ok, false);
    assert.match(fabric.detail, /fabric setup/);
    assert.strictEqual(setupBlockedBySystemChecks(checks, { binaries: false, 'bitcoin-rpc': 'http://127.0.0.1:8332' }), null);
  });
});
