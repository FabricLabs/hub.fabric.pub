#!/usr/bin/env node
'use strict';

/**
 * Reproducible Hub deploys. `--local` runs every instance on this machine:
 *
 *   npm run deploy -- --network regtest --local            # start (default)
 *   npm run deploy -- --network regtest --local status
 *   npm run deploy -- --network regtest --local stop
 *   npm run deploy -- --network regtest --local reset [--keys]
 *   npm run deploy -- --network regtest --local --playnet restart
 *
 * Instances (see `scripts/lib/localNetwork.js`): `seed` (Bitcoin P2P listen +
 * Beacon miner, regtest only), `hub-fabric-pub`, `hub-goon-vc`, and `operator`
 * (the local member), each with its own generated key under
 * `stores/local-network/<network>/<instance>/`. With remotes the two stand-ins
 * are left out: the real Hubs take their place.
 * On regtest the managed bitcoinds form a private network (`-addnode` to the
 * seed).
 *
 * `--playnet` (or `--remote host[:fabricPort]`, repeatable) also has every
 * instance dial the public Hubs (hub.fabric.pub, hub.goon.vc) over Fabric, and
 * `start` / `status` compare them with this tree: bundle, key, chain. The seed's
 * bitcoind also addnodes each remote (port 18444 on regtest); the most-work
 * chain wins, so a longer public chain replaces this network's chain. The seed
 * then neither pre-mines nor runs its Beacon, so nothing mines onto the public chain.
 * `--additive` joins without replacing anything: stand-ins, miner, and this
 * network's chain stay, and only Fabric peers to the public Hubs are added.
 * Running instances keep their old peers until `restart`.
 *
 * Known keys: `stores/local-network/known-keys.json` (`--known-keys <file>`;
 * `--no-known-keys` skips it) pins each public host's key by name. `start` and
 * `status` then fail when a host attests another key, or when the Fabric
 * session dialed under its name is answered by another key.
 *
 * `start` writes `stores/local-network/<network>/network-profile.json` (HTTP
 * URLs, Bitcoin addnode, Fabric peers, attestation pubkeys, admin-token
 * paths, and the remotes). A desktop Hub joins with Settings → Network →
 * Import network profile.
 *
 * Mainnet refuses unless `FABRIC_FEDERATION_MAINNET=1`.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;
const { execFile } = require('child_process');
const net = require('./lib/localNetwork');
const { fabricIdentityIdFromPubkeyHex } = require('@fabric/core/functions/fabricIdentitySchnorr');

/** Public Hubs `--playnet` peers with. */
const PLAYNET_HUBS = Object.freeze(['hub.fabric.pub', 'hub.goon.vc:7779']);

/**
 * Bitcoin P2P port used when a remote Hub does not advertise one.
 * No mainnet entry: never dial a public Hub's bitcoind there.
 * Regtest playnet has also been seen on 18446; prefer `localaddresses`.
 */
const BITCOIN_P2P_PORTS = Object.freeze({
  regtest: 18444,
  signet: 38333,
  testnet: 18333,
  testnet5: 18353
});

/**
 * `host:port` for a remote Hub's bitcoind. An advertised port wins over the
 * historical default, unless the default is one of the addresses it publishes.
 * @param {string} host
 * @param {Array<{ port?: number }>|null|undefined} localAddresses `networkInfo.localaddresses`
 * @param {number|null} fallbackPort
 * @returns {string|null}
 */
function chooseBitcoinPeer (host, localAddresses, fallbackPort) {
  const ports = [];
  for (const row of localAddresses || []) {
    const port = Number(row && row.port);
    if (Number.isInteger(port) && port > 0 && port < 65536 && !ports.includes(port)) ports.push(port);
  }
  const fallback = Number(fallbackPort);
  const haveFallback = Number.isInteger(fallback) && fallback > 0 && fallback < 65536;
  if (!ports.length) return haveFallback ? `${host}:${fallback}` : null;
  const port = (haveFallback && ports.includes(fallback)) ? fallback : ports[0];
  return `${host}:${port}`;
}

/**
 * Last `height=` in a bitcoind debug log, or null when the log isn't there.
 * Reads the tail only.
 * @param {string} file
 * @returns {number|null}
 */
function tailChainHeight (file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 256 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, Math.max(0, size - len));
    const matches = buf.toString('utf8').match(/height=(\d+)/g);
    if (!matches || !matches.length) return null;
    return Number(matches[matches.length - 1].slice('height='.length));
  } catch (_) {
    return null;
  } finally {
    if (fd != null) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
}

/** Chain directory under a Hub datadir. */
function chainLog (dir, network) {
  const folder = network === 'mainnet' ? '' : (network === 'testnet' ? 'testnet3' : network);
  return path.join(dir, 'bitcoin-datadir', folder, 'debug.log');
}

/**
 * @param {string} spec `host`, `host:fabricPort`, or `https://host`
 * @returns {{ name: string, host: string, http: string, fabric: string }}
 */
