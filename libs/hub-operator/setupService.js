'use strict';

/**
 * First-time setup service for Hub.
 * Signs an admin token at process startup, and again when first-time setup is
 * saved if startup did not sign one. The token is not written into Hub STATE.
 * Verifies admin auth via Token.verifySigned, and supports token refresh.
 */

const Token = require('@fabric/core/types/token');

const STATE_FILE = 'STATE';
const SETTINGS_KEY = 'settings';
const GLOBAL_SETTINGS = [
  'NODE_NAME',
  'NODE_PERSONALITY',
  'NODE_TEMPERATURE',
  'NODE_GOALS',
  'IS_CONFIGURED',
  'BITCOIN_NETWORK',
  'BITCOIN_MANAGED',
  'BITCOIN_HOST',
  'BITCOIN_RPC_PORT',
  'BITCOIN_USERNAME',
  'BITCOIN_PASSWORD',
  'BITCOIN_PRESET',
  'BITCOIN_PRUNE',
  'BITCOIN_TXINDEX',
  'BITCOIN_TXRELAY',
  'BITCOIN_DBCACHE',
  'BITCOIN_LISTEN',
  'BITCOIN_MAXCONNECTIONS',
  'BITCOIN_MAXUPLOADTARGET',
  'LIGHTNING_MANAGED',
  'LIGHTNING_SOCKET',
  'DISK_ALLOCATION_MB',
  'COST_PER_BYTE_SATS',
  /** When true, hub HTTP binds 0.0.0.0; when false, 127.0.0.1 (unless FABRIC_HUB_INTERFACE / INTERFACE is set). Changing via PUT rebinds the listener at runtime when env does not override. */
  'HTTP_SHARED_MODE',
  /** Tor onion service (`functions/hubTor.js`); changing one via PUT restarts it. */
  'TOR_ENABLE',
  'TOR_MODE',
  'TOR_CONTROL_PORT',
  'TOR_ADVERTISE'
];

/** Setting names that must not leave the Hub over unauthenticated GET /settings. */
const SECRET_SETTING_NAMES = new Set(['BITCOIN_PASSWORD']);

/**
 * Setup service for Hub first-time configuration.
 */
class SetupService {
  constructor (settings = {}) {
    this.settings = Object.assign({
      fs: null,
      key: null,
      state: null
    }, settings);
    this.fs = this.settings.fs;
    this._rootKey = this.settings.key;
    this._state = this.settings.state;
    /** Token signed at startup, returned again when setup is saved. Not in STATE. */
    this._startupAdminToken = null;
  }

  /**
   * Get setup status. Returns { configured, needsSetup }.
   * @returns {{configured: boolean, needsSetup: boolean}}
   */
  getSetupStatus () {
    const settings = this._loadSettings();
    const isConfigured = settings.IS_CONFIGURED === true || settings.IS_CONFIGURED === 'true';
    return {
      configured: !!isConfigured,
      needsSetup: !isConfigured
    };
  }

  _loadStateContent () {
    if (this._state && typeof this._state === 'object') return this._state;
    if (!this.fs) return {};
    const raw = this.fs.readFile(STATE_FILE);
    if (!raw) return {};
    try {
      return typeof raw === 'string' ? JSON.parse(raw) : JSON.parse(raw.toString('utf8'));
    } catch {
      return {};
    }
  }

  async _saveStateContent (content) {
    if (!this.fs) throw new Error('Filesystem not available');
    if (this._state && typeof this._state === 'object' && content !== this._state) {
      Object.assign(this._state, content);
    }
    await this.fs.publish(STATE_FILE, JSON.stringify(content, null, '  '));
  }

  /**
   * Load settings from filesystem.
   * @returns {Object}
   */
  _loadSettings () {
    const state = this._loadStateContent();
    // Literal property access (avoid eslint-plugin-security object-injection on SETTINGS_KEY).
    const root = state && typeof state === 'object' ? state.settings : null;
    if (!root || typeof root !== 'object') return {};
    return root;
  }

