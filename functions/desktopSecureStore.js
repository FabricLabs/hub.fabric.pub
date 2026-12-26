'use strict';

/**
 * @fileoverview Small encrypted key/value file for the Electron desktop shell. The main process
 * passes Electron `safeStorage` (OS keychain / DPAPI / libsecret) as `encrypt` / `decrypt`; the
 * renderer reaches it only through the preload `fabricDesktop.secureStore` bridge.
 * Electron 45's async `safeStorage` is used: `encrypt` / `decrypt` may return promises, and
 * `decrypt` may return `{ result, shouldReEncrypt }` so a rotated key is written back.
 */

const fs = require('fs');
const path = require('path');
const DESKTOP_SECURE_KEYS = require('./desktopSecureKeys');
/** @private */
const MAX_VALUE_BYTES = 16 * 1024;

/**
 * @param {*} value
 * @returns {Promise<*>}
 * @private
 */
async function settle (value) {
  return await value;
}

/**
 * Normalize a decrypt result from a test stand-in (plain string) or Electron
 * `decryptStringAsync` (`{ result, shouldReEncrypt }`).
 * @param {*} decrypted
 * @returns {{ text: string, shouldReEncrypt: boolean }}
 * @private
 */
function plaintextFromDecrypt (decrypted) {
  if (decrypted && typeof decrypted === 'object' && typeof decrypted.result === 'string') {
    return { text: decrypted.result, shouldReEncrypt: !!decrypted.shouldReEncrypt };
  }
  return { text: String(decrypted == null ? '' : decrypted), shouldReEncrypt: false };
}

/**
 * @param {Object} opts
 * @param {string} opts.filePath
 * @param {function(string): (Buffer|Promise<Buffer>)} opts.encrypt
 * @param {function(Buffer): (string|{result: string, shouldReEncrypt?: boolean}|Promise<string|{result: string, shouldReEncrypt?: boolean}>)} opts.decrypt
 * @param {string[]} [opts.keys] allowed keys (default {@link DESKTOP_SECURE_KEYS})
 */
function createDesktopSecureStore (opts = {}) {
  const filePath = opts.filePath;
  const allowed = new Set(opts.keys || DESKTOP_SECURE_KEYS);

  function assertKey (key) {
    if (!allowed.has(String(key || ''))) throw new Error(`Not a desktop secure key: ${key}`);
  }

  function readAll () {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function writeAll (data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  }

  async function writeSealed (key, value) {
    const v = String(value == null ? '' : value);
    if (Buffer.byteLength(v, 'utf8') > MAX_VALUE_BYTES) throw new Error('Secure value is too large');
    const data = readAll();
    data[key] = Buffer.from(await settle(opts.encrypt(v))).toString('base64');
    writeAll(data);
  }

  return {
    /**
     * @param {string} key
     * @returns {Promise<string>} '' when absent or unreadable (e.g. keychain reset)
     */
    async get (key) {
      assertKey(key);
      const sealed = readAll()[key];
      if (typeof sealed !== 'string' || !sealed) return '';
      try {
        const { text, shouldReEncrypt } = plaintextFromDecrypt(await settle(opts.decrypt(Buffer.from(sealed, 'base64'))));
        if (shouldReEncrypt && text) {
          try { await writeSealed(key, text); } catch (_) {}
        }
        return text;
      } catch (_) {
        return '';
      }
    },

    /**
     * @param {string} key
     * @param {string} value
     * @returns {Promise<void>}
     */
    async set (key, value) {
      assertKey(key);
      await writeSealed(key, value);
    },

    /**
     * @param {string} key
     * @returns {Promise<void>}
     */
    async remove (key) {
      assertKey(key);
      const data = readAll();
      if (!Object.prototype.hasOwnProperty.call(data, key)) return;
      delete data[key];
      writeAll(data);
    }
  };
}

module.exports = {
  DESKTOP_SECURE_KEYS,
  createDesktopSecureStore
};