function parseRemote (spec) {
  const s = String(spec || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const m = s.match(/^([A-Za-z0-9.-]+)(?::(\d+))?$/);
  if (!m) throw new Error(`bad remote "${spec}" (expected host[:fabricPort])`);
  return { name: m[1], host: m[1], http: `https://${m[1]}`, fabric: `${m[1]}:${m[2] || 7777}` };
}

function parseArgs (argv) {
  const out = { command: 'start', network: 'regtest', local: false, keys: false, root: null, json: false, playnet: false, remotes: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--network' || a === '-n') out.network = argv[++i];
    else if (a.startsWith('--network=')) out.network = a.slice('--network='.length);
    else if (a === '--local') out.local = true;
    else if (a === '--playnet') out.playnet = true;
    else if (a === '--additive') out.additive = true;
    else if (a === '--remote') out.remotes = (out.remotes || []).concat(String(argv[++i] || '').split(',').filter(Boolean));
    else if (a === '--only') out.only = (out.only || []).concat(String(argv[++i] || '').split(',').filter(Boolean));
    else if (a === '--keys') out.keys = true;
    else if (a === '--known-keys') out.knownKeys = argv[++i];
    else if (a === '--no-known-keys') out.knownKeys = false;
    else if (a === '--json') out.json = true;
    else if (a === '--root') out.root = argv[++i];
    else if (a === '--base') out.base = Number(argv[++i]);
    else if (a === '--help' || a === '-h') out.command = 'help';
    else if (!a.startsWith('-')) out.command = a;
  }
  return out;
}

function usage () {
  console.log([
    'Usage: npm run deploy -- --network <regtest|signet|testnet5|mainnet> --local [start|status|stop|restart|reset] [--playnet] [--remote <host[:port]>] [--only <instance>] [--keys] [--known-keys <file> | --no-known-keys] [--json] [--root <dir>] [--base <port>]',
    '',
    '  start    start every instance, bootstrap admin tokens, check health, write network-profile.json',
    '  status   print instance health and the network profile',
    '  stop     stop every instance (SIGTERM, then SIGKILL after 45 s), then any bitcoind still on its datadir (SIGTERM only)',
    '  restart  stop, then start (keeps chains, stores, keys, admin tokens)',
    '  reset    stop, then delete chains and Hub stores (keeps keys unless --keys)',
    '',
    `  --playnet  also peer with ${PLAYNET_HUBS.join(', ')} (Fabric, and Bitcoin P2P off mainnet) and compare them with this tree`,
    '  --remote   peer with this public Hub instead (repeatable; HTTPS for its API, port 7777 unless given)',
    '  --additive keep the whole local network (stand-ins, miner, own chain) and only add Fabric peers to the public Hubs',
    '  --only     act on these instances alone (repeatable or comma list; e.g. `--only operator` for a single mainnet sync)'
  ].join('\n'));
}

function bitcoinCli (network, instance, dir, args) {
  const netFlag = network === 'mainnet' ? [] : [`-${network}`];
  const argv = netFlag.concat([
    `-datadir=${path.join(dir, 'bitcoin-datadir')}`,
    `-rpcport=${instance.ports.btcRpc}`
  ], args);
  return new Promise((resolve, reject) => {
    execFile('bitcoin-cli', argv, { timeout: 15000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      const s = String(stdout).trim();
      try { resolve(JSON.parse(s)); } catch (_) { resolve(s); }
    });
  });
}

/** Known-keys file name, beside the per-network folders. */
const KNOWN_KEYS_FILE = 'known-keys.json';

/**
 * Lowercase compressed (66 hex) or x-only (64 hex) pubkey, else null.
 * @param {string} key
 * @returns {string|null}
 */
function normalizePubkey (key) {
  const s = String(key || '').trim().toLowerCase().replace(/^0x/, '');
  return /^0[23][0-9a-f]{64}$/.test(s) || /^[0-9a-f]{64}$/.test(s) ? s : null;
}

/** x-only form of a pubkey (parity dropped), else null. */
function xOnly (key) {
  const s = normalizePubkey(key);
  return s ? s.slice(-64) : null;
}

/**
 * Pinned public host keys: `remotes[]` of a `FabricKnownKeys` file, by host name.
 * @param {string} file
 * @returns {Map<string, { pubkey: string, fabricIdentityId: string|null }>}
 */
function loadKnownKeys (file) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`known keys ${file}: ${err.message}`);
  }
  return knownKeysFromDocument(doc, file);
}

/**
 * @param {Object} doc parsed `FabricKnownKeys` document
 * @param {string} [label] for errors
 * @returns {Map<string, { pubkey: string, fabricIdentityId: string|null }>}
 */
function knownKeysFromDocument (doc, label = 'known keys') {
  const rows = doc && Array.isArray(doc.remotes) ? doc.remotes : null;
  if (!rows) throw new Error(`${label}: expected a "remotes" list`);
  const out = new Map();
  for (const row of rows) {
    const name = String((row && row.name) || '').trim().toLowerCase();
    const pubkey = normalizePubkey(row && row.pubkey);
    if (!name) throw new Error(`${label}: a remote has no name`);
    if (!pubkey) throw new Error(`${label}: ${name} has no valid pubkey`);
    // The Fabric session id hashes the compressed key, so only a compressed pin can check it.
    const fabricIdentityId = pubkey.length === 66 ? fabricIdentityIdFromPubkeyHex(pubkey) : null;
    out.set(name, { pubkey, fabricIdentityId });
  }
  return out;
}

/** Remotes with no pin in `known`, by name (a pinned file should cover every dialed host). */
function unpinnedRemotes (remotes, known) {
  if (!known) return [];
  return remotes.filter((r) => !known.has(String(r.name).toLowerCase())).map((r) => r.name);
}

/**
 * A remote whose attestation names a key other than its pin.
 * @param {Array<object>} remotes from {@link remoteHealth}
 * @param {Map|null} known from {@link loadKnownKeys}
 * @returns {string[]}
 */
function pinnedAttestationProblems (remotes, known) {
  if (!known) return [];
  const problems = [];
  for (const r of remotes) {
    const pin = known.get(String(r.name).toLowerCase());
    if (!pin || !r.pubkey) continue;
    if (xOnly(r.pubkey) !== xOnly(pin.pubkey)) {
      problems.push(`${r.name} attests key ${r.pubkey}, pinned ${pin.pubkey}`);
    }
  }
  return problems;
}