  /**
   * Save settings to filesystem.
   * @param {Object} settings
   */
  async _saveSettings (settings) {
    const state = this._loadStateContent();
    state.settings = settings;
    await this._saveStateContent(state);
  }

  /**
   * Drop secret setting values unless the caller presented a valid admin token.
   * @param {string} name
   * @param {*} value
   * @param {boolean} isAdmin
   * @returns {*}
   */
  redactSettingValue (name, value, isAdmin) {
    if (isAdmin) return value;
    if (SECRET_SETTING_NAMES.has(String(name))) {
      if (value == null || value === '') return value;
      return '';
    }
    return value;
  }

  /**
   * @param {Object} settings
   * @param {boolean} isAdmin
   * @returns {Object}
   */
  redactSettingsForHttp (settings, isAdmin) {
    const src = settings && typeof settings === 'object' ? settings : {};
    const pairs = [];
    for (const [name, value] of Object.entries(src)) {
      pairs.push([name, this.redactSettingValue(name, value, isAdmin)]);
    }
    return Object.fromEntries(pairs);
  }

  /**
   * List all settings.
   * @returns {Object} Map of name -> value
   */
  listSettings () {
    const settings = this._loadSettings();
    const pairs = [];
    for (const [name, raw] of Object.entries(settings)) {
      let value = raw;
      if (value !== undefined && typeof value === 'string') {
        try {
          value = JSON.parse(value);
        } catch {
          // keep as string
        }
      }
      pairs.push([name, value]);
    }
    return Object.fromEntries(pairs);
  }

  /**
   * Get a setting value.
   * @param {string} name
   * @returns {*} Value or undefined
   */
  getSetting (name) {
    const settings = this._loadSettings();
    const key = String(name);
    const hit = Object.entries(settings).find((entry) => entry[0] === key);
    if (!hit) return undefined;
    let value = hit[1];
    if (value !== undefined && typeof value === 'string') {
      try {
        value = JSON.parse(value);
      } catch {
        // keep as string
      }
    }
    return value;
  }

  /**
   * Set a setting value.
   * @param {string} name
   * @param {*} value
   */
  async setSetting (name, value) {
    const settings = this._loadSettings();
    const key = String(name);
    const stored = typeof value === 'string' ? value : JSON.stringify(value);
    const pairs = Object.entries(settings).filter((entry) => entry[0] !== key);
    pairs.push([key, stored]);
    await this._saveSettings(Object.fromEntries(pairs));
  }

  /**
   * Sign the admin token for this process before first-time setup is saved.
   * The Hub is still unconfigured; completing setup returns this same token.
   * @returns {{token: string, configured: boolean, expiresAt: (number|undefined)}|null}
   */
  issueStartupAdminToken () {
    const status = this.getSetupStatus();
    if (status.configured) return null;
    if (this._startupAdminToken && this._startupAdminToken.token) return this._startupAdminToken;
    if (!this._rootKey) throw new Error('Signing key not available');

    const tokenString = new Token({
      capability: 'OP_IDENTITY',
      issuer: this._rootKey,
      subject: 'admin'
    }).toSignedString();
    const payload = Token.verifySigned(tokenString, this._rootKey);
    this._startupAdminToken = {
      token: tokenString,
      configured: false,
      expiresAt: payload && payload.exp ? payload.exp * 1000 : undefined
    };
    console.log('[HUB] [SETUP] Admin token created at startup. Hub stays unconfigured until setup is saved.');
    return this._startupAdminToken;
  }

