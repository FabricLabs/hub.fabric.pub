'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Key = require('@fabric/core/types/key');
const { rootKeyPath, readHubRootKey, loadOrCreateHubRootKey } = require('../functions/hubRootKey');

describe('hubRootKey', function () {
  let dir;
  beforeEach(function () {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-root-key-'));
  });
  afterEach(function () {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Reversible stand-in for safeStorage.
  const sealing = {
    seal: (value) => Buffer.from(String(value), 'utf8').map((b) => b ^ 0x5a),
    unseal: (buffer) => Buffer.from(buffer).map((b) => b ^ 0x5a).toString('utf8')
  };

  it('creates the key once (0600) and returns the same key afterwards', async function () {
    const filePath = rootKeyPath(path.join(dir, 'stores', 'hub'));
    const first = await loadOrCreateHubRootKey({ filePath });
    assert.strictEqual(first.created, true);
    assert.strictEqual(first.sealed, false);
    assert.strictEqual(new Key({ xprv: first.xprv }).xprv, first.xprv);
    assert.strictEqual(fs.statSync(filePath).mode & 0o777, 0o600);

    const second = await loadOrCreateHubRootKey({ filePath });
    assert.strictEqual(second.created, false);
    assert.strictEqual(second.xprv, first.xprv);
    assert.deepStrictEqual(fs.readdirSync(path.dirname(filePath)), ['ROOT_KEY']);
  });

  it('seals the key when given a sealer and never writes it in the clear', async function () {
    const filePath = rootKeyPath(dir);
    const first = await loadOrCreateHubRootKey({ filePath, ...sealing });
    assert.strictEqual(first.sealed, true);
    const raw = fs.readFileSync(filePath, 'utf8');
    assert.ok(!raw.includes(first.xprv));
    assert.ok(!JSON.parse(raw).xprv);
    assert.strictEqual((await loadOrCreateHubRootKey({ filePath, ...sealing })).xprv, first.xprv);
  });

  it('accepts async seal/unseal and rewrites after shouldReEncrypt', async function () {
    const filePath = rootKeyPath(dir);
    let generation = 1;
    const asyncSealing = {
      seal: async (value) => Buffer.concat([Buffer.from([generation]), Buffer.from(String(value), 'utf8').map((b) => b ^ 0x5a)]),
      unseal: async (buffer) => {
        const buf = Buffer.from(buffer);
        return {
          result: Buffer.from(buf.subarray(1)).map((b) => b ^ 0x5a).toString('utf8'),
          shouldReEncrypt: buf[0] !== generation
        };
      }
    };
    const first = await loadOrCreateHubRootKey({ filePath, ...asyncSealing });
    const before = JSON.parse(fs.readFileSync(filePath, 'utf8')).ciphertext;
    generation = 2;
    assert.strictEqual((await loadOrCreateHubRootKey({ filePath, ...asyncSealing })).xprv, first.xprv);
    const after = JSON.parse(fs.readFileSync(filePath, 'utf8')).ciphertext;
    assert.notStrictEqual(after, before);
    assert.strictEqual(Buffer.from(after, 'base64')[0], 2);
  });

  it('refuses a sealed key it cannot unseal instead of replacing it', async function () {
    const filePath = rootKeyPath(dir);
    await loadOrCreateHubRootKey({ filePath, ...sealing });
    const before = fs.readFileSync(filePath, 'utf8');
    await assert.rejects(() => loadOrCreateHubRootKey({ filePath }), /sealed with the desktop app/);
    await assert.rejects(() => loadOrCreateHubRootKey({ filePath, unseal: () => { throw new Error('keychain locked'); } }), /will not replace it/);
    assert.strictEqual(fs.readFileSync(filePath, 'utf8'), before);
  });

  it('refuses a damaged key file instead of replacing it', async function () {
    const filePath = rootKeyPath(dir);
    fs.writeFileSync(filePath, 'not json');
    await assert.rejects(() => loadOrCreateHubRootKey({ filePath }), /not a Hub root key file/);
    fs.writeFileSync(filePath, JSON.stringify({ type: 'FabricHubRootKey', version: 1, sealed: false, xprv: 'xprv-nope' }));
    await assert.rejects(() => readHubRootKey(filePath), /does not hold an extended private key/);
    assert.strictEqual(await readHubRootKey(rootKeyPath(path.join(dir, 'missing'))), null);
  });
});