/**
 * Fabric sessions dialed under a remote's name (or one of its addresses, on its
 * port) that are answered by a key other than its pin.
 * @param {Array<object>} health from {@link instanceHealth} (`fabricSessions`)
 * @param {Array<object>} remotes
 * @param {Map|null} known
 * @returns {string[]}
 */
function pinnedSessionProblems (health, remotes, known) {
  if (!known) return [];
  const problems = [];
  for (const r of remotes) {
    const pin = known.get(String(r.name).toLowerCase());
    if (!pin) continue;
    const port = String(r.fabric).split(':').pop();
    const hosts = new Set([r.host].concat(r.addresses || []));
    for (const h of health) {
      for (const session of h.fabricSessions || []) {
        const address = String(session.address || '');
        const portMatch = address.match(/:(\d+)\]?$/);
        if (!hosts.has(peerHost(address)) || (portMatch && portMatch[1] !== port)) continue;
        const id = String(session.id || '').trim().toLowerCase();
        const hex = xOnly(id);
        const matches = hex
          ? hex === xOnly(pin.pubkey)
          : (pin.fabricIdentityId ? id === pin.fabricIdentityId : true);
        if (!matches) {
          problems.push(`${h.name} dialed ${r.name} (${address}) and was answered by ${session.id}, pinned ${pin.pubkey}`);
        }
      }
    }
  }
  return problems;
}

function context (opts) {
  const profile = net.networkProfile(opts.network);
  if (opts.base != null) profile.base = Number(opts.base);
  const root = net.networkRoot(profile.name, opts.root);
  const remotes = (opts.remotes || ((opts.playnet || opts.additive) ? PLAYNET_HUBS : [])).map(parseRemote);
  const additive = !!opts.additive && remotes.length > 0;
  let instances = net.instancesFor(profile.name, profile.base, { remotes: remotes.length > 0 && !additive }).map((i) => Object.assign(i, {
    dir: path.join(root, i.name),
    tokenFile: path.join(root, i.name, 'admin-token.txt'),
    fragmentFile: path.join(root, i.name, 'fragment.json')
  }));
  if (opts.only && opts.only.length) {
    const unknown = opts.only.filter((name) => !instances.some((i) => i.name === name));
    if (unknown.length) {
      throw new Error(`--only ${unknown.join(', ')}: no such instance on ${profile.name} (expected ${instances.map((i) => i.name).join(', ')})`);
    }
    instances = instances.filter((i) => opts.only.includes(i.name));
  }
  const knownKeysFile = opts.knownKeys === false
    ? null
    : path.resolve(opts.knownKeys || path.join(path.dirname(root), KNOWN_KEYS_FILE));
  // A file named on the command line must exist; the default is used only when present.
  const knownKeys = knownKeysFile && (opts.knownKeys || fs.existsSync(knownKeysFile))
    ? loadKnownKeys(knownKeysFile)
    : null;
  return {
    profile,
    root,
    instances,
    remotes,
    additive,
    knownKeys,
    knownKeysFile: knownKeys ? knownKeysFile : null,
    profileFile: path.join(root, 'network-profile.json')
  };
}

async function fetchJson (url, opts = {}) {
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers: Object.assign({ Accept: 'application/json' }, opts.body ? { 'Content-Type': 'application/json' } : {}),
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(opts.timeoutMs || 30000)
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch (_) {}
  return { status: res.status, body };
}

/**
 * Which build an origin serves: sha256 of its SPA bundle.
 * @param {string} origin
 * @returns {Promise<{ sha256: string|null, bytes: number|null, lastModified: string|null, error?: string }>}
 */
async function bundleFingerprint (origin) {
  try {
    const res = await fetch(`${origin}/bundles/browser.min.js`, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) return { sha256: null, bytes: null, lastModified: null, error: `HTTP ${res.status}` };
    const buf = Buffer.from(await res.arrayBuffer());
    return {
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      bytes: buf.length,
      lastModified: res.headers.get('last-modified')
    };
  } catch (err) {
    return { sha256: null, bytes: null, lastModified: null, error: err.message };
  }
}

function gitCommit () {
  return new Promise((resolve) => {
    execFile('git', ['rev-parse', '--short', 'HEAD'], { cwd: net.REPO, timeout: 5000 }, (err, stdout) => {
      resolve(err ? null : String(stdout).trim());
    });
  });
}

/**
 * A public Hub as seen over HTTPS: identity, chain, and its own Fabric connection count.
 * @param {{ name: string, host: string, http: string, fabric: string }} remote
 */
async function remoteHealth (remote) {
  const h = Object.assign({}, remote, {
    addresses: [],
    reachable: false,
    pubkey: null,
    attestationVerified: null,
    fabricPeerId: null,
    p2pConnections: null,
    network: null,
    height: null,
    bestHash: null,
    block1: null,
    error: null
  });
  try {
    h.addresses = (await dns.lookup(remote.host, { all: true })).map((a) => a.address);
  } catch (err) {
    h.error = `DNS: ${err.message}`;
    return h;
  }
  try {
    const att = await fetchJson(`${remote.http}/services/peering/attestation`);
    const body = att.body || {};
    const issuer = body.issuer || (body.attestation && body.attestation.issuer) || {};
    const claim = body.claim || (body.attestation && body.attestation.claim) || {};
    h.reachable = att.status === 200;
    h.pubkey = issuer.publicKeyHex || null;
    h.federationPubkey = claim.federationPubkey || null;
    h.fabricPeerId = claim.fabricPeerId || null;
    h.p2pConnections = claim.p2p && claim.p2p.connections != null ? claim.p2p.connections : null;
    try {
      const PeeringService = require('../services/peering');
      h.attestationVerified = PeeringService.verifyHubAttestation(body).ok;
    } catch (_) {}
  } catch (err) {
    h.error = err.message;
    return h;
  }
  try {
    const btc = (await fetchJson(`${remote.http}/services/bitcoin`)).body || {};
    h.network = btc.network || null;
    h.height = btc.height != null ? btc.height : (btc.blockchain && btc.blockchain.blocks);
    h.bestHash = btc.bestHash || (btc.blockchain && btc.blockchain.bestblockhash) || null;
    const b1 = await fetchJson(`${remote.http}/services/bitcoin`, {
      method: 'POST',
      body: { jsonrpc: '2.0', id: 1, method: 'getblockhash', params: [1] }
    });
    h.block1 = (b1.body && typeof b1.body.result === 'string') ? b1.body.result : null;
  } catch (_) {}
  return h;
}

