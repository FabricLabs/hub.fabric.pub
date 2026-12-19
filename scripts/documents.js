#!/usr/bin/env node
'use strict';

/**
 * Sell and buy documents between Hubs from the command line (document exchanges).
 *
 *   node scripts/documents.js publish  --file <path> | --text <string> [--name n] [--mime m] --price <sats> --instance seller
 *   node scripts/documents.js publish  --id <documentId> --price <sats> --instance owner     (re-list a bought copy)
 *   node scripts/documents.js list     --instance <name>
 *   node scripts/documents.js refresh  --instance buyer [--wait 10]   (ask connected peers for their listings)
 *   node scripts/documents.js offers   [documentId] --instance buyer
 *   node scripts/documents.js buy      <documentId> --instance buyer [--from <seller instance|origin>] [--via <relay>] [--max <sats>] [--budget <sats>] [--wait 120]
 *   node scripts/documents.js exchanges --instance <name>   (unfinished exchanges and seller HTLC claims)
 *
 * A priced document is sold through a document exchange: the buyer opens it,
 * the seller quotes the blobs re-keyed for that buyer, the buyer funds an HTLC
 * to the quoted payment hash, the seller checks the funding and reveals the
 * secret, and claims the HTLC with it. `buy` hands the document to this Hub's
 * market agent (it must be on: `settings.market.agent.enable`, never mainnet),
 * which opens the exchange, pays from the Hub wallet within its budget, and
 * stores the document once it opens. `--from` asks that seller for its
 * inventory first (`--via` routes the request through a connected relay Hub);
 * `--budget` raises the agent's budget; `--max` caps this purchase.
 * Target a Hub with `--hub <origin> --token-file <path>` or `--instance <name>
 * [--network regtest]` from the deploy profile. Add `--json` for raw output.
 */

const fs = require('fs');
const path = require('path');
const net = require('./lib/localNetwork');

const COMMANDS = ['publish', 'list', 'refresh', 'offers', 'buy', 'exchanges', 'help'];

function parseArgs (argv) {
  const out = { command: 'help', positional: [], network: 'regtest', json: false };
  const takes = new Set(['--hub', '--token-file', '--instance', '--network', '--root', '--file', '--text', '--name', '--mime', '--price', '--id', '--from', '--via', '--wait', '--max', '--budget']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--help' || a === '-h') out.command = 'help';
    else if (takes.has(a)) {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${a} needs a value`);
      out[a.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = value;
    } else if (a.startsWith('--')) {
      throw new Error(`unknown option ${a}`);
    } else if (out.positional.length === 0 && out.command === 'help' && COMMANDS.includes(a)) {
      out.command = a;
    } else {
      out.positional.push(a);
    }
  }
  return out;
}

function profileInstance (args, name) {
  const root = net.networkRoot(args.network, args.root);
  const profile = net.readJson(path.join(root, 'network-profile.json'));
  if (!profile) throw new Error(`no network profile under ${root}; run npm run deploy first`);
  const inst = (profile.instances || []).find((x) => x.name === name);
  if (!inst) throw new Error(`no instance ${name} (have ${(profile.instances || []).map((x) => x.name).join(', ')})`);
  return inst;
}

/** This Hub (admin token required). */
function target (args) {
  if (args.instance) {
    const inst = profileInstance(args, args.instance);
    return { hub: inst.http, token: fs.readFileSync(inst.adminTokenFile, 'utf8').trim() };
  }
  if (!args.hub) throw new Error('pass --hub <origin> or --instance <name>');
  let token = process.env.FABRIC_HUB_ADMIN_TOKEN || '';
  if (args.tokenFile) token = fs.readFileSync(args.tokenFile, 'utf8').trim();
  if (!token) throw new Error('pass --token-file <path> or set FABRIC_HUB_ADMIN_TOKEN');
  return { hub: String(args.hub).replace(/\/+$/, ''), token };
}

/** Another Hub, spoken to without a token. */
function remote (args, spec) {
  if (/^https?:\/\//.test(spec)) return { hub: String(spec).replace(/\/+$/, ''), token: null };
  return { hub: profileInstance(args, spec).http, token: null };
}

async function rpc (t, method, params = {}, positional = null) {
  const auth = t.token ? { adminToken: t.token } : {};
  const res = await fetch(`${t.hub}/services/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: positional || [{ ...auth, ...params }] }),
    signal: AbortSignal.timeout(60000)
  });
  const body = await res.json().catch(() => ({}));
  if (body.error) throw new Error(body.error.message || JSON.stringify(body.error));
  const result = body.result;
  if (!result || result.status === 'error') {
    const err = new Error((result && result.message) || `${method} failed (HTTP ${res.status})`);
    err.result = result;
    throw err;
  }
  return result;
}

