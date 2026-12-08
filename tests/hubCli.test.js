'use strict';

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const Key = require('@fabric/core/types/key');
const SetupService = require('../libs/hub-operator/setupService');
const { resolveHubRuntimeSettings } = require('../functions/hubRuntimeSettings');
const { collectSetupAnswers, describeSetup, loadFabricHomeEnv, parseCli, resolveDataDir } = require('../scripts/cli');

const CLI = path.join(__dirname, '..', 'scripts', 'cli.js');
const OPERATOR_ENV = ['FABRIC_XPRV', 'FABRIC_SEED', 'FABRIC_MNEMONIC', 'FABRIC_PASSWORD', 'FABRIC_HUB_USER_DATA', 'FABRIC_HUB_HOME', 'FABRIC_HUB_ADMIN_TOKEN', 'FABRIC_HUB_ADMIN_TOKEN_FILE'];

describe('hub CLI', function () {
  this.timeout(60000);
  let tmp;
  let env;

  function hub (...args) {
    const result = spawnSync(process.execPath, [CLI, ...args], { env, cwd: tmp, encoding: 'utf8' });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  function hubJson (...args) {
    const result = hub(...args, '--json');
    assert.strictEqual(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }

  beforeEach(function () {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-cli-'));
    fs.mkdirSync(path.join(tmp, 'home'));
    env = { ...process.env, HOME: path.join(tmp, 'home'), FABRIC_HUB_PORT: '1', NODE_ENV: 'test' };
    for (const name of OPERATOR_ENV) delete env[name];
    for (const name of Object.keys(env)) if (name.startsWith('FABRIC_TOR')) delete env[name];
  });

  afterEach(function () {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('parses commands and finds the data directory', function () {
    const { command, args, flags } = parseCli(['tor', 'enable', '--control', '9151', '--no-advertise']);
    assert.strictEqual(command, 'tor');
    assert.deepStrictEqual(args, ['enable']);
    assert.strictEqual(flags.control, '9151');
    assert.strictEqual(flags.advertise, false);
    assert.strictEqual(resolveDataDir({ data: 'x' }, {}, '/w'), path.resolve('/w', 'x'));
    assert.strictEqual(resolveDataDir({}, { FABRIC_HUB_HOME: '/h' }, '/w'), '/h');
    assert.strictEqual(resolveDataDir({}, { HOME: '/home/a' }, tmp), path.join('/home/a', '.fabric', 'hub'));
    fs.mkdirSync(path.join(tmp, 'stores', 'hub'), { recursive: true });
    assert.strictEqual(resolveDataDir({}, { HOME: '/home/a' }, tmp), tmp);
  });

  it('loads ~/.fabric/env only when the installed core exports the helper', function () {
    let calls = 0;
    loadFabricHomeEnv({ loadFabricHomeEnv () { calls += 1; } });
    assert.strictEqual(calls, 1);
    assert.doesNotThrow(() => loadFabricHomeEnv({}));
    assert.doesNotThrow(() => loadFabricHomeEnv(null));
  });

  it('sets up a Hub offline the way onboarding does', async function () {
    const data = path.join(tmp, 'data');
    const control = net.createServer();
    await new Promise((resolve) => control.listen(0, '127.0.0.1', resolve));
    const controlPort = control.address().port;
    let setup;
    try {
      setup = hubJson('setup', '--data', data, '--yes', '--name', 'CLI Hub', '--network', 'signet',
        '--bitcoin-rpc', 'http://user:pass@127.0.0.1:38332', '--tor', '--tor-control', `127.0.0.1:${controlPort}`, '--no-save-token');
    } finally {
      await new Promise((resolve) => control.close(resolve));
    }
    assert.strictEqual(setup.configured, true);
    assert.strictEqual(setup.running, false);
    assert.match(setup.onion, /^http:\/\/[a-z2-7]{56}\.onion$/);

    const state = JSON.parse(fs.readFileSync(path.join(data, 'stores', 'hub', 'STATE'), 'utf8'));
    assert.strictEqual(state.settings.IS_CONFIGURED, true);
    assert.strictEqual(state.settings.NODE_NAME, 'CLI Hub');
    assert.strictEqual(state.settings.BITCOIN_NETWORK, 'signet');
    assert.strictEqual(String(state.settings.BITCOIN_MANAGED), 'false');
    assert.strictEqual(String(state.settings.TOR_ENABLE), 'true');
    assert.strictEqual(state.settings.TOR_MODE, 'control');
    assert.strictEqual(state.settings.TOR_CONTROL_PORT, `127.0.0.1:${controlPort}`);
    assert.ok(state.collections && state.collections.messages, 'STATE carries the seeded collections');
    if (process.platform !== 'win32') {
      assert.strictEqual(fs.statSync(path.join(data, 'stores', 'hub', 'STATE')).mode & 0o777, 0o600);
    }

    const status = hubJson('status', '--data', data);
    assert.strictEqual(status.configured, true);
    assert.strictEqual(status.network, 'signet');
    assert.strictEqual(status.tor.mode, 'control');
    assert.strictEqual(`http://${status.tor.address}`, setup.onion);
    assert.strictEqual(status.tor.controlPassword, undefined);

    const identity = new Key({ public: status.identity });
    const verifier = new SetupService({ key: identity });
    assert.strictEqual(verifier.verifyAdminToken(setup.token), true);
    const minted = hubJson('token', '--data', data);
    assert.strictEqual(verifier.verifyAdminToken(minted.token), true);
    assert.strictEqual(verifier.verifyAdminToken(minted.token.slice(0, -4) + 'AAAA'), false);

    const again = hub('setup', '--data', data, '--yes', '--network', 'signet', '--bitcoin-rpc', 'http://127.0.0.1:38332');
    assert.notStrictEqual(again.status, 0);
    assert.match(again.stderr, /already set up/);
  });

  it('keeps a seed checkout listening unless --no-listen', function () {
    const onDir = path.join(tmp, 'seed-on');
    hubJson('setup', '--data', onDir, '--yes', '--name', 'Seed', '--preset', 'local-dev', '--network', 'regtest',
      '--bitcoin-rpc', 'http://127.0.0.1:18443', '--no-tor', '--no-save-token');
    const on = JSON.parse(fs.readFileSync(path.join(onDir, 'stores', 'hub', 'STATE'), 'utf8'));
    assert.strictEqual(String(on.settings.BITCOIN_LISTEN), 'true');

    const offDir = path.join(tmp, 'seed-off');
    const offRun = hub('setup', '--data', offDir, '--yes', '--no-listen', '--name', 'Seed', '--preset', 'local-dev',
      '--network', 'regtest', '--bitcoin-rpc', 'http://127.0.0.1:18443', '--no-tor', '--no-save-token');
    assert.strictEqual(offRun.status, 0, offRun.stderr);
    const off = JSON.parse(fs.readFileSync(path.join(offDir, 'stores', 'hub', 'STATE'), 'utf8'));
    assert.strictEqual(String(off.settings.BITCOIN_LISTEN), 'false');
    assert.match(offRun.stderr, /-listen=0/);
  });

  it('a -bind checkout does not persist BITCOIN_LISTEN=false unless --no-listen', async function () {
    const checkout = {
      listen: false,
      network: 'regtest',
      bitcoinExtraParams: ['-bind=0.0.0.0:18444', '-whitebind=127.0.0.1:18444', '-listenonion=0']
    };
    const ask = {
      interactive: false,
      text: async (_q, fallback) => fallback,
      yes: async (_q, fallback) => fallback,
      choose: async (_q, _choices, fallback) => fallback
    };
    const flags = {
      name: 'Seed',
      preset: 'local-dev',
      network: 'regtest',
      'bitcoin-rpc': 'http://127.0.0.1:18443',
      lightning: false,
      shared: false,
      tor: false,
      'save-token': false,
      binaries: false
    };
    const kept = await collectSetupAnswers(flags, ask, checkout);
    assert.strictEqual(kept.body.BITCOIN_LISTEN, true);
    const opted = await collectSetupAnswers(Object.assign({}, flags, { listen: false }), ask, checkout);
    assert.strictEqual(opted.body.BITCOIN_LISTEN, false);

    const summary = describeSetup(Object.assign({}, opted.body, {
      LIGHTNING_MANAGED: true,
      BITCOIN_DBCACHE: 450,
      BITCOIN_TXRELAY: false,
      BITCOIN_TXINDEX: true,
      BITCOIN_PRUNE: 0,
      BITCOIN_MAXCONNECTIONS: 16,
      BITCOIN_MAXUPLOADTARGET: 0
    }), {
      bitcoin: checkout,
      lightning: { stub: true }
    });
    assert.match(summary, /not listening/);
    assert.match(summary, /-listen=0/);
    assert.match(summary, /dropped:.*-bind=0\.0\.0\.0:18444/);
    assert.match(summary, /-whitebind=127\.0\.0\.1:18444/);
    assert.match(summary, /stub is on; lightningd will not be spawned/);
    assert.ok(!/bitcoind:.*-bind=/.test(summary));
    assert.ok(!/bitcoind:.*-whitebind=/.test(summary));
  });

  it('refuses control-mode Tor when nothing is listening and writes no setup', async function () {
    const data = path.join(tmp, 'tor-down');
    const control = net.createServer();
    await new Promise((resolve) => control.listen(0, '127.0.0.1', resolve));
    const port = control.address().port;
    await new Promise((resolve) => control.close(resolve));
    const result = hub('setup', '--data', data, '--yes', '--network', 'signet',
      '--bitcoin-rpc', 'http://127.0.0.1:38332', '--tor', '--tor-control', `127.0.0.1:${port}`, '--no-save-token');
    assert.notStrictEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(`Cannot reach Tor ControlPort 127\\.0\\.0\\.1:${port} \\(ECONNREFUSED\\)`));
    assert.strictEqual(fs.existsSync(path.join(data, 'stores', 'hub', 'STATE')), false);
  });

  it('turns Tor on and off for a stopped Hub', function () {
    const data = path.join(tmp, 'data');
    hubJson('setup', '--data', data, '--yes', '--network', 'signet', '--bitcoin-rpc', 'http://127.0.0.1:38332', '--no-tor', '--no-save-token');
    assert.strictEqual(hubJson('status', '--data', data).tor.enable, false);
    hubJson('tor', 'enable', '--data', data, '--control', '9151');
    const on = hubJson('status', '--data', data).tor;
    assert.strictEqual(on.enable, true);
    assert.strictEqual(on.mode, 'control');
    assert.strictEqual(on.controlPort, 9151);
    hubJson('tor', 'disable', '--data', data);
    assert.strictEqual(hubJson('status', '--data', data).tor.enable, false);
  });
});

describe('resolveHubRuntimeSettings', function () {
  it('overlays setup, Tor included, without touching the loaded settings', function () {
    const base = require('../settings/local');
    const baseBitcoin = JSON.stringify(base.bitcoin);
    const baseTor = JSON.stringify(base.tor);
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-runtime-'));
    try {
      const { settings } = resolveHubRuntimeSettings({
        env: {},
        userDataRoot,
        log: () => {},
        setup: {
          IS_CONFIGURED: true,
          BITCOIN_NETWORK: 'signet',
          BITCOIN_MANAGED: 'false',
          BITCOIN_HOST: '10.0.0.2',
          TOR_ENABLE: 'true',
          TOR_MODE: 'control',
          TOR_CONTROL_PORT: '127.0.0.1:9151'
        }
      });
      assert.strictEqual(settings.bitcoin.network, 'signet');
      assert.strictEqual(settings.bitcoin.managed, false);
      assert.strictEqual(settings.bitcoin.host, '10.0.0.2');
      assert.strictEqual(settings.bitcoin.rpcport, 38332);
      assert.strictEqual(settings.tor.enable, true);
      assert.strictEqual(settings.tor.mode, 'control');
      assert.strictEqual(settings.tor.controlPort, 9151);
      assert.strictEqual(JSON.stringify(base.bitcoin), baseBitcoin);
      assert.strictEqual(JSON.stringify(base.tor), baseTor);
    } finally {
      fs.rmSync(userDataRoot, { recursive: true, force: true });
    }
  });
});