/** Fabric peer address → bare host (drops `pubkey@`, port, and IPv4-mapped prefix). */
function peerHost (address) {
  return String(address || '')
    .replace(/^[^@]+@/, '')
    .replace(/^\[?::ffff:/i, '')
    .replace(/\]?:\d+$/, '');
}

/** `ip:port` keys a remote's Fabric address resolves to. */
function listenerKeys (remote) {
  const port = remote.fabric.split(':').pop();
  return (remote.addresses || []).map((a) => `${a}:${port}`);
}

/**
 * Remotes grouped by the listener they reach; names sharing an address are one Peer.
 * @returns {Array<Array<object>>}
 */
function sharedListeners (remotes) {
  const groups = [];
  for (const r of remotes) {
    const keys = listenerKeys(r);
    const group = groups.find((g) => g.some((o) => listenerKeys(o).some((k) => keys.includes(k))));
    if (group) group.push(r);
    else groups.push([r]);
  }
  return groups;
}

/**
 * Whether the instance holds a Fabric session to the listener behind `remote`
 * (under its name, its address, or another name for the same address).
 */
function connectedTo (instanceHealthRow, remote, remotes = [remote], field = 'fabricPeerAddresses') {
  const group = sharedListeners(remotes.includes(remote) ? remotes : remotes.concat(remote))
    .find((g) => g.includes(remote)) || [remote];
  const hosts = new Set();
  for (const r of group) {
    hosts.add(r.host);
    for (const a of r.addresses || []) hosts.add(a);
  }
  return (instanceHealthRow[field] || []).some((a) => hosts.has(peerHost(a)));
}

async function instanceHealth (ctx, instance) {
  const h = {
    name: instance.name,
    label: instance.label,
    signer: instance.signer,
    pid: net.readPid(instance.dir),
    running: false,
    http: `http://127.0.0.1:${instance.ports.http}`,
    fabric: `127.0.0.1:${instance.ports.fabric}`,
    bitcoinP2p: `127.0.0.1:${instance.ports.btcP2p}`,
    pubkey: null,
    attestationVerified: null,
    height: null,
    bitcoinPeers: null,
    fabricPeers: null,
    fabricPeersPartial: false,
    fabricPeerAddresses: [],
    fabricDialing: [],
    fabricSessions: [],
    block1: null,
    adminTokenFile: fs.existsSync(instance.tokenFile) ? instance.tokenFile : null
  };
  h.running = net.pidAlive(h.pid);
  if (!h.running) return h;
  try {
    const att = await net.httpJson(instance.ports.http, 'GET', '/services/peering/attestation', null, {}, 5000);
    const body = att.body || {};
    const issuer = body.issuer || (body.attestation && body.attestation.issuer) || {};
    h.pubkey = issuer.publicKeyHex || null;
    try {
      const PeeringService = require('../services/peering');
      h.attestationVerified = PeeringService.verifyHubAttestation(body).ok;
    } catch (_) {}
  } catch (_) {}
  try {
    h.height = await bitcoinCli(ctx.profile.name, instance, instance.dir, ['getblockcount']);
    h.bitcoinPeers = await bitcoinCli(ctx.profile.name, instance, instance.dir, ['getconnectioncount']);
    if (Number(h.height) >= 1) h.block1 = await bitcoinCli(ctx.profile.name, instance, instance.dir, ['getblockhash', '1']);
  } catch (_) {}
  try {
    const rpc = await net.httpJson(instance.ports.http, 'POST', '/services/rpc', {
      jsonrpc: '2.0', id: 1, method: 'GetNetworkStatus', params: []
    }, {}, 5000);
    const result = rpc.body && rpc.body.result;
    const peers = result && (result.peers || (result.network && result.network.peers));
    const list = Array.isArray(peers) ? peers : Object.values(peers || {});
    const connected = list.filter((p) => p && p.status === 'connected');
    h.fabricPeers = connected.length;
    // The Hub cuts its peer list to fit one frame; a cut list can't show who is missing.
    h.fabricPeersPartial = !!(result && result.peersPartial);
    // A socket reads "connected" before its handshake; only bytes back make a session.
    const answered = (p) => Number(p.bytesIn) > 0;
    h.fabricPeerAddresses = connected.filter(answered).map((p) => String(p.address || p.id || ''));
    h.fabricDialing = connected.filter((p) => !answered(p)).map((p) => String(p.address || p.id || ''));
    h.fabricSessions = connected.filter(answered).map((p) => ({ address: String(p.address || ''), id: String(p.id || '') }));
  } catch (_) {}
  return h;
}