/** Admin request to this Hub's market agent (`/services/market/agent…`). */
async function agent (t, method, suffix, body) {
  const res = await fetch(`${t.hub}/services/market/agent${suffix}`, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${t.token}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(60000)
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((out && (out.error || out.message)) || `market agent: HTTP ${res.status}`);
  return out;
}

function sats (n) {
  return `${Number(n || 0).toLocaleString()} sats`;
}

async function waitFor (seconds, fn) {
  const until = Date.now() + Math.max(0, Number(seconds) || 0) * 1000;
  for (;;) {
    const found = await fn();
    if (found || Date.now() >= until) return found;
    await net.sleep(2000);
  }
}

async function peerId (args, spec, t) {
  if (/^id1[0-9a-z]+$/.test(spec) || /^0[23][0-9a-fA-F]{64}$/.test(spec)) return spec;
  if (t && /^https?:\/\//.test(spec)) {
    // A public Hub's Peer key need not be the key it reports over HTTP; use the id this Hub is connected to.
    const host = new URL(spec).hostname;
    const listed = await rpc(t, 'ListPeers', {}, []).catch(() => ({}));
    const peers = Array.isArray(listed.peers) ? listed.peers : Object.values(listed.peers || {});
    const match = peers.find((p) => p && p.status === 'connected' && /^id1/.test(p.id || '') &&
      String(p.address || '').split(':')[0] === host);
    if (match) return match.id;
  }
  const s = await rpc(remote(args, spec), 'GetNetworkStatus', {}, []);
  const id = s.fabricIdentityId || s.fabricPeerId;
  if (!id) throw new Error(`${spec} reports no Fabric identity`);
  return id;
}

async function buy (args, t) {
  const documentId = args.positional[0];
  if (!documentId) throw new Error('buy <documentId> [--from <seller instance|origin>]');
  const log = (line) => { if (!args.json) console.log(line); };
  const wait = args.wait != null ? Number(args.wait) : 120;

  const status = await agent(t, 'GET', '');
  if (!status.available) throw new Error(`the market agent is ${status.reason || 'unavailable'} (settings.market.agent.enable, off mainnet)`);
  if (args.budget != null) {
    await agent(t, 'PUT', '', { budgetSats: Number(args.budget) });
    log(`budget ${sats(args.budget)}`);
  }
  if (args.from) {
    const seller = remote(args, args.from);
    const sellerStatus = await rpc(seller, 'GetNetworkStatus', {}, []);
    if (!sellerStatus.fabricIdentityId) throw new Error('the seller Hub does not report fabricIdentityId (update it)');
    const via = args.via ? await peerId(args, args.via, t) : null;
    await rpc(t, 'RequestPeerInventory', {}, [via || sellerStatus.fabricIdentityId, 'documents', {
      ...(via ? { inventoryTarget: sellerStatus.fabricIdentityId } : {})
    }]);
    log(`asked ${args.from}${via ? ` via ${args.via}` : ''} for its inventory`);
  }
  const want = await agent(t, 'POST', '/wants', { documentId, ...(args.max != null ? { maxSats: Number(args.max) } : {}) });
  log(`wanted ${documentId}${want.want && want.want.maxSats != null ? `  up to ${sats(want.want.maxSats)}` : ''}`);

  let held = null;
  await waitFor(wait, async () => {
    const r = await rpc(t, 'ListDocuments').catch(() => ({ documents: [] }));
    held = (r.documents || []).find((d) => d.local !== false && (d.id === documentId || d.boughtAs === documentId)) || null;
    return !!held;
  });
  if (!held) {
    const now = await agent(t, 'GET', '').catch(() => ({}));
    throw new Error(`not bought within ${wait}s; the agent keeps trying (status: ${JSON.stringify(now.wants || now).slice(0, 400)})`);
  }
  const result = { documentId, id: held.id, name: held.name, bytes: held.size, matchesId: held.id === documentId };
  if (args.json) return console.log(JSON.stringify(result, null, 2));
  log(`bought ${result.name}  ${result.bytes} bytes  stored as ${result.id}${result.matchesId ? '  (matches the id)' : ''}`);
}

async function main () {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === 'help') {
    const lines = fs.readFileSync(__filename, 'utf8').split('\n');
    console.log(lines.slice(4, lines.indexOf(' */')).map((l) => l.replace(/^ \* ?/, '')).join('\n'));
    return;
  }
  const t = target(args);
  const out = (value, print) => (args.json ? console.log(JSON.stringify(value, null, 2)) : print(value));

  switch (args.command) {
    case 'publish': {
      if (args.id && args.price != null) {
        const r = await rpc(t, 'PublishDocument', { id: args.id, purchasePriceSats: Number(args.price) });
        const d = r.document || {};
        return out({ id: args.id, name: d.name || null, purchasePriceSats: Number(args.price) },
          (x) => console.log(`published ${x.id}${x.name ? `  ${x.name}` : ''}  ${sats(x.purchasePriceSats)}`));
      }
      if ((!args.file && args.text == null) || args.price == null) throw new Error('publish --file <path> | --text <string> --price <sats>');
      const content = args.file ? fs.readFileSync(args.file) : Buffer.from(String(args.text));
      const created = await rpc(t, 'CreateDocument', {
        name: args.name || (args.file ? path.basename(args.file) : 'note.txt'),
        mime: args.mime || (args.file ? 'application/octet-stream' : 'text/plain'),
        contentBase64: content.toString('base64')
      });
      const id = created.document.id;
      await rpc(t, 'PublishDocument', { id, purchasePriceSats: Number(args.price) });
      return out({ id, name: created.document.name, size: created.document.size, purchasePriceSats: Number(args.price) },
        (d) => console.log(`published ${d.id}  ${d.name}  ${d.size} bytes  ${sats(d.purchasePriceSats)}`));
    }
    case 'list': {
      const r = await rpc(t, 'ListDocuments');
      return out(r.documents, (docs) => {
        if (!docs.length) console.log('no documents');
        for (const d of docs) {
          console.log(`${d.id}  ${d.name}  ${d.size} bytes${d.published ? `  published ${sats(d.purchasePriceSats)}` : ''}${d.local === false ? '  (peer offer)' : ''}`);
        }
      });
    }
    case 'offers': {
      const r = await rpc(t, 'ListDocumentOffers', args.positional[0] ? { documentId: args.positional[0] } : {});
      return out(r.offers, (offers) => {
        if (!offers.length) console.log('no offers');
        for (const o of offers) {
          console.log(`${o.documentId}  ${o.name}  ${sats(o.purchasePriceSats)}  from ${o.peerAlias || o.peerAddress || o.peerPubkey}${o.exchange ? '  (exchange)' : ''}`);
        }
      });
    }
    case 'refresh': {
      const r = await rpc(t, 'RefreshDocumentMarket', {}, []);
      if (!r.requested && r.message) throw new Error(r.message);
      await net.sleep(Math.max(0, Number(args.wait != null ? args.wait : 10)) * 1000);
      const listed = await rpc(t, 'ListDocumentOffers');
      return out({ requested: r.requested, offers: listed.offers }, (x) => {
        console.log(`asked ${x.requested} peer(s)`);
        for (const o of x.offers) console.log(`${o.documentId}  ${o.name}  ${sats(o.purchasePriceSats)}  from ${o.peerAlias || o.peerAddress || o.peerPubkey}`);
      });
    }
    case 'buy':
      return buy(args, t);
    case 'exchanges': {
      const r = await rpc(t, 'ListDocumentExchanges');
      return out({ exchanges: r.exchanges, claims: r.claims }, (x) => {
        if (!x.exchanges.length && !x.claims.length) console.log('no exchanges');
        for (const e of x.exchanges) console.log(`${e.exchangeId}  ${e.role}  ${e.status}  ${e.documentId || ''}  ${e.priceSats != null ? sats(e.priceSats) : ''}  peer ${e.peer}`);
        for (const c of x.claims) {
          const state = c.claimConfirmed ? 'claimed' : c.claimAbandoned ? 'abandoned' : c.claimTxid ? 'claim sent' : c.revealedAt ? 'revealed' : 'checking funding';
          console.log(`${c.exchangeId}  ${state}  ${sats(c.amountSats)}  funded ${c.txid}:${c.vout}${c.claimTxid ? `  claim ${c.claimTxid}` : ''}${c.pending || c.claimError ? `  (${c.pending || c.claimError})` : ''}`);
        }
      });
    }
    default:
      throw new Error(`unknown command ${args.command}`);
  }
}

main().catch((err) => {
  console.error(`[DOCUMENTS] ${err && err.message ? err.message : err}`);
  process.exit(1);
});