  /**
   * Create and sign an admin token. A token already signed at startup is reused.
   * Only succeeds when not yet configured (first client). Not written into STATE.
   * @param {Object} [initialConfig] Optional initial settings (NODE_NAME, etc.)
   * @returns {Promise<{token: string, configured: boolean, expiresAt: (number|undefined)}>}
   */
  async createAdminToken (initialConfig = {}) {
    const status = this.getSetupStatus();
    if (status.configured) {
      throw new Error('Hub is already configured. Admin token cannot be recreated.');
    }

    if (!this._rootKey) throw new Error('Signing key not available');

    const pending = this._startupAdminToken && this._startupAdminToken.token
      ? this._startupAdminToken
      : null;
    const adminToken = pending ? null : new Token({
      capability: 'OP_IDENTITY',
      issuer: this._rootKey,
      subject: 'admin'
    });
    const tokenString = pending ? pending.token : adminToken.toSignedString();

    // Apply initial config (no token storage)
    const settings = this._loadSettings();
    const pairs = Object.entries(settings);
    for (const [key, val] of Object.entries(initialConfig)) {
      if (key !== 'IS_CONFIGURED' && (GLOBAL_SETTINGS.includes(key) || key.startsWith('NODE_') || key.startsWith('BITCOIN_') || key.startsWith('LIGHTNING_') || key.startsWith('DISK_') || key.startsWith('COST_PER_BYTE_') || key.startsWith('TOR_'))) {
        const stored = typeof val === 'string' ? val : JSON.stringify(val);
        const without = pairs.filter((entry) => entry[0] !== key);
        without.push([key, stored]);
        pairs.length = 0;
        pairs.push(...without);
      }
    }
    const withoutConfigured = pairs.filter((entry) => entry[0] !== 'IS_CONFIGURED');
    withoutConfigured.push(['IS_CONFIGURED', true]);
    const nextSettings = Object.fromEntries(withoutConfigured);
    if (this.fs) await this._saveSettings(nextSettings);

    this._startupAdminToken = null;
    console.log('[HUB] [SETUP] Admin token created. Hub is now configured.');

    const payload = pending
      ? { exp: pending.expiresAt ? pending.expiresAt / 1000 : undefined }
      : Token.verifySigned(tokenString, this._rootKey);
    return {
      token: tokenString,
      configured: true,
      expiresAt: payload && payload.exp ? payload.exp * 1000 : undefined
    };
  }

  /**
   * Refresh an admin token. Verifies the current token and returns a new one.
   * Token is never stored on server.
   * @param {string} currentToken
   * @returns {Promise<{token: string, expiresAt: (number|undefined)}>}
   */
  async refreshAdminToken (currentToken) {
    if (!currentToken || typeof currentToken !== 'string') {
      throw new Error('Current token required for refresh.');
    }
    if (!this.verifyAdminToken(currentToken)) {
      throw new Error('Invalid or expired token. Cannot refresh.');
    }
    if (!this._rootKey) throw new Error('Signing key not available');

    const adminToken = new Token({
      capability: 'OP_IDENTITY',
      issuer: this._rootKey,
      subject: 'admin'
    });
    const tokenString = adminToken.toSignedString();
    const payload = Token.verifySigned(tokenString, this._rootKey);
    return {
      token: tokenString,
      expiresAt: payload && payload.exp ? payload.exp * 1000 : undefined
    };
  }

  /**
   * Verify an admin token. Uses Token.verifySigned (cryptographic signature); no server-side storage.
   * @param {string} bearerToken
   * @returns {boolean}
   */
  verifyAdminToken (bearerToken) {
    if (!bearerToken || typeof bearerToken !== 'string') return false;
    if (!this._rootKey) return false;
    const payload = Token.verifySigned(bearerToken, this._rootKey);
    if (!payload || typeof payload !== 'object') return false;
    // Signed payload uses cap/sub; constructor options use capability/subject.
    const cap = payload.cap || payload.capability;
    const sub = payload.sub || payload.subject;
    return cap === 'OP_IDENTITY' && sub === 'admin';
  }

  /**
   * Extract Bearer token from request.
   * @param {Object} req
   * @returns {string|null}
   */
  static extractBearerToken (req) {
    const auth = req.headers && (req.headers.authorization || req.headers.Authorization);
    if (!auth || typeof auth !== 'string') return null;
    return auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  }
}

SetupService.GLOBAL_SETTINGS = GLOBAL_SETTINGS;
SetupService.STATE_FILE = STATE_FILE;
SetupService.SETTINGS_KEY = SETTINGS_KEY;

module.exports = SetupService;