async function writeProfile (ctx, health, remotes = []) {
  const seed = ctx.instances.find((i) => i.name === 'seed');
  const profile = {
    type: 'FabricLocalNetworkProfile',
    version: 1,
    network: ctx.profile.name,
    generatedAt: new Date().toISOString(),
    bitcoin: {
      network: ctx.profile.name,
      addnode: seed ? [`127.0.0.1:${seed.ports.btcP2p}`] : []
    },
    fabric: {
      peers: ctx.instances.map((i) => `127.0.0.1:${i.ports.fabric}`)
        .concat(remotes.length ? sharedListeners(remotes).map((g) => g[0].fabric) : ctx.remotes.map((r) => r.fabric))
    },
    instances: health.map((h) => ({
      name: h.name,
      label: h.label,
      signer: h.signer,
      http: h.http,
      fabric: h.fabric,
      bitcoinP2p: h.bitcoinP2p,
      pubkey: h.pubkey,
      adminTokenFile: h.adminTokenFile
    })),
    remotes: remotes.map((r) => ({
      name: r.name,
      http: r.http,
      fabric: r.fabric,
      pubkey: r.pubkey,
      bitcoin: { network: r.network, height: r.height, block1: r.block1 }
    }))
  };
  net.writeJson(ctx.profileFile, profile);
  return profile;
}

function printHealth (ctx, health) {
  console.log(`\n======== ${ctx.profile.name.toUpperCase()} LOCAL NETWORK ========`);
  for (const h of health) {
    console.log(`${h.name.padEnd(15)} ${h.running ? 'up  ' : 'down'} ${h.http}  fabric ${h.fabric}  btc ${h.bitcoinP2p}`);
    if (h.running) {
      console.log(`${''.padEnd(15)} height ${h.height == null ? '?' : h.height}  btc peers ${h.bitcoinPeers == null ? '?' : h.bitcoinPeers}` +
        `  fabric peers ${h.fabricPeers == null ? '?' : h.fabricPeers}${h.fabricPeersPartial ? '+ (list cut to fit)' : ''}  key ${h.pubkey || '?'}${h.attestationVerified === false ? ' (attestation NOT verified)' : ''}`);
    }
    if (h.adminTokenFile) console.log(`${''.padEnd(15)} admin token ${h.adminTokenFile}`);
  }
  console.log(`Profile: ${ctx.profileFile}`);
  console.log('==========================================\n');
}

/**
 * Builds, keys, and chains of this tree's instances next to the public Hubs.
 * @returns {Promise<object>} the comparison (also printed)
 */
async function playnetComparison (ctx, health, remotes) {
  const local = health.find((h) => h.running && h.signer) || health.find((h) => h.running);
  const short = (s, n = 16) => (s ? String(s).slice(0, n) : '?');
  const rows = [];
  if (local) {
    let core = null;
    try { core = require('@fabric/core/package.json').version; } catch (_) {}
    rows.push({
      name: `local (${local.name})`,
      origin: local.http,
      bundle: await bundleFingerprint(local.http),
      commit: await gitCommit(),
      core,
      pubkey: local.pubkey,
      network: ctx.profile.name,
      height: local.height,
      block1: local.block1,
      connected: health.filter((h) => h.running).map((h) => h.name)
    });
  }
  for (const r of remotes) {
    rows.push({
      name: r.name,
      origin: r.http,
      bundle: r.reachable ? await bundleFingerprint(r.http) : { sha256: null, error: r.error },
      pubkey: r.pubkey,
      fabricPeerId: r.fabricPeerId,
      p2pConnections: r.p2pConnections,
      network: r.network,
      height: r.height,
      block1: r.block1,
      fabric: `${r.fabric} (${r.addresses.join(', ') || '?'})`,
      connected: health.filter((h) => connectedTo(h, r, remotes)).map((h) => h.name)
    });
  }
  const notes = [];
  const byAddress = new Map();
  for (const r of remotes) {
    const port = r.fabric.split(':').pop();
    for (const a of r.addresses) {
      const k = `${a}:${port}`;
      byAddress.set(k, (byAddress.get(k) || []).concat(r.name));
    }
  }
  for (const [address, names] of byAddress) {
    if (names.length > 1) notes.push(`${names.join(' and ')} share ${address}: one Fabric listener answers every name there`);
  }
  const keyed = new Map();
  for (const r of remotes) if (r.pubkey) keyed.set(r.pubkey, (keyed.get(r.pubkey) || []).concat(r.name));
  for (const [key, names] of keyed) {
    if (names.length > 1) notes.push(`${names.join(' and ')} sign with the same Hub key ${short(key)}…`);
  }
  const builds = new Map();
  for (const row of rows) if (row.bundle && row.bundle.sha256) builds.set(row.bundle.sha256, (builds.get(row.bundle.sha256) || []).concat(row.name));
  notes.push(`${builds.size} distinct build${builds.size === 1 ? '' : 's'}: ` +
    [...builds].map(([sha, names]) => `${short(sha, 12)} (${names.join(', ')})`).join('; '));
  const chains = new Map();
  for (const row of rows) if (row.block1) chains.set(row.block1, (chains.get(row.block1) || []).concat(row.name));
  notes.push(chains.size > 1
    ? `${chains.size} separate ${ctx.profile.name} chains (block 1 differs): ` +
      [...chains].map(([b, names]) => `${short(b, 12)} (${names.join(', ')})`).join('; ')
    : `one ${ctx.profile.name} chain across ${[...chains.values()].flat().join(', ')}`);
  return { rows, notes };
}

