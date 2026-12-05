'use strict';

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

/**
 * Setup checks shared by the Hub web flow and `hub setup`.
 * Rows are `{ id, label, required, ok, detail }`.
 * Bitcoin Core is always required. Core Lightning is required only on
 * platforms that can run it. Tor and the Fabric environment are reported
 * before setup steps run. Connection attempts are included in the detail.
 */

const BITCOIN_RPC_PORTS = [18443, 8332, 18332, 38332];
const LIGHTNING_PORT = 9735;
const TOR_PORTS = [9050, 9051];

function torOnPath (binary) {
  const result = spawnSync(binary || 'tor', ['--version'], { stdio: 'ignore' });
  return !result.error;
}

function torSystemCheck (probe) {
  const installed = typeof probe === 'boolean'
    ? probe
    : (probe && typeof probe.installed === 'boolean' ? probe.installed : torOnPath(probe && probe.binary));
  return {
    id: 'tor',
    label: 'Tor',
    required: false,
    ok: !!installed,
    detail: installed ? 'Installed' : 'Optional. Not installed'
  };
}

function fabricWalletPath (home) {
  return path.join(home || process.env.HOME || os.homedir(), '.fabric', 'wallet.json');
}

/**
 * Public view of `fabric setup`. A sealed wallet counts as configured.
 * The row never includes key material or the full path.
 * @param {object} [probe]
 * @returns {{ id: string, label: string, required: boolean, ok: boolean, detail: string }}
 */
function fabricSystemCheck (probe = {}) {
  const walletPath = probe.walletPath || fabricWalletPath(probe.home);
  let text = null;
  try {
    if (!fs.existsSync(walletPath)) {
      return {
        id: 'fabric',
        label: 'Fabric',
        required: false,
        ok: false,
        detail: 'Not configured. Run fabric setup'
      };
    }
    text = fs.readFileSync(walletPath, 'utf8');
  } catch (err) {
    return {
      id: 'fabric',
      label: 'Fabric',
      required: false,
      ok: false,
      detail: 'Wallet file is unreadable'
    };
  }
  if (!String(text || '').trim()) {
    return {
      id: 'fabric',
      label: 'Fabric',
      required: false,
      ok: false,
      detail: 'Wallet file is empty. Run fabric setup'
    };
  }
  let doc = null;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    return {
      id: 'fabric',
      label: 'Fabric',
      required: false,
      ok: false,
      detail: 'Wallet file is unreadable'
    };
  }
  const sealed = !!(doc && (
    doc.passwordProtected === true ||
    doc.format === 'aes-256-gcm-pbkdf2-sha256' ||
    doc.format === 'aes-256-gcm-argon2id'
  ));
  return {
    id: 'fabric',
    label: 'Fabric',
    required: false,
    ok: true,
    detail: sealed ? 'Configured (sealed)' : 'Configured'
  };
}

function systemChecksFromBinariesStatus (status = {}, tor) {
  const bitcoin = status.bitcoin || {};
  const lightning = status.lightning || {};
  const lightningRequired = lightning.supported !== false;
  return [
    {
      id: 'bitcoin',
      label: 'Bitcoin Core',
      required: true,
      ok: !!bitcoin.installed,
      detail: bitcoin.installed
        ? (bitcoin.version ? `Installed (${bitcoin.version})` : 'Installed')
        : 'Bitcoin Core is not installed'
    },
    {
      id: 'lightning',
      label: 'Core Lightning',
      required: lightningRequired,
      ok: !lightningRequired || !!lightning.installed,
      detail: lightningRequired
        ? (lightning.installed
          ? (lightning.version ? `Installed (${lightning.version})` : 'Installed')
          : 'Core Lightning is not installed')
        : (lightning.reason || 'Not used on this system')
    },
    torSystemCheck(tor)
  ];
}

function probeTcp (host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: host, port: port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function anyPortOpen (ports, probe, timeoutMs) {
  const results = await Promise.all(ports.map((port) => probe('127.0.0.1', port, timeoutMs)));
  return results.some(Boolean);
}

function withConnection (row, connected) {
  if (!row) return row;
  if (row.id === 'bitcoin') {
    if (!row.ok) return row;
    return Object.assign({}, row, {
      detail: connected ? 'Installed. Connected' : 'Installed. Not accepting connections'
    });
  }
  if (row.id === 'lightning') {
    if (!row.required || !row.ok) return row;
    return Object.assign({}, row, {
      detail: connected ? 'Installed. Connected' : 'Installed. Not accepting connections'
    });
  }
  if (row.id === 'tor') {
    if (connected) {
      return Object.assign({}, row, { ok: true, detail: 'Connected' });
    }
    if (row.ok) {
      return Object.assign({}, row, { detail: 'Installed. Not accepting connections' });
    }
    return row;
  }
  return row;
}

/**
 * Binary checks plus a short local connection attempt, then the Fabric environment.
 * @param {object} [status] getManagedBinariesStatus()
 * @param {object} [options]
 * @returns {Promise<object[]>}
 */
async function collectHubSystemChecks (status = {}, options = {}) {
  const timeoutMs = options.timeoutMs || 400;
  const probe = options.probeTcp || probeTcp;
  const [bitcoinUp, lightningUp, torUp] = await Promise.all([
    anyPortOpen(BITCOIN_RPC_PORTS, probe, timeoutMs),
    anyPortOpen([LIGHTNING_PORT], probe, timeoutMs),
    anyPortOpen(TOR_PORTS, probe, timeoutMs)
  ]);
  const connected = { bitcoin: bitcoinUp, lightning: lightningUp, tor: torUp };
  const rows = systemChecksFromBinariesStatus(status, options.torInstalled).map((row) => {
    return withConnection(row, !!connected[row.id]);
  });
  rows.push(fabricSystemCheck(options.fabric || {}));
  return rows;
}

function formatSystemCheckReport (checks) {
  const lines = ['System check:'];
  for (const row of checks || []) {
    const state = row.ok ? 'ready' : (row.required ? 'missing' : 'not required');
    lines.push(`  ${row.label}: ${state}${row.detail ? ' — ' + row.detail : ''}`);
  }
  return lines.join('\n');
}

/**
 * Missing required binaries block `hub setup` only when this run will not
 * download them. `--no-binaries` does not download. An external bitcoind
 * (`--bitcoin-rpc`) satisfies Bitcoin without a local binary. Lightning
 * blocks only when this run asked for `--lightning`.
 * @param {object[]} checks
 * @param {object} [flags]
 * @returns {string|null}
 */
function setupBlockedBySystemChecks (checks, flags = {}) {
  const externalBitcoin = !!flags['bitcoin-rpc'];
  const willDownload = flags.binaries !== false && !externalBitcoin;
  if (willDownload) return null;
  const failing = (checks || []).filter((row) => {
    if (!row || !row.required || row.ok) return false;
    if (row.id === 'bitcoin' && externalBitcoin) return false;
    if (row.id === 'lightning' && !flags.lightning) return false;
    return true;
  });
  if (!failing.length) return null;
  return 'System check failed before setup:\n' + failing.map((row) => {
    return `  ${row.label}: ${row.detail || 'not ready'}`;
  }).join('\n');
}

module.exports = {
  BITCOIN_RPC_PORTS,
  systemChecksFromBinariesStatus,
  torSystemCheck,
  torOnPath,
  fabricSystemCheck,
  collectHubSystemChecks,
  formatSystemCheckReport,
  setupBlockedBySystemChecks
};
