'use strict';

const assert = require('assert');
const {
  BITCOIN_LISTEN_BIND_ERROR,
  HUB_BITCOIN_PRESETS,
  HUB_SETUP_APPLY_MIN_MS,
  applyBitcoinSetupToSettings,
  applyHubBitcoinRuntimeFromSetup,
  assertLegalBitcoinArgv,
  bitcoinExtraParamsForSpawn,
  buildHubSetupInitialConfig,
  initialBitcoinListen,
  parseBitcoinSetupFromBody,
  parsePruneMib,
  publicBitcoinSetupHint
} = require('../functions/hubBitcoinSetup');

describe('hubBitcoinSetup', function () {
  it('exposes a 2.5s minimum apply spinner', function () {
    assert.strictEqual(HUB_SETUP_APPLY_MIN_MS, 2500);
  });

  it('clamps invalid prune targets to Core’s 550 MiB minimum', function () {
    assert.strictEqual(parsePruneMib(0, 0), 0);
    assert.strictEqual(parsePruneMib(100, 0), 550);
    assert.strictEqual(parsePruneMib(5500, 0), 5500);
  });

  it('local-dev preset is Lopp-style regtest: no listen, txindex, no prune, no txrelay', function () {
    const parsed = parseBitcoinSetupFromBody({ BITCOIN_PRESET: 'local-dev' });
    assert.strictEqual(parsed.network, 'regtest');
    assert.strictEqual(parsed.listen, false);
    assert.strictEqual(parsed.txindex, true);
    assert.strictEqual(parsed.txrelay, false);
    assert.strictEqual(parsed.prune, 0);
    const settings = { bitcoin: {} };
    applyBitcoinSetupToSettings(settings, parsed);
    assert.strictEqual(settings.bitcoin.constraints.storage.size, 0);
    assert.strictEqual(settings.bitcoin.txrelay, false);
    assert.ok(settings.bitcoin.bitcoinExtraParams.includes('-blocksonly=1'));
    assert.ok(settings.bitcoin.bitcoinExtraParams.includes('-walletbroadcast=1'));
    assert.ok(settings.bitcoin.bitcoinExtraParams.includes('-dbcache=450'));
    assert.ok(settings.bitcoin.bitcoinExtraParams.includes('-dnsseed=0'));
  });

  it('keeps constructor bitcoinExtraParams across first-time setup apply', function () {
    const parsed = parseBitcoinSetupFromBody({ BITCOIN_PRESET: 'local-dev' });
    const settings = {
      bitcoin: {
        bitcoinExtraParams: ['-dnsseed=0', '-maxtxfee=10', '-incrementalrelayfee=0']
      }
    };
    applyBitcoinSetupToSettings(settings, parsed);
    assert.ok(settings.bitcoin.bitcoinExtraParams.includes('-maxtxfee=10'));
    assert.ok(settings.bitcoin.bitcoinExtraParams.includes('-incrementalrelayfee=0'));
    assert.ok(settings.bitcoin.bitcoinExtraParams.includes('-blocksonly=1'));
  });

  it('omits -blocksonly when transaction relay is on', function () {
    const parsed = parseBitcoinSetupFromBody({
      BITCOIN_PRESET: 'local-dev',
      BITCOIN_TXRELAY: true
    });
    assert.strictEqual(parsed.txrelay, true);
    const settings = { bitcoin: {} };
    applyBitcoinSetupToSettings(settings, parsed);
    assert.strictEqual(settings.bitcoin.txrelay, true);
    assert.ok(!settings.bitcoin.bitcoinExtraParams.includes('-blocksonly=1'));
    assert.ok(!settings.bitcoin.bitcoinExtraParams.includes('-walletbroadcast=1'));
  });

  it('forces full/txindex and txrelay when Lightning is enabled', function () {
    const parsed = parseBitcoinSetupFromBody({
      BITCOIN_PRESET: 'pruned',
      BITCOIN_PRUNE: 5500,
      LIGHTNING_MANAGED: true
    });
    assert.strictEqual(parsed.prune, 0);
    assert.strictEqual(parsed.txindex, true);
    assert.strictEqual(parsed.txrelay, true);
    const settings = { bitcoin: {} };
    applyBitcoinSetupToSettings(settings, parsed);
    assert.ok(!settings.bitcoin.bitcoinExtraParams.includes('-blocksonly=1'));
  });

  it('does not overlay Lopp knobs onto pre-knob STATE maps', function () {
    const settings = { bitcoin: { network: 'mainnet', listen: true, managed: true } };
    applyHubBitcoinRuntimeFromSetup(settings, {
      BITCOIN_NETWORK: 'mainnet',
      BITCOIN_MANAGED: true
    });
    assert.strictEqual(settings.bitcoin.network, 'mainnet');
    assert.strictEqual(settings.bitcoin.listen, true);
    assert.strictEqual(settings.bitcoin.bitcoinExtraParams, undefined);
  });

  it('keeps Core tx relay on for older STATE that never stored BITCOIN_TXRELAY', function () {
    const settings = { bitcoin: { network: 'regtest', managed: true } };
    applyHubBitcoinRuntimeFromSetup(settings, {
      BITCOIN_NETWORK: 'regtest',
      BITCOIN_MANAGED: true,
      BITCOIN_PRESET: 'local-dev',
      BITCOIN_LISTEN: false
    });
    assert.strictEqual(settings.bitcoin.txrelay, true);
    assert.ok(!settings.bitcoin.bitcoinExtraParams.includes('-blocksonly=1'));
  });

  it('drops -bind and -whitebind when BITCOIN_LISTEN is false', function () {
    const settings = {
      bitcoin: {
        network: 'regtest',
        bitcoinExtraParams: ['-bind=0.0.0.0:18444', '-whitebind=192.168.0.1:18444', '-listenonion=0', '-maxtxfee=10']
      }
    };
    applyHubBitcoinRuntimeFromSetup(settings, {
      BITCOIN_NETWORK: 'regtest',
      BITCOIN_MANAGED: true,
      BITCOIN_PRESET: 'local-dev',
      BITCOIN_LISTEN: 'false',
      BITCOIN_TXRELAY: 'true'
    });
    assert.strictEqual(settings.bitcoin.listen, false);
    assert.ok(!settings.bitcoin.bitcoinExtraParams.some((flag) => /^-bind(=|$)/.test(flag) || /^-whitebind(=|$)/.test(flag)));
    assert.ok(settings.bitcoin.bitcoinExtraParams.includes('-listenonion=0'));
    assert.ok(settings.bitcoin.bitcoinExtraParams.includes('-maxtxfee=10'));
    assert.doesNotThrow(() => assertLegalBitcoinArgv(settings.bitcoin));
    assert.throws(
      () => assertLegalBitcoinArgv({ listen: false, bitcoinExtraParams: ['-bind=0.0.0.0:18444'] }),
      (err) => err && err.code === 'BITCOIN_ARGV' && err.message === BITCOIN_LISTEN_BIND_ERROR
    );
  });

  it('drops a split -bind value and still filters a non-regtest spawn', function () {
    const settings = {
      bitcoin: {
        network: 'mainnet',
        listen: false,
        bitcoinExtraParams: ['-bind', '0.0.0.0:8333', '-whitebind=10.0.0.1:8333', '-dbcache=450']
      }
    };
    applyBitcoinSetupToSettings(settings, { BITCOIN_PRESET: 'pruned', BITCOIN_NETWORK: 'mainnet', BITCOIN_LISTEN: false });
    assert.deepStrictEqual(settings.bitcoin.bitcoinExtraParams.filter((flag) => /bind/i.test(flag)), []);
    assert.ok(!settings.bitcoin.bitcoinExtraParams.includes('0.0.0.0:8333'));
    const spawn = bitcoinExtraParamsForSpawn(settings.bitcoin);
    assert.ok(!spawn.some((flag) => String(flag) === '-bind' || String(flag).startsWith('-bind=') || String(flag).startsWith('-whitebind')));
    assert.ok(spawn.includes('-dbcache=450'));
    assert.ok(!spawn.includes('-dnsseed=0'));
  });

  it('keeps BITCOIN_LISTEN true for a seed checkout unless the body opts out', function () {
    const seed = { listen: false, network: 'regtest', bitcoinExtraParams: ['-bind=0.0.0.0:18444'] };
    const kept = buildHubSetupInitialConfig({ BITCOIN_PRESET: 'local-dev', BITCOIN_NETWORK: 'regtest' }, seed);
    assert.strictEqual(kept.BITCOIN_LISTEN, true);
    const opted = buildHubSetupInitialConfig({
      BITCOIN_PRESET: 'local-dev',
      BITCOIN_NETWORK: 'regtest',
      BITCOIN_LISTEN: false
    }, seed);
    assert.strictEqual(opted.BITCOIN_LISTEN, false);
    assert.strictEqual(initialBitcoinListen({ presetListen: false, checkoutBitcoinListen: true }), true);
    assert.strictEqual(initialBitcoinListen({ presetListen: false }), false);
    assert.strictEqual(publicBitcoinSetupHint(seed).listen, true);
    assert.strictEqual(publicBitcoinSetupHint(seed).p2pPort, 18444);
    assert.strictEqual(publicBitcoinSetupHint({ listen: true, network: 'regtest' }).seed, true);
  });

  it('buildHubSetupInitialConfig keeps API bootstrap compatible', function () {
    const cfg = buildHubSetupInitialConfig({
      NODE_NAME: 'Browser E2E Hub',
      BITCOIN_MANAGED: false,
      BITCOIN_HOST: '127.0.0.1',
      BITCOIN_RPC_PORT: '18443'
    });
    assert.strictEqual(cfg.NODE_NAME, 'Browser E2E Hub');
    assert.strictEqual(cfg.BITCOIN_MANAGED, false);
    assert.strictEqual(cfg.LIGHTNING_MANAGED, false);
    assert.strictEqual(cfg.BITCOIN_HOST, '127.0.0.1');
    assert.strictEqual(cfg.BITCOIN_TXRELAY, false);
    assert.strictEqual(cfg.IS_CONFIGURED, undefined);
    assert.ok(HUB_BITCOIN_PRESETS['local-dev']);
  });
});