async function printPlaynet (ctx, health, remotes) {
  const cmp = await playnetComparison(ctx, health, remotes);
  const short = (s, n = 16) => (s ? String(s).slice(0, n) : '?');
  console.log('======== PLAYNET ========');
  for (const row of cmp.rows) {
    const b = row.bundle || {};
    console.log(`${row.name}  ${row.origin}${row.fabric ? `  fabric ${row.fabric}` : ''}`);
    console.log(`  build   ${b.sha256 ? `${short(b.sha256)} ${b.bytes} bytes${b.lastModified ? `, ${b.lastModified}` : ''}` : `? ${b.error || ''}`}` +
      `${row.commit ? `  git ${row.commit}` : ''}${row.core ? `  @fabric/core ${row.core}` : ''}`);
    const pin = ctx.knownKeys && row.fabric ? ctx.knownKeys.get(String(row.name).toLowerCase()) : null;
    const pinNote = !pin ? '' : (xOnly(row.pubkey) === xOnly(pin.pubkey) ? '  (pinned)' : `  (PINNED ${short(pin.pubkey)}…)`);
    console.log(`  key     ${row.pubkey || '?'}${pinNote}${row.p2pConnections != null ? `  fabric connections ${row.p2pConnections}` : ''}`);
    console.log(`  chain   ${row.network || '?'} height ${row.height == null ? '?' : row.height}  block 1 ${short(row.block1)}`);
    if (row.fabric) console.log(`  dialed by ${row.connected.length ? row.connected.join(', ') : 'nobody yet'}`);
  }
  for (const note of cmp.notes) console.log(`- ${note}`);
  console.log('==========================================\n');
  return cmp;
}

/**
 * Problems that will not clear by waiting: one key wearing two names, or
 * public Hubs that are not on this network's chain. A deposit in that state
 * is not a federation.
 * @param {{ profile: { name: string } }} ctx
 * @param {Array<object>} remotes
 * @returns {string[]}
 */
function structuralRemoteProblems (ctx, remotes = []) {
  const problems = [];
  const shared = (field, label) => {
    const by = new Map();
    for (const r of remotes) {
      const key = r && r[field];
      if (!key) continue;
      const id = String(key).replace(/^0[23]/, '').toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(id)) continue;
      by.set(id, (by.get(id) || []).concat(r.name));
    }
    for (const names of by.values()) {
      if (names.length > 1) problems.push(`${names.join(' and ')} share one ${label}`);
    }
  };
  shared('pubkey', 'Hub key');
  shared('federationPubkey', 'federation key');
  problems.push(...pinnedAttestationProblems(remotes, ctx.knownKeys));
  for (const name of unpinnedRemotes(remotes, ctx.knownKeys)) {
    problems.push(`${name} has no pinned key in ${ctx.knownKeysFile || 'the known keys'}`);
  }
  for (const r of remotes) {
    if (r && r.reachable && r.network && r.network !== ctx.profile.name) {
      problems.push(`${r.name} runs ${r.network}, not ${ctx.profile.name}`);
    }
  }
  const chains = new Map();
  for (const r of remotes) {
    if (r && r.block1) chains.set(r.block1, (chains.get(r.block1) || []).concat(r.name));
  }
  if (chains.size > 1) {
    const short = (s) => String(s).slice(0, 12);
    problems.push(`${chains.size} separate chains (block 1 differs): ` +
      [...chains].map(([hash, names]) => `${short(hash)} (${names.join(', ')})`).join('; '));
  }
  return problems;
}

/**
 * Health gates: every instance up, distinct verified keys, one chain height.
 * @returns {string[]} problems (empty = healthy)
 */
function healthProblems (ctx, health, remotes = []) {
  const problems = structuralRemoteProblems(ctx, remotes)
    .concat(pinnedSessionProblems(health, remotes, ctx.knownKeys));
  for (const r of remotes) {
    if (!r.reachable) problems.push(`${r.name} is unreachable${r.error ? `: ${r.error}` : ''}`);
    else if (r.attestationVerified === false) problems.push(`${r.name} attestation signature does not verify`);
    for (const h of health) {
      if (h.running && r.reachable && !h.fabricPeersPartial && !connectedTo(h, r, remotes)) problems.push(`${h.name} has no Fabric connection to ${r.name} (${r.fabric})`);
    }
  }
  for (const h of health) {
    if (!h.running) problems.push(`${h.name} is not running`);
    else if (!h.pubkey) problems.push(`${h.name} has no peering attestation`);
    else if (h.attestationVerified === false) problems.push(`${h.name} attestation signature does not verify`);
    if (h.running && health.length > 1 && h.fabricPeers === 0 && !h.fabricPeersPartial) problems.push(`${h.name} has no Fabric peer connection`);
  }
  const keys = health.map((h) => h.pubkey).filter(Boolean);
  if (new Set(keys).size !== keys.length) problems.push('instances share an identity key');
  if (ctx.profile.seed) {
    const heights = health.map((h) => h.height).filter((x) => x != null);
    if (heights.length !== health.length) problems.push('some bitcoinds did not answer getblockcount');
    else if (new Set(heights).size > 1) problems.push(`chain heights differ: ${heights.join(', ')}`);
  }
  return problems;
}

