'use strict';

const assert = require('assert');
require('../functions/babelRegister')();

const React = require('react');
const ReactDOMServer = require('react-dom/server');
const { MemoryRouter } = require('react-router-dom');
const Key = require('@fabric/core/types/key');
const { createVault, STORAGE_KEY } = require('../functions/hubAccountVault');
const view = require('../functions/identityHomeView');

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

function memoryStorage () {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
    clear: () => data.clear()
  };
}

function render (element) {
  return ReactDOMServer.renderToStaticMarkup(
    React.createElement(MemoryRouter, { initialEntries: ['/settings/identity'] }, element)
  );
}

describe('IdentityHome UI', function () {
  this.timeout(30000);
  let hadWindow;
  let priorWindow;

  beforeEach(function () {
    hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    priorWindow = globalThis.window;
    globalThis.window = { localStorage: memoryStorage(), sessionStorage: memoryStorage() };
  });

  afterEach(function () {
    if (hadWindow) globalThis.window = priorWindow;
    else delete globalThis.window;
  });

  it('offers create and master-key import when there is no identity', function () {
    const IdentityHome = require('../components/IdentityHome');
    const html = render(React.createElement(IdentityHome, { identity: null }));
    assert.ok(html.includes('data-testid="identity-home"'));
    assert.ok(html.includes('No identity'));
    assert.ok(html.includes('Use a master private key'));
    assert.ok(!html.includes('Accounts in this browser'));
  });

  it('shows the master fingerprint, accounts, and linked sites when unlocked', function () {
    const IdentityHome = require('../components/IdentityHome');
    const master = Key.Accounts.importSeed(PHRASE);
    const created = createVault({ master, lockPassword: 'correct horse battery', account: 0, network: 'regtest', label: 'Main' });
    globalThis.window.localStorage.setItem(STORAGE_KEY, JSON.stringify(created.vault));
    const notes = view.upsertSiteLink(view.emptyNotes(), { scope: 'shop.example', kind: 'pairwise', account: 0, network: 'regtest', label: 'Shop' }, { master });
    globalThis.window.localStorage.setItem(view.NOTES_STORAGE_KEY, JSON.stringify(notes));

    const html = render(React.createElement(IdentityHome, { identity: created.identity, onFabricAccountChange: () => {} }));
    assert.ok(html.includes('Unlocked'));
    assert.ok(html.includes('73c5da0a'), 'fingerprint shown');
    assert.ok(!html.includes(view.masterSummary(master).xpub), 'root xpub hidden until revealed');
    assert.ok(html.includes('data-testid="identity-account-regtest:0"'));
    assert.ok(html.includes('Main'));
    assert.ok(html.includes('data-testid="identity-site-https://shop.example"'));
    assert.ok(!html.includes(master), 'never renders the master private key');
  });

  it('IdentityManager chooser offers the master key method', function () {
    const IdentityManager = require('../components/IdentityManager');
    const chooser = render(React.createElement(IdentityManager, { currentIdentity: null }));
    assert.ok(chooser.includes('Use a master private key'));
    const form = render(React.createElement(IdentityManager, { currentIdentity: null, initialLoginMethod: 'master' }));
    assert.ok(form.includes('id="fabric-restore-master-xprv"'));
  });
});
