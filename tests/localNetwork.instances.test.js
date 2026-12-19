'use strict';

const assert = require('assert');
const net = require('../scripts/lib/localNetwork');
const deploy = require('../scripts/deploy');

describe('local network instances', function () {
  it('regtest runs the seed, both stand-ins, and the operator', function () {
    const names = net.instancesFor('regtest').map((i) => i.name);
    assert.deepStrictEqual(names, ['seed', 'hub-fabric-pub', 'hub-goon-vc', 'operator']);
  });

  it('signet has no seed but keeps the operator', function () {
    const names = net.instancesFor('signet').map((i) => i.name);
    assert.deepStrictEqual(names, ['hub-fabric-pub', 'hub-goon-vc', 'operator']);
  });

  it('testnet5 has no seed, stays pruned, and connects out', function () {
    const profile = net.networkProfile('testnet5');
    assert.strictEqual(profile.base, 33000);
    assert.strictEqual(profile.seed, false);
    assert.strictEqual(profile.prune, 550);
    assert.strictEqual(profile.beaconIntervalMs, 0);
    const names = net.instancesFor('testnet5').map((i) => i.name);
    assert.deepStrictEqual(names, ['hub-fabric-pub', 'hub-goon-vc', 'operator']);
    const operator = net.instancesFor('testnet5').find((i) => i.name === 'operator');
    assert.strictEqual(operator.ports.http, 33188);
    const peers = net.bitcoinPeersFor(profile, { isSeed: false, remotePeers: ['hub.fabric.pub:18353'] });
    assert.deepStrictEqual(peers, profile.bitcoinPeers);
    assert.ok(peers.includes('wormer.libbitcoin.net:18353'));
    assert.ok(peers.includes('carmine.libbitcoin.net:18353'));
    assert.ok(peers.includes('lapis.erisian.com.au:18353'));
    const fragment = net.buildFragment({
      network: 'testnet5',
      instance: operator,
      dir: '/tmp/x',
      key: { xprv: 'xprv' },
      bitcoinPeers: peers
    });
    assert.strictEqual(fragment.bitcoin.network, 'testnet5');
    assert.strictEqual(fragment.beacon.enable, false);
    assert.ok(fragment.bitcoin.bitcoinExtraParams.includes('-dnsseed=0'));
    assert.ok(fragment.bitcoin.bitcoinExtraParams.includes('-fallbackfee=0.00001'));
    assert.ok(!fragment.bitcoin.bitcoinExtraParams.includes('-connect=0'));
    for (const peer of peers) {
      assert.ok(fragment.bitcoin.bitcoinExtraParams.includes(`-connect=${peer}`), peer);
    }
    const seedPeers = net.bitcoinPeersFor(profile, { isSeed: true, remotePeers: ['hub.fabric.pub:18353'] });
    assert.strictEqual(seedPeers[0], 'hub.fabric.pub:18353');
    assert.ok(seedPeers.includes('lapis.erisian.com.au:18353'));
  });

  it('drops the stand-ins when the public Hubs take part, keeping ports', function () {
    const all = net.instancesFor('regtest');
    const withRemotes = net.instancesFor('regtest', null, { remotes: true });
    assert.deepStrictEqual(withRemotes.map((i) => i.name), ['seed', 'operator']);
    const operator = (list) => list.find((i) => i.name === 'operator').ports;
    assert.deepStrictEqual(operator(withRemotes), operator(all));
  });

  it('keeps the operator clear of the slot just past the instances', function () {
    const list = net.instancesFor('regtest');
    const ports = list.find((i) => i.name === 'operator').ports;
    assert.strictEqual(ports.http, 30188);
    assert.ok(!list.some((i) => i.name !== 'operator' && i.ports.http === ports.http));
    assert.notStrictEqual(ports.http, 30000 + 180 + 3);
  });

  it('dials only the peers it was given, not whoever bitcoind remembers', function () {
    const list = net.instancesFor('regtest');
    const seed = list[0];
    const operator = list.find((i) => i.name === 'operator');
    const key = { xprv: 'xprv' };
    const seedAlone = net.buildFragment({ network: 'regtest', instance: seed, dir: '/tmp/x', key });
    assert.ok(seedAlone.bitcoin.bitcoinExtraParams.includes('-connect=0'));
    assert.ok(!seedAlone.bitcoin.bitcoinExtraParams.some((p) => String(p).startsWith('-addnode=')));
    const member = net.buildFragment({
      network: 'regtest', instance: operator, dir: '/tmp/x', key, seedPort: seed.ports.btcP2p
    });
    assert.ok(member.bitcoin.bitcoinExtraParams.includes(`-connect=127.0.0.1:${seed.ports.btcP2p}`));
    const joined = net.buildFragment({
      network: 'regtest', instance: seed, dir: '/tmp/x', key, bitcoinPeers: ['hub.fabric.pub:18444']
    });
    assert.ok(joined.bitcoin.bitcoinExtraParams.includes('-connect=hub.fabric.pub:18444'));
    assert.ok(!joined.bitcoin.bitcoinExtraParams.includes('-connect=0'));
  });

  it('lets a public chain sync from the internet when it was given no peers', function () {
    const operator = net.instancesFor('signet').find((i) => i.name === 'operator');
    const fragment = net.buildFragment({ network: 'signet', instance: operator, dir: '/tmp/x', key: { xprv: 'xprv' } });
    assert.ok(!fragment.bitcoin.bitcoinExtraParams.some((p) => String(p).startsWith('-connect=')));
  });

  it('passes redial-only Fabric peers through without adding them to the boot dials', function () {
    const operator = net.instancesFor('regtest').find((i) => i.name === 'operator');
    const opts = { network: 'regtest', instance: operator, dir: '/tmp/x', key: { xprv: 'xprv' }, fabricPeers: ['127.0.0.1:7777'] };
    assert.deepStrictEqual(net.buildFragment(opts).redialPeers, []);
    const fragment = net.buildFragment(Object.assign({ redialPeers: ['hub.fabric.pub:7777'] }, opts));
    assert.deepStrictEqual(fragment.redialPeers, ['hub.fabric.pub:7777']);
    assert.deepStrictEqual(fragment.peers, ['127.0.0.1:7777']);
  });

  it('turns the seed Beacon off when it should not mine', function () {
    const seed = net.instancesFor('regtest')[0];
    const opts = { network: 'regtest', instance: seed, dir: '/tmp/x', key: { xprv: 'xprv' } };
    assert.strictEqual(net.buildFragment(opts).beacon.enable, true);
    assert.strictEqual(net.buildFragment(Object.assign({ mine: false }, opts)).beacon.enable, false);
  });

  it('treats two public names with one key, or two chains, as a failed rehearsal', function () {
    const ctx = { profile: { name: 'regtest', seed: true } };
    const same = { name: 'hub.goon.vc', reachable: true, network: 'regtest', pubkey: '03aa', federationPubkey: '02bb', block1: 'ab'.repeat(32) };
    const fabric = { name: 'hub.fabric.pub', reachable: true, network: 'regtest', pubkey: '03' + 'aa'.repeat(32), federationPubkey: '02' + 'bb'.repeat(32), block1: '11'.repeat(32) };
    const goon = Object.assign({}, fabric, { name: 'hub.goon.vc', block1: '22'.repeat(32) });
    const problems = deploy.structuralRemoteProblems(ctx, [fabric, goon]);
    assert.ok(problems.some((p) => /share one Hub key/.test(p)), problems.join('\n'));
    assert.ok(problems.some((p) => /share one federation key/.test(p)), problems.join('\n'));
    assert.ok(problems.some((p) => /separate chains/.test(p)), problems.join('\n'));
    assert.deepStrictEqual(deploy.structuralRemoteProblems(ctx, [fabric, Object.assign({}, goon, { block1: fabric.block1 })]), [
      'hub.fabric.pub and hub.goon.vc share one Hub key',
      'hub.fabric.pub and hub.goon.vc share one federation key'
    ]);
    assert.deepStrictEqual(deploy.structuralRemoteProblems(ctx, [same]), []);
  });

  describe('known keys', function () {
    const { fabricIdentityIdFromPubkeyHex } = require('@fabric/core/functions/fabricIdentitySchnorr');
    const fabricKey = '03' + 'c7'.repeat(32);
    const goonKey = '02' + '3f'.repeat(32);
    const relayKey = '02' + '87'.repeat(32);
    const known = deploy.knownKeysFromDocument({
      type: 'FabricKnownKeys',
      remotes: [
        { name: 'hub.fabric.pub', pubkey: fabricKey },
        { name: 'hub.goon.vc', pubkey: goonKey },
        { name: 'relay.goon.vc', pubkey: relayKey }
      ]
    });
    const remote = (name, fabric, addresses, pubkey) => ({ name, host: name, fabric, addresses, pubkey, reachable: true });

    it('reads pins by host name and derives the Fabric session id', function () {
      assert.strictEqual(known.get('hub.goon.vc').pubkey, goonKey);
      assert.strictEqual(known.get('hub.goon.vc').fabricIdentityId, fabricIdentityIdFromPubkeyHex(goonKey));
      assert.throws(() => deploy.knownKeysFromDocument({ remotes: [{ name: 'x', pubkey: 'nope' }] }), /no valid pubkey/);
      assert.throws(() => deploy.knownKeysFromDocument({}), /"remotes" list/);
    });

    it('fails a host that attests another key, ignoring parity', function () {
      const ok = remote('hub.fabric.pub', 'hub.fabric.pub:7777', [], '02' + 'c7'.repeat(32));
      const swapped = remote('hub.goon.vc', 'hub.goon.vc:7779', [], fabricKey);
      assert.deepStrictEqual(deploy.pinnedAttestationProblems([ok], known), []);
      assert.deepStrictEqual(deploy.pinnedAttestationProblems([swapped], known), [
        `hub.goon.vc attests key ${fabricKey}, pinned ${goonKey}`
      ]);
      assert.deepStrictEqual(deploy.pinnedAttestationProblems([swapped], null), []);
    });

    it('fails a session dialed under a name but answered by another key', function () {
      const relay = remote('relay.goon.vc', 'relay.goon.vc:7777', ['65.21.231.149'], relayKey);
      const fabric = remote('hub.fabric.pub', 'hub.fabric.pub:7777', ['65.21.231.166'], fabricKey);
      const health = [{
        name: 'operator',
        fabricSessions: [
          { address: 'hub.fabric.pub:7777', id: fabricIdentityIdFromPubkeyHex(fabricKey) },
          { address: 'relay.goon.vc:7777', id: fabricIdentityIdFromPubkeyHex(goonKey) },
          // Same IP as hub.fabric.pub, other port: not hub.fabric.pub's session.
          { address: '65.21.231.166:7779', id: fabricIdentityIdFromPubkeyHex(goonKey) }
        ]
      }];
      assert.deepStrictEqual(deploy.pinnedSessionProblems(health, [fabric, relay], known), [
        `operator dialed relay.goon.vc (relay.goon.vc:7777) and was answered by ${fabricIdentityIdFromPubkeyHex(goonKey)}, pinned ${relayKey}`
      ]);
    });

    it('accepts a session reported by raw pubkey, and an address on the pinned port', function () {
      const relay = remote('relay.goon.vc', 'relay.goon.vc:7777', ['65.21.231.149'], relayKey);
      const health = [{ name: 'seed', fabricSessions: [{ address: '[::ffff:65.21.231.149]:7777', id: relayKey.slice(2) }] }];
      assert.deepStrictEqual(deploy.pinnedSessionProblems(health, [relay], known), []);
    });

    it('lists pin failures and unpinned hosts with the structural problems', function () {
      const ctx = { profile: { name: 'regtest', seed: true }, knownKeys: known, knownKeysFile: '/x/known-keys.json' };
      const stranger = remote('hub.example', 'hub.example:7777', [], '02' + '11'.repeat(32));
      const swapped = remote('relay.goon.vc', 'relay.goon.vc:7777', [], goonKey);
      const problems = deploy.structuralRemoteProblems(ctx, [stranger, swapped]);
      assert.ok(problems.includes('hub.example has no pinned key in /x/known-keys.json'), problems.join('\n'));
      assert.ok(problems.includes(`relay.goon.vc attests key ${goonKey}, pinned ${relayKey}`), problems.join('\n'));
    });

    it('uses known-keys.json beside the network folders, unless told not to', function () {
      const fs = require('fs');
      const os = require('os');
      const path = require('path');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fabric-known-keys-'));
      try {
        const opts = { network: 'regtest', playnet: true, root: dir };
        assert.strictEqual(deploy.context(opts).knownKeys, null, 'no file, no pins');
        fs.writeFileSync(path.join(dir, 'known-keys.json'), JSON.stringify({ remotes: [{ name: 'hub.fabric.pub', pubkey: fabricKey }] }));
        const ctx = deploy.context(opts);
        assert.strictEqual(ctx.knownKeys.size, 1);
        assert.strictEqual(ctx.knownKeysFile, path.join(fs.realpathSync(dir), 'known-keys.json'));
        assert.strictEqual(deploy.context(Object.assign({ knownKeys: false }, opts)).knownKeys, null);
        assert.throws(() => deploy.context(Object.assign({ knownKeys: path.join(dir, 'missing.json') }, opts)), /known keys/);
        assert.strictEqual(deploy.parseArgs(['--no-known-keys']).knownKeys, false);
        assert.strictEqual(deploy.parseArgs(['--known-keys', 'k.json']).knownKeys, 'k.json');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  it('dials the Bitcoin port a Hub advertises', function () {
    assert.strictEqual(deploy.chooseBitcoinPeer('hub.goon.vc', [{ address: '65.21.231.166', port: 18446 }], 18444), 'hub.goon.vc:18446');
    assert.strictEqual(deploy.chooseBitcoinPeer('hub.fabric.pub', [{ port: 18444 }, { port: 18446 }], 18444), 'hub.fabric.pub:18444');
    assert.strictEqual(deploy.chooseBitcoinPeer('hub.fabric.pub', [], 18444), 'hub.fabric.pub:18444');
    assert.strictEqual(deploy.chooseBitcoinPeer('hub.example', [], null), null);
  });

  it('reads a chain height from the tail of a bitcoind log', function () {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fabric-chain-tail-'));
    const file = path.join(dir, 'debug.log');
    try {
      fs.writeFileSync(file, 'noise height=1\nUpdateTip: new best=aa height=59300\n');
      assert.strictEqual(deploy.tailChainHeight(file), 59300);
      assert.strictEqual(deploy.tailChainHeight(path.join(dir, 'missing.log')), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('deploy --playnet starts no stand-ins', function () {
    const ctx = deploy.context({ network: 'regtest', playnet: true, root: '/tmp/fabric-localnet-test' });
    assert.deepStrictEqual(ctx.instances.map((i) => i.name), ['seed', 'operator']);
    assert.strictEqual(ctx.remotes.length, 2);
  });

  it('deploy --additive keeps the whole local network and adds the public Hubs', function () {
    assert.strictEqual(deploy.parseArgs(['--additive']).additive, true);
    const ctx = deploy.context({ network: 'regtest', additive: true, root: '/tmp/fabric-localnet-test' });
    assert.deepStrictEqual(ctx.instances.map((i) => i.name), ['seed', 'hub-fabric-pub', 'hub-goon-vc', 'operator']);
    assert.strictEqual(ctx.additive, true);
    assert.strictEqual(ctx.remotes.length, 2);
  });

  it('deploy --only starts just the named instances, keeping their ports', function () {
    assert.deepStrictEqual(deploy.parseArgs(['--only', 'operator']).only, ['operator']);
    assert.deepStrictEqual(deploy.parseArgs(['--only', 'seed,operator', '--only', 'hub-goon-vc']).only, ['seed', 'operator', 'hub-goon-vc']);
    const all = deploy.context({ network: 'mainnet', root: '/tmp/fabric-localnet-test' });
    const ctx = deploy.context({ network: 'mainnet', only: ['operator'], root: '/tmp/fabric-localnet-test' });
    assert.deepStrictEqual(ctx.instances.map((i) => i.name), ['operator']);
    assert.deepStrictEqual(ctx.instances[0].ports, all.instances.find((i) => i.name === 'operator').ports);
    assert.strictEqual(ctx.instances[0].ports.http, 32188);
    assert.throws(() => deploy.context({ network: 'mainnet', only: ['seed'], root: '/tmp/fabric-localnet-test' }), /no such instance on mainnet/);
  });

  it('re-signs a saved admin token only when the identity key no longer verifies it', function () {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const Key = require('@fabric/core/types/key');
    const Token = require('@fabric/core/types/token');
    const { hubServerKeys } = require('../functions/hubAccount');
    const { isOperatorAdminToken } = require('../functions/operatorAdminToken');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fabric-localnet-token-'));
    try {
      const key = net.ensureInstanceKey(dir);
      const { identity } = hubServerKeys({ _rootKey: new Key({ xprv: key.xprv }), settings: { network: 'regtest' } });
      const tokenFile = path.join(dir, 'admin-token.txt');
      assert.strictEqual(net.refreshAdminToken(key, tokenFile, 'regtest'), null, 'no saved token');

      const stale = new Token({ capability: 'OP_IDENTITY', issuer: new Key(), subject: 'admin' }).toSignedString();
      fs.writeFileSync(tokenFile, stale + '\n');
      const fresh = net.refreshAdminToken(key, tokenFile, 'regtest');
      assert.ok(fresh && fresh !== stale);
      assert.ok(isOperatorAdminToken(fresh, [identity]));
      assert.strictEqual(fs.readFileSync(tokenFile, 'utf8').trim(), fresh);
      assert.strictEqual(fs.statSync(tokenFile).mode & 0o777, 0o600);

      assert.strictEqual(net.refreshAdminToken(key, tokenFile, 'regtest'), null, 'a valid token is kept');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('finds only the bitcoind running on an instance datadir', function () {
    const datadir = '/x/stores/local-network/regtest/operator/bitcoin-datadir';
    const listing = [
      `  101 bitcoind -port=30452 -regtest -datadir=${datadir} -connect=127.0.0.1:30444`,
      `  102 /Users/me/Library/Application Support/Fabric Hub/binaries/darwin-arm64/bitcoind -datadir=${datadir}`,
      `  103 bitcoind -datadir=${datadir}2`,
      `  104 bitcoind -datadir=/x/stores/local-network/regtest/seed/bitcoin-datadir`,
      `  105 bitcoin-cli -regtest -datadir=${datadir} stop`,
      `  106 grep bitcoind -datadir=${datadir}`,
      `  107 bitcoind -regtest -datadir=${datadir}`
    ].join('\n');
    assert.deepStrictEqual(net.bitcoindPidsFromPs(listing, datadir), [101, 102, 107]);
    assert.deepStrictEqual(net.bitcoindPidsFromPs('', datadir), []);
  });

  it('stops a bitcoind left running on the instance datadir', async function () {
    if (process.platform === 'win32') this.skip();
    this.timeout(15000);
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const { spawn } = require('child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fabric-localnet-bitcoind-'));
    const bin = path.join(dir, 'bin', 'bitcoind');
    fs.mkdirSync(path.dirname(bin));
    fs.writeFileSync(bin, '#!/bin/sh\ntrap "exit 0" TERM\nwhile :; do sleep 0.1; done\n', { mode: 0o755 });
    const child = spawn(bin, ['-regtest', `-datadir=${path.join(dir, 'bitcoin-datadir')}`], { stdio: 'ignore' });
    try {
      await net.sleep(300);
      assert.ok(net.pidAlive(child.pid));
      assert.strictEqual(await net.stopBitcoind(dir), 1);
      assert.ok(!net.pidAlive(child.pid));
      assert.strictEqual(await net.stopBitcoind(dir), 0, 'nothing left to stop');
    } finally {
      try { child.kill('SIGKILL'); } catch (_) {}
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