async function start (ctx) {
  if (ctx.profile.name === 'mainnet' && process.env.FABRIC_FEDERATION_MAINNET !== '1') {
    throw new Error('mainnet deploy refused: set FABRIC_FEDERATION_MAINNET=1 to confirm');
  }
  const env = net.childEnv(ctx.profile.name);
  const seed = ctx.instances.find((i) => i.name === 'seed');
  if (ctx.knownKeys) console.log(`[deploy] pinning ${ctx.knownKeys.size} public host key(s) from ${ctx.knownKeysFile}`);
  const resolved = await Promise.all(ctx.remotes.map((r) => annotateRemote(r, ctx.profile.name)));
  const remoteDials = sharedListeners(resolved).map((g) => g[0].fabric);
  // Most work wins. Two public chains, or a longer local chain, must not be
  // bridged: this node would replace the shorter one.
  const distinctChains = new Set(resolved.map((r) => r.block1).filter(Boolean));
  let remoteBitcoin = [];
  if (!ctx.additive && distinctChains.size <= 1) {
    remoteBitcoin = [...new Set(resolved.map((r) => r.bitcoinPeer).filter(Boolean))];
  } else if (distinctChains.size > 1) {
    console.warn('[deploy] public Hubs are not one chain; Bitcoin stays disconnected so this node does not replace the shorter chain');
  }
  const remoteHeights = resolved.map((r) => Number(r.height)).filter((n) => Number.isFinite(n));
  const publicTip = remoteHeights.length ? Math.max(...remoteHeights) : null;
  if (remoteBitcoin.length && publicTip != null) {
    for (const instance of ctx.instances) {
      const localTip = tailChainHeight(chainLog(instance.dir, ctx.profile.name));
      if (localTip != null && localTip > publicTip) {
        throw new Error(`${instance.name} is at height ${localTip}, ahead of the public chain at ${publicTip}. Connecting would replace the public chain. Reset this network before joining it.`);
      }
    }
  }
  // Additive: this network keeps its own chain and miner and only adds Fabric peers.
  const ownChain = !ctx.remotes.length || ctx.additive;
  for (const instance of ctx.instances) {
    fs.mkdirSync(instance.dir, { recursive: true });
    const key = net.ensureInstanceKey(instance.dir);
    // Only the seed dials remotes at boot; `redialRemotes` brings the others in one handshake at a time.
    // The others keep them as `redialPeers` so the Hub restores a dropped session on its own.
    const isSeed = instance.name === 'seed';
    const fabricPeers = ctx.instances
      .filter((o) => o.name !== instance.name)
      .map((o) => `127.0.0.1:${o.ports.fabric}`)
      .concat(isSeed ? remoteDials : []);
    const fragment = net.buildFragment({
      network: ctx.profile.name,
      instance,
      dir: instance.dir,
      key,
      seedPort: seed ? seed.ports.btcP2p : null,
      fabricPeers,
      redialPeers: isSeed ? [] : remoteDials,
      // Never mine onto a public chain.
      mine: ownChain,
      // The others sync from the seed. A network with no seed (testnet5) still
      // gets its announced peers, on every instance.
      bitcoinPeers: net.bitcoinPeersFor(ctx.profile, { isSeed, remotePeers: remoteBitcoin })
    });
    net.writeJson(instance.fragmentFile, fragment, 0o600);
  }

  for (const instance of ctx.instances) {
    const pid = net.startDetached(instance.dir, instance.fragmentFile, env);
    console.log(`[deploy] ${instance.name}: pid ${pid}, log ${path.join(instance.dir, 'hub.log')}`);
    await net.waitHttp(instance.ports.http, 180000);
    // First-time setup gates managed bitcoind, so the admin token comes first.
    const token = await net.bootstrapAdmin(instance.ports.http, instance.label, instance.tokenFile, {
      network: ctx.profile.name,
      listen: instance.name === 'seed',
      prune: ctx.profile.prune || 0
    });
    if (token) console.log(`[deploy] ${instance.name}: admin token → ${instance.tokenFile}`);
    else if (net.refreshAdminToken(net.ensureInstanceKey(instance.dir), instance.tokenFile, ctx.profile.name)) {
      console.log(`[deploy] ${instance.name}: admin token re-signed for its current identity key → ${instance.tokenFile}`);
    }
    await net.waitBitcoinOnline(instance.ports.http, 240000);
  }

  if (seed && ownChain) await matureSeed(ctx, seed);

  let health = [];
  let remotes = [];
  let problems = [];
  const t0 = Date.now();
  const waitMs = ctx.remotes.length ? 300000 : 120000;
  while (Date.now() - t0 < waitMs) {
    [health, remotes] = await Promise.all([
      Promise.all(ctx.instances.map((i) => instanceHealth(ctx, i))),
      Promise.all(ctx.remotes.map(remoteHealth))
    ]);
    problems = healthProblems(ctx, health, remotes);
    const structural = new Set(structuralRemoteProblems(ctx, remotes)
      .concat(pinnedSessionProblems(health, remotes, ctx.knownKeys)));
    if (!problems.filter((p) => !structural.has(p)).length) break;
    await redialRemotes(ctx, health, remotes);
    await net.sleep(3000);
  }
  await writeProfile(ctx, health, remotes);
  printHealth(ctx, health);
  if (ctx.remotes.length) await printPlaynet(ctx, health, remotes);
  if (problems.length) {
    throw new Error(`health checks failed:\n  - ${problems.join('\n  - ')}`);
  }
  console.log('[deploy] all health checks passed');
}

const lastRedial = new Map();
const dialingSince = new Map();

/**
 * Hub does not redial a configured peer whose first dial failed, so ask again
 * (`AddPeer`): one handshake in flight per listener (concurrent handshakes stall
 * a busy public Hub), each instance at most every 90 s. A dial unanswered for
 * 60 s stops holding the slot.
 */
async function redialRemotes (ctx, health, remotes) {
  for (const group of sharedListeners(remotes)) {
    const target = group[0];
    const keyOf = (h) => `${h.name} ${listenerKeys(target).join(',') || target.fabric}`;
    const inFlight = health.some((h) => {
      if (!connectedTo(h, target, remotes, 'fabricDialing')) {
        dialingSince.delete(keyOf(h));
        return false;
      }
      if (!dialingSince.has(keyOf(h))) dialingSince.set(keyOf(h), Date.now());
      return Date.now() - dialingSince.get(keyOf(h)) < 60000;
    });
    if (inFlight) continue;
    for (const h of health) {
      if (!h.running || connectedTo(h, target, remotes)) continue;
      const key = keyOf(h);
      if (Date.now() - (lastRedial.get(key) || 0) < 90000) continue;
      lastRedial.set(key, Date.now());
      const instance = ctx.instances.find((i) => i.name === h.name);
      try {
        await net.httpJson(instance.ports.http, 'POST', '/services/rpc', {
          jsonrpc: '2.0', id: 1, method: 'AddPeer', params: [target.fabric]
        }, {}, 5000);
      } catch (_) {}
      return;
    }
  }
}

