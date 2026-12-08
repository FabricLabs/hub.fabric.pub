'use strict';

const assert = require('assert');
require('../functions/babelRegister')();

const React = require('react');
const ReactDOMServer = require('react-dom/server');
const { MemoryRouter } = require('react-router-dom');
const TopPanel = require('../components/TopPanel');
const SettingsHome = require('../components/SettingsHome');
const Home = require('../components/Home');
const {
  HubUiRuntimeContext,
  HubMeshContext,
  HUB_UI_RUNTIME_CLIENT,
  HUB_UI_RUNTIME_HUB
} = require('../components/hubUiRuntime');

function renderWithRuntime (element, runtime, initialPath = '/', meshAvailable = false) {
  return ReactDOMServer.renderToStaticMarkup(
    React.createElement(
      HubUiRuntimeContext.Provider,
      { value: runtime },
      React.createElement(
        HubMeshContext.Provider,
        { value: !!meshAvailable },
        React.createElement(MemoryRouter, { initialEntries: [initialPath] }, element)
      )
    )
  );
}

describe('Hub UI client vs hub chrome', function () {
  this.timeout(15000);

  it('TopPanel default (hub) keeps Documents and hides client Settings nav', function () {
    const html = renderWithRuntime(React.createElement(TopPanel, { publicHubVisitor: true }), HUB_UI_RUNTIME_HUB);
    assert.ok(html.includes('Documents'), 'hub chrome should include Documents');
    assert.ok(!html.includes('data-testid="hub-nav-downloads"'), 'hub chrome should not put Downloads in the header');
    assert.ok(!html.includes('data-testid="hub-nav-settings"'), 'hub chrome should not swap Documents for Settings');
  });

  it('TopPanel client origin shows Settings instead of Documents', function () {
    const html = renderWithRuntime(React.createElement(TopPanel, { publicHubVisitor: true }), HUB_UI_RUNTIME_CLIENT);
    assert.ok(html.includes('data-testid="hub-nav-settings"'), 'client chrome should expose Settings');
    assert.ok(!html.includes('data-testid="hub-nav-downloads"'), 'client chrome should not put Downloads in the header');
    assert.ok(!html.includes('data-testid="hub-nav-documents"'), 'client chrome should hide Documents');
    assert.ok(!html.includes('>Peers<'), 'client chrome should hide Peers');
  });

  it('SettingsHome client origin keeps identity and local wallet, hides Documents', function () {
    const html = renderWithRuntime(React.createElement(SettingsHome), HUB_UI_RUNTIME_CLIENT, '/settings');
    assert.ok(html.includes('data-testid="hub-client-settings"'));
    assert.ok(html.includes('Fabric identity'));
    assert.ok(html.includes('Bitcoin wallet'));
    assert.ok(!html.includes('href="/documents"'), 'client settings should not advertise Documents');
    assert.ok(!html.includes('Bitcoin dashboard'), 'client settings should hide Hub Bitcoin dashboard');
    assert.ok(!html.includes('Security &amp; delegation'), 'client settings should not show the retired delegation copy');
  });

  it('SettingsHome hub origin keeps operator cards', function () {
    const html = renderWithRuntime(React.createElement(SettingsHome), HUB_UI_RUNTIME_HUB, '/settings');
    assert.ok(html.includes('data-testid="hub-settings-home"'));
    assert.ok(html.includes('Documents'));
    assert.ok(html.includes('Bitcoin dashboard'));
  });

  it('Home client origin does not wait on a hub snapshot', function () {
    const html = renderWithRuntime(React.createElement(Home), HUB_UI_RUNTIME_CLIENT);
    assert.ok(html.includes('data-testid="hub-client-home"'));
    assert.ok(!html.includes('Waiting for network status'));
    assert.ok(!html.includes('Connecting to the Hub'));
    assert.ok(html.includes('data-testid="hub-client-downloads"'));
  });

  it('TopPanel client origin with seed mesh shows Documents and Settings', function () {
    const html = renderWithRuntime(
      React.createElement(TopPanel, { publicHubVisitor: true }),
      HUB_UI_RUNTIME_CLIENT,
      '/',
      true
    );
    assert.ok(html.includes('data-testid="hub-nav-documents"'), 'mesh chrome should expose Documents');
    assert.ok(html.includes('data-testid="hub-nav-settings"'), 'client chrome should keep Settings');
  });

  it('Home client origin with seed mesh links to Documents', function () {
    const html = renderWithRuntime(React.createElement(Home), HUB_UI_RUNTIME_CLIENT, '/', true);
    assert.ok(html.includes('data-testid="hub-client-home"'));
    assert.ok(html.includes('data-testid="hub-client-documents"'));
  });

  it('SettingsHome visitor on live Hub hides operator cards', function () {
    const html = renderWithRuntime(
      React.createElement(SettingsHome, { publicHubVisitor: true }),
      HUB_UI_RUNTIME_HUB,
      '/settings'
    );
    assert.ok(html.includes('data-testid="hub-visitor-settings"'));
    assert.ok(html.includes('Fabric identity'));
    assert.ok(html.includes('Bitcoin wallet'));
    assert.ok(!html.includes('Bitcoin dashboard'), 'visitor settings should hide Hub Bitcoin dashboard');
    assert.ok(!html.includes('Security &amp; delegation'), 'visitor settings should not show the retired delegation copy');
    assert.ok(!html.includes('>Admin<') && !html.includes('settings/admin'), 'visitor settings should hide Admin');
  });

  it('FeaturesPage visitor on live Hub strips operator shortcuts', function () {
    const FeaturesPage = require('../components/FeaturesPage');
    const html = renderWithRuntime(
      React.createElement(FeaturesPage, { publicHubVisitor: true }),
      HUB_UI_RUNTIME_HUB,
      '/features'
    );
    assert.ok(html.includes('data-testid="hub-visitor-features"'));
    assert.ok(!html.includes('href="/services/bitcoin"'), 'visitor features should not link Bitcoin dashboard');
    assert.ok(!html.includes('href="/settings/admin"'), 'visitor features should not link Admin');
    assert.ok(html.includes('href="/settings/bitcoin-wallet"') || html.includes('Local wallet'));
  });

  it('Home names public chat Global Chat and parks developer details on a corner button', function () {
    const networkStatusFromEvent = {
      clock: 1,
      peers: [],
      network: { address: '127.0.0.1:7777' },
      state: { status: 'ACTIVE' },
      fabricPeerId: 'ab'.repeat(32)
    };
    const html = renderWithRuntime(
      React.createElement(Home, { publicHubVisitor: false, networkStatusFromEvent }),
      HUB_UI_RUNTIME_HUB
    );
    assert.ok(html.includes('>Global Chat<'));
    assert.ok(!html.includes('Public mesh shoutbox'));
    assert.ok(html.includes('aria-controls="home-global-chat-developer"'));
    assert.ok(html.includes('aria-expanded="false"'));
    const start = html.indexOf('id="home-global-chat-developer"');
    assert.ok(start > 0);
    const tagStart = html.lastIndexOf('<div', start);
    const tag = html.slice(tagStart, html.indexOf('>', start) + 1);
    assert.ok(tag.includes('hidden'), 'developer panel stays closed until the button is pressed');
    assert.ok(html.includes('P2P_CHAT_MESSAGE'));
    assert.strictEqual(
      html.split('P2P_CHAT_MESSAGE').length - 1,
      1,
      'protocol detail is only in the corner panel'
    );
    const panelAt = html.indexOf('id="home-global-chat-developer"');
    const note = 'Public chat goes to every peer on the mesh unencrypted';
    assert.strictEqual(html.split(note).length - 1, 1, 'public-chat warning is only in the corner panel');
    assert.ok(html.indexOf(note) > panelAt, 'public-chat warning is inside the corner panel');
    assert.ok(html.indexOf('href="/settings/security"') > panelAt, 'Security link is inside the corner panel');
    assert.ok(html.indexOf('>Global Chat<') < panelAt);
  });

  it('Home promo hero is for public visitors only (hidden for signed-in operators)', function () {
    const { setHubUiFeatureFlag, saveHubUiFeatureFlags } = require('../functions/hubUiFeatureFlags');
    const { resetFabricBrowserStateStore } = require('../functions/fabricBrowserState');
    const globalsBefore = {
      window: global.window,
      CustomEvent: global.CustomEvent
    };
    const local = Object.create(null);
    global.window = {
      localStorage: {
        getItem: (k) => (Object.prototype.hasOwnProperty.call(local, k) ? local[k] : null),
        setItem: (k, v) => { local[k] = String(v); },
        removeItem: (k) => { delete local[k]; }
      },
      dispatchEvent: () => {}
    };
    global.CustomEvent = function MockCustomEvent (name, init) {
      this.type = name;
      this.detail = init && init.detail;
    };
    try {
      resetFabricBrowserStateStore();
      saveHubUiFeatureFlags({ promo: true, advancedMode: true });
      assert.strictEqual(require('../functions/hubUiFeatureFlags').loadHubUiFeatureFlags().promo, true);

      const networkStatusFromEvent = {
        clock: 1,
        peers: [],
        network: { address: '127.0.0.1:7777' },
        state: { status: 'ACTIVE' },
        fabricPeerId: 'ab'.repeat(32)
      };

      const visitorHtml = renderWithRuntime(
        React.createElement(Home, { publicHubVisitor: true, networkStatusFromEvent }),
        HUB_UI_RUNTIME_HUB
      );
      assert.ok(
        visitorHtml.includes('fabric-hub-promo'),
        'public visitors should see the promo when the flag is on'
      );

      const operatorHtml = renderWithRuntime(
        React.createElement(Home, { publicHubVisitor: false, networkStatusFromEvent }),
        HUB_UI_RUNTIME_HUB
      );
      assert.ok(
        !operatorHtml.includes('fabric-hub-promo'),
        'signed-in / operator home should hide the visitor promo after the node is in use'
      );
    } finally {
      try {
        setHubUiFeatureFlag('promo', false);
      } catch (_) {}
      try {
        resetFabricBrowserStateStore();
      } catch (_) {}
      global.window = globalsBefore.window;
      global.CustomEvent = globalsBefore.CustomEvent;
    }
  });
});