/** Regtest: mine to the seed until coinbase is spendable so the Beacon has fees. */
async function matureSeed (ctx, seed) {
  try {
    const height = await bitcoinCli(ctx.profile.name, seed, seed.dir, ['getblockcount']);
    if (Number(height) >= 101) return;
    const wallets = await bitcoinCli(ctx.profile.name, seed, seed.dir, ['listwallets']);
    const walletArgs = Array.isArray(wallets) && wallets.length ? [`-rpcwallet=${wallets[0]}`] : [];
    const address = await bitcoinCli(ctx.profile.name, seed, seed.dir, walletArgs.concat(['getnewaddress']));
    await bitcoinCli(ctx.profile.name, seed, seed.dir, ['generatetoaddress', String(101 - Number(height)), address]);
    console.log(`[deploy] seed: mined to height 101 (${address})`);
  } catch (err) {
    console.warn('[deploy] seed: could not pre-mine:', err.message);
  }
}

async function stop (ctx) {
  for (const instance of ctx.instances.slice().reverse()) {
    const stopped = await net.stopDetached(instance.dir);
    const bitcoinds = await net.stopBitcoind(instance.dir);
    console.log(`[deploy] ${instance.name}: ${stopped ? 'stopped' : 'not running'}${bitcoinds ? `; stopped ${bitcoinds} leftover bitcoind` : ''}`);
  }
}

async function reset (ctx, opts) {
  await stop(ctx);
  for (const instance of ctx.instances) {
    if (!fs.existsSync(instance.dir)) continue;
    for (const entry of fs.readdirSync(instance.dir)) {
      if (!opts.keys && entry === 'key.json') continue;
      fs.rmSync(path.join(instance.dir, entry), { recursive: true, force: true });
    }
    console.log(`[deploy] ${instance.name}: reset${opts.keys ? ' (keys removed)' : ''}`);
  }
  try { fs.unlinkSync(ctx.profileFile); } catch (_) {}
}

async function status (ctx, opts) {
  const [health, remotes] = await Promise.all([
    Promise.all(ctx.instances.map((i) => instanceHealth(ctx, i))),
    Promise.all(ctx.remotes.map(remoteHealth))
  ]);
  if (health.some((h) => h.running)) await writeProfile(ctx, health, remotes);
  const problems = healthProblems(ctx, health, remotes);
  if (opts.json) {
    const playnet = ctx.remotes.length ? await playnetComparison(ctx, health, remotes) : null;
    console.log(JSON.stringify({ network: ctx.profile.name, instances: health, remotes, playnet, problems }, null, 2));
    if (problems.length) process.exitCode = 1;
    return;
  }
  printHealth(ctx, health);
  if (ctx.remotes.length) await printPlaynet(ctx, health, remotes);
  if (problems.length) {
    console.log(`Problems:\n  - ${problems.join('\n  - ')}`);
    process.exitCode = 1;
  }
}

async function main () {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.command === 'help') return usage();
  if (!opts.local) {
    usage();
    throw new Error('only --local deploys are implemented; remote hosts reuse the same instance layout later');
  }
  const ctx = context(opts);
  switch (opts.command) {
    case 'start': return start(ctx);
    case 'status': return status(ctx, opts);
    case 'stop': return stop(ctx);
    case 'restart':
      await stop(ctx);
      return start(ctx);
    case 'reset': return reset(ctx, opts);
    default:
      usage();
      throw new Error(`unknown command: ${opts.command}`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[deploy]', err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = {
  PLAYNET_HUBS,
  parseArgs,
  parseRemote,
  peerHost,
  sharedListeners,
  connectedTo,
  context,
  healthProblems,
  structuralRemoteProblems,
  knownKeysFromDocument,
  loadKnownKeys,
  pinnedAttestationProblems,
  pinnedSessionProblems,
  chooseBitcoinPeer,
  tailChainHeight,
  bitcoinCli,
  start,
  stop,
  reset
};

/**
 * DNS plus the Bitcoin port and chain tip a remote Hub is actually on.
 * @param {{ name: string, host: string, http: string, fabric: string }} remote
 * @param {string} network
 */
async function annotateRemote (remote, network) {
  const out = Object.assign({}, remote, {
    addresses: [],
    bitcoinPeer: null,
    block1: null,
    height: null,
    network: null
  });
  try {
    out.addresses = (await dns.lookup(remote.host, { all: true })).map((a) => a.address);
  } catch (_) {}
  const fallback = BITCOIN_P2P_PORTS[network] || null;
  try {
    const btc = (await fetchJson(`${remote.http}/services/bitcoin`)).body || {};
    out.network = btc.network || null;
    out.height = btc.height != null ? btc.height : (btc.blockchain && btc.blockchain.blocks);
    out.bitcoinPeer = chooseBitcoinPeer(remote.host, btc.networkInfo && btc.networkInfo.localaddresses, fallback);
    const b1 = await fetchJson(`${remote.http}/services/bitcoin`, {
      method: 'POST',
      body: { jsonrpc: '2.0', id: 1, method: 'getblockhash', params: [1] }
    });
    out.block1 = (b1.body && typeof b1.body.result === 'string') ? b1.body.result : null;
  } catch (_) {
    out.bitcoinPeer = fallback ? `${remote.host}:${fallback}` : null;
  }
  return out;
}
