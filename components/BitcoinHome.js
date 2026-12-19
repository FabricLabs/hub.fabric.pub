'use strict';

const React = require('react');
const { Link } = require('react-router-dom');
const {
  Button,
  Checkbox,
  Form,
  Header,
  Icon,
  Input,
  List,
  Message,
  Modal,
  Segment,
  Table
} = require('semantic-ui-react');

const {
  clearBalanceCache,
  deriveAndStoreReceiveAddress,
  fetchAddressBalance,
  fetchBitcoinStatus,
  fetchBitcoinPeers,
  fetchLightningChannels,
  fetchLightningStatus,
  fetchPayjoinCapabilities,
  fetchPayjoinSessions,
  fetchReceiveAddress,
  fetchUTXOs,
  fetchWalletSummaryWithCache,
  getSpendWalletContext,
  getNextReceiveWalletContext,
  loadUpstreamSettings,
  loadPayjoinPreferences,
  savePayjoinPreferences,
  reserveNextReceiveAddress,
  saveUpstreamSettings,
  generateBlock
} = require('../functions/bitcoinClient');
const { readHubAdminTokenFromBrowser } = require('../functions/hubAdminTokenBrowser');
const { pushUiNotification } = require('../functions/uiNotifications');
const { loadHubUiFeatureFlags, subscribeHubUiFeatureFlags } = require('../functions/hubUiFeatureFlags');
const { SATS_PER_BTC } = require('../constants');
const HubRegtestAdminTokenPanel = require('./HubRegtestAdminTokenPanel');
const BitcoinWalletBranchBar = require('./BitcoinWalletBranchBar');
const t = require('../locales/en');

const c = t.bitcoin.home;
const shared = t.bitcoin.shared;
const health = t.bitcoin.health;

function bitcoinHealthState (status) {
  if (!status || typeof status !== 'object') return 'unknown';
  if (status.available === true) return 'ok';
  const code = String(status.status || '').toUpperCase();
  if (code === 'STARTING') return 'starting';
  if (code === 'UNAVAILABLE') return 'off';
  if (code) return 'unreachable';
  return 'unknown';
}

class BitcoinHome extends React.Component {
  constructor (props) {
    super(props);

    const upstream = loadUpstreamSettings();
    const payjoinPrefs = loadPayjoinPreferences();
    this.state = {
      loading: true,
      refreshing: false,
      error: null,
      advancedOpen: false,
      settingsOpen: false,
      upstreamDraft: { ...upstream },
      upstream,
      wallet: {
        walletId: '',
        fingerprint: '',
        xpub: '',
        hasPrivateKey: false,
        balanceSats: 0,
        confirmedSats: 0,
        unconfirmedSats: 0,
        address: '',
        receiveIndex: 0
      },
      utxos: [],
      payjoinEnabled: !!payjoinPrefs.operatorDeposit,
      payjoinCapabilities: { available: false },
      payjoinSessionsSnapshot: null,
      bitcoinStatus: { available: false, status: 'STARTING' },
      lightningStatus: { available: false, status: 'UNAVAILABLE' },
      lightningOutputs: [],
      paymentResult: null,
      lookupAddress: '',
      lookupResult: null,
      lookupLoading: false,
      nodePeers: [],
      hubUiFlagsRev: 0
    };
    this._onBitcoinHashChange = () => this._syncBitcoinHashScroll();
  }

  _syncBitcoinHashScroll () {
    if (typeof window === 'undefined') return;
    const raw = (window.location.hash || '').replace(/^#/, '');
    if (!raw) return;
    requestAnimationFrame(() => {
      const el = document.getElementById(raw);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  componentDidMount () {
    this.refresh();
    this._onGlobalStateUpdate = this._onGlobalStateUpdate.bind(this);
    window.addEventListener('globalStateUpdate', this._onGlobalStateUpdate);
    this._syncBitcoinHashScroll();
    if (typeof window !== 'undefined') {
      window.addEventListener('hashchange', this._onBitcoinHashChange);
      this._hubUiFlagsUnsub = subscribeHubUiFeatureFlags(() => {
        this.setState((s) => ({ hubUiFlagsRev: (s.hubUiFlagsRev || 0) + 1 }));
      });
    }
  }

  componentWillUnmount () {
    if (this._onGlobalStateUpdate) {
      window.removeEventListener('globalStateUpdate', this._onGlobalStateUpdate);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('hashchange', this._onBitcoinHashChange);
    }
    if (typeof this._hubUiFlagsUnsub === 'function') {
      this._hubUiFlagsUnsub();
      this._hubUiFlagsUnsub = null;
    }
  }

  _onGlobalStateUpdate (e) {
    const d = e && e.detail;
    if (!d || !d.operation || d.operation.path !== '/bitcoin' || !d.globalState || !d.globalState.bitcoin) return;
    this.setState({ bitcoinStatus: d.globalState.bitcoin });
    // Keep client wallet figures fresh whenever bitcoin status patches arrive.
    this._refreshClientBalanceFromHubStatus(d.globalState.bitcoin);
  }

  async _refreshClientBalanceFromHubStatus (bitcoinStatus = null) {
    if (this._refreshingClientBalance) return;
    this._refreshingClientBalance = true;
    try {
      const identity = this.getIdentity();
      const wallet = getSpendWalletContext(identity);
      const network = (bitcoinStatus && bitcoinStatus.network) ? String(bitcoinStatus.network).toLowerCase() : (this.state.bitcoinStatus && this.state.bitcoinStatus.network) ? String(this.state.bitcoinStatus.network).toLowerCase() : '';
      const summary = await fetchWalletSummaryWithCache(this.state.upstream, wallet, { network }).catch(() => ({}));
      if (!summary || typeof summary !== 'object') return;

      const balanceSats = Number(summary.balanceSats != null ? summary.balanceSats : (summary.balance || 0));
      const confirmedSats = Number(summary.confirmedSats != null ? summary.confirmedSats : balanceSats);
      const unconfirmedSats = Number(summary.unconfirmedSats || 0);

      this.setState((prev) => ({
        wallet: {
          ...prev.wallet,
          balanceSats,
          confirmedSats,
          unconfirmedSats
        }
      }));
    } finally {
      this._refreshingClientBalance = false;
    }
  }

  componentDidUpdate (prevProps, prevState) {
    const prevId = prevProps && prevProps.identity && prevProps.identity.wallet && prevProps.identity.wallet.segwit && prevProps.identity.wallet.segwit.xpub;
    const nextId = this.props && this.props.identity && this.props.identity.wallet && this.props.identity.wallet.segwit && this.props.identity.wallet.segwit.xpub;
    if (prevId !== nextId) this.refresh();
    if (prevState.refreshing && !this.state.refreshing) {
      this._syncBitcoinHashScroll();
    }
  }

  /** Compute Lightning balance from listfunds outputs (client-side fallback when status returns 0). */
  getLightningBalanceFromOutputs (outputs = []) {
    let confirmed = 0;
    let unconfirmed = 0;
    let immature = 0;
    for (const o of outputs) {
      const amt = o.amount_msat != null ? Math.floor(Number(o.amount_msat) / 1000) : (o.amount_sat != null ? Number(o.amount_sat) : 0);
      const status = String(o.status || '').toLowerCase();
      if (status === 'confirmed') confirmed += amt;
      else if (status === 'unconfirmed') unconfirmed += amt;
      else if (status === 'immature') immature += amt;
      else if (status !== 'spent') unconfirmed += amt;
    }
    return { confirmed, unconfirmed, immature };
  }

  trimHash (value = '', left = 8, right = 8) {
    const text = String(value || '');
    if (text.length <= left + right + 1) return text;
    return `${text.slice(0, left)}...${text.slice(-right)}`;
  }

  getIdentity () {
    const identity = (this.props && this.props.identity) || (this.props && this.props.auth) || null;
    return identity || {};
  }

  async refresh () {
    const identity = this.getIdentity();
    const spendWallet = getSpendWalletContext(identity);
    const nextReceive = getNextReceiveWalletContext(identity);
    const upstream = this.state.upstream;
    const upstreamAdmin = {
      ...upstream,
      hubAdminToken: this._hubAdminToken() || ''
    };

    this.setState({ loading: !spendWallet.walletId, refreshing: true, error: null });

    const network = (this.state.bitcoinStatus && this.state.bitcoinStatus.network) ? String(this.state.bitcoinStatus.network).toLowerCase() : '';
    const summaryTask = fetchWalletSummaryWithCache(upstreamAdmin, spendWallet, { network }).catch(() => ({}));
    const bitcoinStatusTask = fetchBitcoinStatus(upstreamAdmin).catch(() => ({ available: false, status: 'UNAVAILABLE' }));
    const lightningStatusTask = fetchLightningStatus(upstream).catch(() => ({ available: false, status: 'UNAVAILABLE' }));
    const lightningChannelsTask = fetchLightningChannels(upstream).catch(() => ({ channels: [], outputs: [] }));
    const utxoTask = fetchUTXOs(upstreamAdmin, spendWallet).catch(() => []);
    const payjoinCapabilitiesTask = fetchPayjoinCapabilities(upstream).catch(() => ({ available: false }));
    const payjoinSessionsTask = fetchPayjoinSessions(upstream, { limit: 25, includeExpired: false }).catch(() => []);
    const nodePeersTask = fetchBitcoinPeers(upstream).catch(() => []);

    try {
      const [summary, bitcoinStatus, lightningStatus, lightningChannels, utxos, payjoinCapabilities, payjoinSessionsList, nodePeers] = await Promise.all([
        summaryTask,
        bitcoinStatusTask,
        lightningStatusTask,
        lightningChannelsTask,
        utxoTask,
        payjoinCapabilitiesTask,
        payjoinSessionsTask,
        nodePeersTask
      ]);
      const network = (bitcoinStatus && bitcoinStatus.network) ? String(bitcoinStatus.network).toLowerCase() : '';
      const address = await fetchReceiveAddress(upstream, nextReceive, { network, identity }).catch(() => '');
      const localRecv = deriveAndStoreReceiveAddress(nextReceive, { network, identity });
      const receiveIndex = localRecv && localRecv.currentIndex != null
        ? Number(localRecv.currentIndex)
        : 0;
      const balanceSats = Number(summary.balanceSats != null ? summary.balanceSats : (summary.balance || 0));
      const confirmedSats = Number(summary.confirmedSats != null ? summary.confirmedSats : balanceSats);
      const unconfirmedSats = Number(summary.unconfirmedSats || 0);

      let payjoinSessionsSnapshot = null;
      const hubUi = loadHubUiFeatureFlags();
      if (hubUi && hubUi.bitcoinPayments) {
        if (Array.isArray(payjoinSessionsList)) {
          const activeNotExpired = payjoinSessionsList.length;
          const awaitingCompletion = payjoinSessionsList.filter((s) => String((s && s.status) || '') !== 'success').length;
          payjoinSessionsSnapshot = { activeNotExpired, awaitingCompletion };
        }
      }

      this.setState({
        loading: false,
        refreshing: false,
        error: null,
        wallet: {
          ...spendWallet,
          balanceSats,
          confirmedSats,
          unconfirmedSats,
          address: address || '',
          receiveIndex
        },
        bitcoinStatus: bitcoinStatus && typeof bitcoinStatus === 'object'
          ? bitcoinStatus
          : { available: false, status: 'UNAVAILABLE' },
        lightningStatus: lightningStatus && typeof lightningStatus === 'object'
          ? lightningStatus
          : { available: false, status: 'UNAVAILABLE' },
        lightningOutputs: lightningChannels && Array.isArray(lightningChannels.outputs) ? lightningChannels.outputs : [],
        utxos: Array.isArray(utxos) ? utxos : [],
        payjoinCapabilities: payjoinCapabilities && typeof payjoinCapabilities === 'object'
          ? payjoinCapabilities
          : { available: false },
        payjoinSessionsSnapshot,
        nodePeers: Array.isArray(nodePeers) ? nodePeers : []
      });
      if (typeof window !== 'undefined' && Number.isFinite(balanceSats)) {
        window.dispatchEvent(new CustomEvent('clientBalanceUpdate', {
          detail: {
            walletId: spendWallet.walletId,
            balanceSats,
            confirmedSats,
            unconfirmedSats
          }
        }));
      }
    } catch (error) {
      this.setState({
        loading: false,
        refreshing: false,
        error: error && error.message ? error.message : String(error)
      });
    }
  }

  handleNextReceiveAddress () {
    const network = (this.state.bitcoinStatus && this.state.bitcoinStatus.network)
      ? String(this.state.bitcoinStatus.network).toLowerCase()
      : '';
    const receiveWallet = getNextReceiveWalletContext(this.getIdentity());
    const next = reserveNextReceiveAddress(receiveWallet, { network, identity: this.getIdentity() });
    if (!next || !next.currentAddress) {
      this.setState({ paymentResult: { error: c.wallet.nextAddressFailed } });
      return;
    }
    this.setState((prev) => ({
      wallet: {
        ...prev.wallet,
        address: next.currentAddress,
        receiveIndex: Number(next.currentIndex || 0)
      }
    }));
  }

  _hubAdminToken () {
    return readHubAdminTokenFromBrowser(this.props && this.props.adminToken);
  }

  async handleLookupAddress () {
    const address = String(this.state.lookupAddress || '').trim();
    if (!address) {
      this.setState({ lookupResult: { error: c.lookup.addressRequired } });
      return;
    }
    this.setState({ lookupLoading: true, lookupResult: null });
    try {
      const result = await fetchAddressBalance(this.state.upstream, address);
      this.setState({ lookupResult: result || { error: c.lookup.noData }, lookupLoading: false });
    } catch (error) {
      this.setState({
        lookupResult: { error: error && error.message ? error.message : String(error) },
        lookupLoading: false
      });
    }
  }

  async handleGenerateBlock () {
    try {
      // Block generation always uses the Hub's wallet; no address is sent so coinbase goes to the Hub.
      // Admin token required for block generation.
      const settings = { ...this.state.upstream, apiToken: this.props.adminToken || this.state.upstream.apiToken };
      const result = await generateBlock(settings, { count: 1 });
      this.setState({ paymentResult: { generatedBlock: result } });
      if (this.state.wallet && this.state.wallet.walletId) {
        clearBalanceCache(this.state.wallet.walletId);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('clientBalanceUpdate'));
      }
      try {
        const hashes = result && Array.isArray(result.blockHashes) ? result.blockHashes : [];
        const tip = hashes.length ? String(hashes[hashes.length - 1]) : '';
        const n = result && result.count != null ? Number(result.count) : hashes.length;
        const sub = tip
          ? c.notify.blockSubtitle(Number.isFinite(n) ? n : 1, tip.slice(0, 14))
          : c.notify.blockFallback;
        pushUiNotification({
          id: `regtest-block-${Date.now()}`,
          kind: 'bitcoin_block',
          title: c.notify.blockTitle,
          subtitle: sub,
          href: tip ? `/services/bitcoin/blocks/${encodeURIComponent(tip)}` : '/services/bitcoin',
          copyText: tip || undefined
        });
      } catch (e) { /* ignore */ }
      await this.refresh();
    } catch (error) {
      this.setState({ paymentResult: { error: error && error.message ? error.message : String(error) } });
    }
  }

  /** Placeholder and hint for address inputs based on Hub Bitcoin network. */
  getAddressPlaceholder (network) {
    const n = String(network || '').toLowerCase();
    if (n === 'regtest') return c.addressPlaceholder.regtest;
    if (n === 'testnet' || n === 'signet') return c.addressPlaceholder.test;
    if (n === 'mainnet' || n === 'main') return c.addressPlaceholder.main;
    return c.addressPlaceholder.other;
  }

  render () {
    const wallet = this.state.wallet;
    const hasUpstream = !!(this.state.upstream.explorerBaseUrl || this.state.upstream.paymentsBaseUrl || this.state.upstream.lightningBaseUrl);
    const bitcoinReady = !!(this.state.bitcoinStatus && this.state.bitcoinStatus.available);
    const bitcoinNetwork = String((this.state.bitcoinStatus && this.state.bitcoinStatus.network) || '').toLowerCase();
    const isRegtest = bitcoinNetwork === 'regtest';
    const hasAdminToken = !!readHubAdminTokenFromBrowser(this.props.adminToken);
    const canGenerateBlocks = bitcoinReady && bitcoinNetwork === 'regtest';
    const canShowGenerateBlock = canGenerateBlocks && hasAdminToken;
    const addressPlaceholder = this.getAddressPlaceholder(bitcoinNetwork);

    const bc = this.state.bitcoinStatus && this.state.bitcoinStatus.blockchain;
    const nodePeers = Array.isArray(this.state.nodePeers) ? this.state.nodePeers : [];

    void this.state.hubUiFlagsRev;
    const hubUi = loadHubUiFeatureFlags();
    const payjoinSnapshot = this.state.payjoinSessionsSnapshot && typeof this.state.payjoinSessionsSnapshot === 'object'
      ? this.state.payjoinSessionsSnapshot
      : { activeNotExpired: 0, awaitingCompletion: 0 };
    const lightningFunds = this.getLightningBalanceFromOutputs(this.state.lightningOutputs || []);
    const hubWalletSats = Number(this.state.bitcoinStatus && this.state.bitcoinStatus.balanceSats != null
      ? this.state.bitcoinStatus.balanceSats
      : Math.round(Number(this.state.bitcoinStatus && this.state.bitcoinStatus.balance != null ? this.state.bitcoinStatus.balance : 0) * SATS_PER_BTC));
    const clientWalletSats = Number(wallet && wallet.balanceSats != null ? wallet.balanceSats : 0);
    const sharedSessionsSats = Number(lightningFunds.confirmed || 0) + Number(lightningFunds.unconfirmed || 0) + Number(lightningFunds.immature || 0);
    const bitcoinHealth = bitcoinHealthState(this.state.bitcoinStatus);
    const bitcoinHealthLabel = bitcoinHealth === 'ok'
      ? health.running(bitcoinNetwork)
      : bitcoinHealth === 'starting'
        ? health.starting
        : bitcoinHealth === 'off'
          ? health.off
          : health.unreachable;
    const bitcoinHealthHint = bitcoinHealth === 'starting'
      ? health.startingHint
      : bitcoinHealth === 'off'
        ? health.offHint
        : health.unreachableHint;
    const bitcoinStatusCode = this.state.bitcoinStatus && this.state.bitcoinStatus.status
      ? String(this.state.bitcoinStatus.status)
      : '';

    return (
      <div className='fade-in'>
        <Segment>
          <section aria-labelledby="bitcoin-home-heading" aria-describedby="bitcoin-home-summary">
          <div
            style={{
              position: 'sticky',
              top: '6.5rem',
              zIndex: 12,
              background: '#fff',
              paddingBottom: '0.35em',
              marginBottom: '0.35em',
              boxShadow: '0 1px 0 rgba(34, 36, 38, 0.15)'
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: '0.5em' }}>
              <Header as="h2" id="bitcoin-home-heading" style={{ margin: 0 }}>
                <Icon name="bitcoin" color="orange" aria-hidden="true" />
                <Header.Content>{c.title}</Header.Content>
              </Header>
              <div id="fabric-bitcoin-regtest-toolbar" role="toolbar" aria-label={c.toolbarLabel} style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35em', alignItems: 'center' }}>
                <Button basic icon onClick={() => this.setState({ settingsOpen: true, upstreamDraft: { ...this.state.upstream } })} title={c.upstreamSettings} aria-label={c.upstreamSettings}>
                  <Icon name="cog" aria-hidden="true" />
                </Button>
                <Button primary loading={this.state.refreshing} onClick={() => this.refresh()}>
                  <Icon name="refresh" aria-hidden="true" />
                  {t.common.actions.refresh}
                </Button>
                {canShowGenerateBlock && (
                  <Button
                    basic
                    onClick={() => this.handleGenerateBlock()}
                    title={c.generateBlockTitle}
                  >
                    <Icon name="cube" aria-hidden="true" />
                    {c.generateBlock}
                  </Button>
                )}
                {canGenerateBlocks ? (
                  <Button
                    as={Link}
                    to="/services/bitcoin/faucet"
                    basic
                    title={c.faucetTitle}
                  >
                    <Icon name="tint" aria-hidden="true" />
                    {c.faucetButton}
                  </Button>
                ) : null}
                {hubUi.bitcoinPayments ? (
                  <Button as={Link} to="/payments" basic title={c.paymentsTitle}>
                    <Icon name="credit card outline" aria-hidden="true" />
                    {c.payments}
                  </Button>
                ) : null}
                {hubUi.bitcoinInvoices ? (
                  <Button as={Link} to="/services/bitcoin/invoices#fabric-invoices-tab-demo" basic title={c.invoicesTitle}>
                    <Icon name="file alternate outline" aria-hidden="true" />
                    {c.invoices}
                  </Button>
                ) : null}
                {hubUi.bitcoinResources ? (
                  <Button as={Link} to="/services/bitcoin/resources" basic title={c.resourcesTitle}>
                    <Icon name="sitemap" aria-hidden="true" />
                    {c.resources}
                  </Button>
                ) : null}
                {hubUi.bitcoinCrowdfund ? (
                  <Button as={Link} to="/services/bitcoin/crowdfunds" basic title={c.crowdfundsTitle}>
                    <Icon name="heart outline" aria-hidden="true" />
                    {c.crowdfundsButton}
                  </Button>
                ) : null}
                {hubUi.bitcoinLightning ? (
                  <Button as={Link} to="/services/lightning" basic title={c.lightningTitle}>
                    <Icon name="bolt" aria-hidden="true" />
                    {c.lightningButton}
                  </Button>
                ) : null}
                <Button as={Link} to="/services/bitcoin/node" basic title={c.nodeButtonTitle}>
                  <Icon name="server" aria-hidden="true" />
                  {c.nodeButton}
                </Button>
                {hubUi.bitcoinExplorer ? (
                  <Button as={Link} to="/services/bitcoin/blocks" basic title={c.explorerTitle}>
                    <Icon name="search" aria-hidden="true" />
                    {c.explorer}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
          <p
            id="bitcoin-home-summary"
            style={{ marginTop: '0.5em', color: '#666', marginBottom: '0.5em', maxWidth: '42rem', lineHeight: 1.45 }}
          >
            <strong>{c.summary.yours}</strong> {c.summary.yoursBody}{' '}
            <Link to="/settings/bitcoin-wallet">{c.summary.walletSettings}</Link>.{' '}
            <strong>{c.summary.hub}</strong> {c.summary.hubBody(isRegtest)}
            {isRegtest ? (
              <>
                {' '}
                <strong>{c.summary.regtestLead}</strong> {c.summary.regtestBefore}{' '}
                <Link to="/services/bitcoin/faucet">{c.summary.faucetLink}</Link> {c.summary.regtestAfter}
              </>
            ) : null}
          </p>
          <HubRegtestAdminTokenPanel
            network={bitcoinNetwork || 'mainnet'}
            adminTokenProp={this.props && this.props.adminToken}
          />
          <BitcoinWalletBranchBar identity={(this.props && this.props.identity) || {}} />
          </section>
        </Segment>

        <Segment
          style={{
            marginTop: '-1px',
            padding: '0.75em 1em',
            background: 'linear-gradient(92deg, #f7f5ef 0%, #ebe6d8 45%, #e8e4d6 100%)',
            borderColor: '#d4cfc0'
          }}
        >
          <section aria-labelledby="bitcoin-home-wealth-heading">
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.65rem', justifyContent: 'space-between' }}>
            <span id="bitcoin-home-wealth-heading" style={{ fontWeight: 600, color: '#3d3a33', fontSize: '0.95em' }}>{c.wealth.title}</span>
            <span style={{ color: '#5c574c', fontSize: '0.85em', maxWidth: '36rem', lineHeight: 1.4 }}>
              {c.wealth.body}
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
              <Button as={Link} to="/documents" size="small" basic icon labelPosition="left">
                <Icon name="file alternate outline" /> {c.wealth.documents}
              </Button>
              {hubUi.peers ? (
                <Button as={Link} to="/peers" size="small" basic icon labelPosition="left">
                  <Icon name="users" /> {c.wealth.peers}
                </Button>
              ) : null}
            </div>
          </div>
          </section>
        </Segment>

        <Segment style={{ marginTop: '-1px', borderColor: '#d9e2f3', background: '#f8fbff' }}>
          <section aria-labelledby="operator-managed-deposits-heading">
            <Header as="h3" id="operator-managed-deposits-heading" style={{ marginBottom: '0.35em' }}>
              {c.deposits.title}
            </Header>
            <p style={{ color: '#4b5b73', marginBottom: '0.75em', maxWidth: '54rem', lineHeight: 1.45 }}>
              {c.deposits.body}
            </p>
            <Table compact celled unstackable size="small" style={{ marginBottom: '0.5em' }}>
              <Table.Body>
                <Table.Row>
                  <Table.Cell width={5}><strong>{c.deposits.client}</strong></Table.Cell>
                  <Table.Cell>{t.common.sats(clientWalletSats)}</Table.Cell>
                  <Table.Cell style={{ color: '#666' }}>{c.deposits.clientNote}</Table.Cell>
                </Table.Row>
                <Table.Row>
                  <Table.Cell><strong>{c.deposits.hub}</strong></Table.Cell>
                  <Table.Cell>{t.common.sats(hubWalletSats)}</Table.Cell>
                  <Table.Cell style={{ color: '#666' }}>{c.deposits.hubNote(isRegtest)}</Table.Cell>
                </Table.Row>
                <Table.Row>
                  <Table.Cell><strong>{c.deposits.shared}</strong></Table.Cell>
                  <Table.Cell>{t.common.sats(sharedSessionsSats)}</Table.Cell>
                  <Table.Cell style={{ color: '#666' }}>{c.deposits.sharedNote}</Table.Cell>
                </Table.Row>
                <Table.Row>
                  <Table.Cell><strong>{c.deposits.payjoin}</strong></Table.Cell>
                  <Table.Cell>{c.deposits.payjoinActive(Number(payjoinSnapshot.activeNotExpired || 0))}</Table.Cell>
                  <Table.Cell style={{ color: '#666' }}>
                    {c.deposits.payjoinAwaiting(Number(payjoinSnapshot.awaitingCompletion || 0))}
                  </Table.Cell>
                </Table.Row>
              </Table.Body>
            </Table>
            <div style={{ display: 'flex', gap: '0.5em', flexWrap: 'wrap' }}>
              <Button as={Link} to="/services/lightning" size="small" basic icon labelPosition="left">
                <Icon name="bolt" /> {c.deposits.manageLightning}
              </Button>
              <Button as={Link} to="/payments#wealth-payjoin-board" size="small" basic icon labelPosition="left">
                <Icon name="shield alternate" /> {c.deposits.managePayjoin}
              </Button>
              <Button as={Link} to="/settings/bitcoin-wallet" size="small" basic icon labelPosition="left">
                <Icon name="key" /> {c.deposits.walletBoundary}
              </Button>
            </div>
          </section>
        </Segment>

        {!hasUpstream && (
          <Message warning>
            <Message.Header>{c.upstreamMissing.title}</Message.Header>
            <p>{c.upstreamMissing.body}</p>
          </Message>
        )}

        {hasUpstream && !this.state.loading && !this.state.refreshing && !bitcoinReady && (
          <Message info>
            <Message.Header>{bitcoinHealthLabel}</Message.Header>
            <p style={{ margin: '0.35em 0 0', fontSize: '0.9em', lineHeight: 1.45 }}>
              {bitcoinHealthHint}
              {bitcoinHealth === 'off' ? ` ${health.regtestHint}` : null}{' '}
              {c.unavailable.identityNote}{' '}
              <Link to="/settings/admin">{c.unavailable.admin}</Link>.
            </p>
          </Message>
        )}

        {hasUpstream && bitcoinReady && (
          <Message size="small" style={{ marginBottom: '0.75em' }}>
            <Message.Header>{c.checklist.title}</Message.Header>
            <List bulleted style={{ margin: '0.35em 0 0', fontSize: '0.88em', color: '#555' }}>
              <List.Item>{c.checklist.adminToken(isRegtest)}</List.Item>
              <List.Item>
                <strong>{c.checklist.payjoinLead}</strong> {c.checklist.payjoin}
                <details className="hub-developer-details">
                  <summary>{t.common.developerDetails}</summary>
                  {c.checklist.payjoinDeveloper}
                </details>
              </List.Item>
              <List.Item>
                <strong>{c.checklist.lightningLead}</strong> {c.checklist.lightning}
              </List.Item>
            </List>
          </Message>
        )}

        {this.state.error && (
          <Message negative>
            <Message.Header>{c.refreshFailed}</Message.Header>
            <p style={{ margin: '0.35em 0 0' }}>{this.state.error}</p>
            <Button
              type="button"
              size="small"
              style={{ marginTop: '0.75em' }}
              loading={this.state.refreshing}
              disabled={this.state.refreshing}
              onClick={() => this.refresh()}
            >
              <Icon name="refresh" />
              {t.common.actions.retry}
            </Button>
          </Message>
        )}

        <Segment loading={this.state.loading}>
          <Header as='h3'>{c.serviceHealth.title}</Header>
          <p style={{ color: '#666', marginBottom: '0.5em' }}>{c.serviceHealth.intro}</p>
          <p style={{ fontSize: '0.88em', color: '#666', margin: '0 0 0.65em', lineHeight: 1.45 }}>
            <strong>{c.serviceHealth.beacon}</strong>{' '}
            <Link to="/settings/admin/beacon-federation">{c.serviceHealth.beaconFederation}</Link>
          </p>
          <details className="hub-developer-details" style={{ fontSize: '0.88em', color: '#666', margin: '0 0 0.65em' }}>
            <summary>{t.common.developerDetails}</summary>
            <a href="/services/distributed/epoch" target="_blank" rel="noopener noreferrer">{c.serviceHealth.epochJson}</a>
            {' · '}
            <a href="/services/distributed/manifest" target="_blank" rel="noopener noreferrer">{c.serviceHealth.manifestJson}</a>
          </details>
          <div><strong>{c.serviceHealth.bitcoin}</strong>{' '}
            {this.state.loading || this.state.refreshing ? health.checking : bitcoinHealthLabel}
          </div>
          <div style={{ color: '#666', marginBottom: '0.5em', lineHeight: 1.45 }}>
            {bitcoinReady && this.state.bitcoinStatus && this.state.bitcoinStatus.message
              ? this.state.bitcoinStatus.message
              : null}
            {!bitcoinReady && !this.state.loading && !this.state.refreshing && bitcoinStatusCode ? (
              <details className="hub-developer-details">
                <summary>{t.common.developerDetails}</summary>
                {health.detail([bitcoinStatusCode, this.state.bitcoinStatus && this.state.bitcoinStatus.message].filter(Boolean).join(' · '))}
              </details>
            ) : null}
          </div>
          {bitcoinReady && this.state.bitcoinStatus && this.state.bitcoinStatus.balance != null && (
            <div>
              <strong>{c.serviceHealth.hubBalance}</strong> {t.common.sats(hubWalletSats)}{' '}
              {c.serviceHealth.hubBalanceNote(isRegtest)}
            </div>
          )}
          {bitcoinReady && this.state.bitcoinStatus && this.state.bitcoinStatus.beacon && (
            <div><strong>{c.serviceHealth.beaconBalance}</strong> {t.common.sats(this.state.bitcoinStatus.beacon.balanceSats || 0)} {c.serviceHealth.beaconEpoch(this.state.bitcoinStatus.beacon.clock || 0)}</div>
          )}
          <div><strong>{c.serviceHealth.lightning}</strong> {this.state.lightningStatus && this.state.lightningStatus.status === 'NOT_CONFIGURED'
            ? c.serviceHealth.lightningNotConfigured(isRegtest)
            : (this.state.lightningStatus && this.state.lightningStatus.status === 'STUB')
              ? c.serviceHealth.lightningStub
              : (this.state.lightningStatus && this.state.lightningStatus.status
                ? (t.bitcoin.lightning.statusLabels[String(this.state.lightningStatus.status)] || this.state.lightningStatus.status)
                : c.serviceHealth.lightningUnknown)}</div>
          <div style={{ color: '#666' }}>{this.state.lightningStatus && this.state.lightningStatus.message ? this.state.lightningStatus.message : ''}</div>
        </Segment>

        <Segment id="bitcoin-home-node">
          <section aria-labelledby="bitcoin-home-node-heading">
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.5em' }}>
              <div>
                <Header as='h3' id="bitcoin-home-node-heading" style={{ margin: 0 }}>{c.nodeCard.title}</Header>
                <p style={{ color: '#666', margin: '0.25em 0 0' }}>
                  {bc && bc.blocks != null
                    ? c.nodeCard.summary(bc.blocks, nodePeers.length, this.state.bitcoinStatus.mempoolTxCount)
                    : c.nodeCard.intro}
                </p>
              </div>
              <Button as={Link} to="/services/bitcoin/node" basic icon labelPosition="left">
                <Icon name="server" />
                {c.nodeCard.open}
              </Button>
            </div>
          </section>
        </Segment>

        <Segment loading={this.state.loading}>
          <Header as='h3'>{c.wallet.title}</Header>
          <p style={{ color: '#666', marginBottom: '0.5em' }}>
            <strong>{c.wallet.yoursLead}</strong> {c.wallet.yours}{' '}
            <strong>{c.wallet.hubLead}</strong> {c.wallet.hub(isRegtest)}{' '}
            <strong>{c.wallet.documentsLead}</strong> {c.wallet.documentsBefore} <Link to="/documents">{c.wallet.distribute}</Link> {c.wallet.documentsAfter}
            {' '}
            {(hubUi.bitcoinPayments || hubUi.bitcoinLightning)
              ? c.wallet.hubRuns(!!hubUi.bitcoinPayments, !!hubUi.bitcoinLightning)
              : c.wallet.turnOnFeatures}
            {!wallet.hasPrivateKey && wallet.walletId && (
              <span style={{ display: 'block', marginTop: '0.25em', color: '#0a6' }}>
                <Icon name='eye' /> {c.wallet.watchOnly}
              </span>
            )}
          </p>
          <div><strong>{c.wallet.walletId}</strong> <code>{wallet.walletId || shared.notAvailable}</code></div>
          <div><strong>{c.wallet.fingerprint}</strong> <code>{wallet.fingerprint || shared.notAvailable}</code></div>
          <div><strong>{c.wallet.keysOnHub}</strong> {wallet.hasPrivateKey ? c.wallet.keysYes : c.wallet.keysNo}</div>
          <div style={{ marginTop: '0.75em' }}><strong>{c.wallet.balance}</strong> {t.common.sats(wallet.balanceSats)}</div>
          <div><strong>{c.wallet.confirmed}</strong> {t.common.sats(wallet.confirmedSats)}</div>
          <div><strong>{c.wallet.unconfirmed}</strong> {t.common.sats(wallet.unconfirmedSats)}</div>
          {wallet.balanceSats === 0 && bitcoinNetwork === 'regtest' && (
            <div style={{ marginTop: '0.5em', color: '#0a6', fontSize: '0.9em' }}>
              <Icon name='info circle' /> {c.wallet.regtestZero}
            </div>
          )}
          <div style={{ marginTop: '0.5em' }}>
            <strong>{c.wallet.receiveAddress}</strong>{' '}
            <code>{wallet.address || shared.notAvailable}</code>
            {wallet.address ? (
              <Button
                basic
                size='mini'
                style={{ marginLeft: '0.5em' }}
                onClick={() => this.handleNextReceiveAddress()}
                title={c.wallet.nextAddressTitle}
              >
                <Icon name='plus' />
                {c.wallet.nextAddress}
              </Button>
            ) : null}
          </div>
          <div><strong>{c.wallet.receiveIndex}</strong> {wallet.receiveIndex}</div>
          {hubUi.bitcoinPayments ? (
            <React.Fragment>
              <div style={{ marginTop: '0.75em' }}>
                <Checkbox
                  toggle
                  checked={!!this.state.payjoinEnabled}
                  onChange={(e, data) => {
                    const v = !!(data && data.checked);
                    savePayjoinPreferences({ operatorDeposit: v });
                    this.setState({ payjoinEnabled: v });
                  }}
                  label={c.wallet.payjoinToggle}
                  disabled={!(this.state.payjoinCapabilities && this.state.payjoinCapabilities.available)}
                />
              </div>
              <div style={{ marginTop: '0.25em', color: '#666' }}>
                {c.wallet.payjoinStatus}{' '}
                <strong>{this.state.payjoinCapabilities && this.state.payjoinCapabilities.available ? c.wallet.payjoinAvailable : t.common.states.unavailable}</strong>
              </div>
            </React.Fragment>
          ) : null}
        </Segment>

        <Segment>
          <Header as='h3'>{c.lookup.title}</Header>
          <p style={{ color: '#666', marginBottom: '0.5em' }}>
            <Icon name='search' /> {c.lookup.intro}
          </p>
          <Form>
            <Form.Field>
              <label htmlFor='bitcoin-lookup-address'>{c.lookup.label(bitcoinNetwork)}</label>
              <div style={{ display: 'flex', gap: '0.5em', flexWrap: 'wrap', alignItems: 'center' }}>
                <Input
                  id='bitcoin-lookup-address'
                  placeholder={addressPlaceholder}
                  value={this.state.lookupAddress}
                  onChange={(e) => this.setState({ lookupAddress: e.target.value })}
                  style={{ flex: '1 1 16em', minWidth: '14em' }}
                />
                {wallet.address && (
                  <Button
                    type='button'
                    basic
                    onClick={() => this.setState({ lookupAddress: wallet.address })}
                    title={c.lookup.useMineTitle}
                  >
                    {c.lookup.useMine}
                  </Button>
                )}
                <Button
                  primary
                  loading={this.state.lookupLoading}
                  onClick={() => this.handleLookupAddress()}
                  disabled={!bitcoinReady || !(this.state.lookupAddress || '').trim()}
                >
                  <Icon name='search' />
                  {c.lookup.submit}
                </Button>
              </div>
            </Form.Field>
          </Form>
          {this.state.lookupResult && (
            <Message
              style={{ marginTop: '1em' }}
              negative={!!this.state.lookupResult.error}
              positive={!this.state.lookupResult.error}
            >
              <Message.Header>
                {this.state.lookupResult.error ? c.lookup.failed : c.lookup.ok}
              </Message.Header>
              {this.state.lookupResult.error ? (
                <p>{this.state.lookupResult.error}</p>
              ) : (
                <div>
                  <div><strong>{c.lookup.balance}</strong> {t.common.sats(this.state.lookupResult.balanceSats || 0)}</div>
                  {this.state.lookupResult.network && <div><strong>{c.lookup.network}</strong> {this.state.lookupResult.network}</div>}
                </div>
              )}
            </Message>
          )}
        </Segment>

        {hubUi.bitcoinCrowdfund ? (
          <Segment id="fabric-bitcoin-crowdfunding">
            <Message info>
              <Message.Header>{c.crowdfunds.title}</Message.Header>
              <p style={{ margin: '0.35em 0 0' }}>
                {c.crowdfunds.before}{' '}
                <Link to="/services/bitcoin/crowdfunds">{c.crowdfunds.link}</Link> {c.crowdfunds.after}
              </p>
            </Message>
          </Segment>
        ) : null}

        {hubUi.bitcoinPayments ? (
        <Segment>
          <Header as='h3'>{c.sendMoved.title}</Header>
          <p style={{ color: '#666', marginBottom: 0 }}>
            {c.sendMoved.body}{' '}
            <Link to="/services/bitcoin/transactions?scope=wallet#fabric-federation-wallet-panel">{c.sendMoved.link}</Link>.
          </p>
        </Segment>
        ) : null}

        <Segment>
          <Button basic size='small' onClick={() => this.setState({ advancedOpen: !this.state.advancedOpen })}>
            <Icon name='cogs' />
            {this.state.advancedOpen ? c.utxos.hide : c.utxos.show}
          </Button>
          {this.state.advancedOpen && (
            <div style={{ marginTop: '0.75em' }}>
              <Header as='h4'>{c.utxos.title}</Header>
              <p style={{ color: '#666', marginBottom: '0.5em' }}>{c.utxos.intro}</p>
              {this.state.utxos.length === 0 ? (
                <p style={{ color: '#666' }}>{c.utxos.empty}</p>
              ) : (
                <Table compact='very' celled>
                  <Table.Header>
                    <Table.Row>
                      <Table.HeaderCell>{c.utxos.txid}</Table.HeaderCell>
                      <Table.HeaderCell>{c.utxos.vout}</Table.HeaderCell>
                      <Table.HeaderCell>{c.utxos.amount}</Table.HeaderCell>
                      <Table.HeaderCell>{c.utxos.confirmations}</Table.HeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {this.state.utxos.map((utxo, listIndex) => (
                      <Table.Row key={`${utxo.txid || listIndex}:${utxo.vout || 0}`}>
                        <Table.Cell><code>{this.trimHash(utxo.txid || utxo.id || '')}</code></Table.Cell>
                        <Table.Cell>{utxo.vout != null ? utxo.vout : t.common.none}</Table.Cell>
                        <Table.Cell>{utxo.amountSats != null ? t.common.sats(utxo.amountSats) : (utxo.amount != null && Number.isFinite(Number(utxo.amount)) ? t.common.sats(Math.round(Number(utxo.amount) * SATS_PER_BTC)) : t.common.none)}</Table.Cell>
                        <Table.Cell>{utxo.confirmations != null ? utxo.confirmations : t.common.none}</Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              )}
            </div>
          )}
        </Segment>

        <Modal open={this.state.settingsOpen} onClose={() => this.setState({ settingsOpen: false })} size='small'>
          <Modal.Header>{c.upstream.title}</Modal.Header>
          <Modal.Content>
            <Form>
              <Form.Field>
                <label htmlFor='bitcoin-upstream-explorer'>{c.upstream.explorer}</label>
                <Input
                  id='bitcoin-upstream-explorer'
                  placeholder='https://explorer.fabric.pub'
                  value={this.state.upstreamDraft.explorerBaseUrl}
                  onChange={(e) => this.setState({ upstreamDraft: { ...this.state.upstreamDraft, explorerBaseUrl: e.target.value } })}
                />
              </Form.Field>
              <Form.Field>
                <label htmlFor='bitcoin-upstream-payments'>{c.upstream.payments}</label>
                <Input
                  id='bitcoin-upstream-payments'
                  placeholder='https://payments.fabric.pub'
                  value={this.state.upstreamDraft.paymentsBaseUrl}
                  onChange={(e) => this.setState({ upstreamDraft: { ...this.state.upstreamDraft, paymentsBaseUrl: e.target.value } })}
                />
              </Form.Field>
              <Form.Field>
                <label htmlFor='bitcoin-upstream-lightning'>{c.upstream.lightning}</label>
                <Input
                  id='bitcoin-upstream-lightning'
                  placeholder='https://lightning.fabric.pub'
                  value={this.state.upstreamDraft.lightningBaseUrl}
                  onChange={(e) => this.setState({ upstreamDraft: { ...this.state.upstreamDraft, lightningBaseUrl: e.target.value } })}
                />
              </Form.Field>
              <Form.Field>
                <label htmlFor='bitcoin-upstream-payjoin'>{c.upstream.payjoin}</label>
                <Input
                  id='bitcoin-upstream-payjoin'
                  placeholder='https://hub.fabric.pub/services/payjoin'
                  value={this.state.upstreamDraft.payjoinBaseUrl || ''}
                  onChange={(e) => this.setState({ upstreamDraft: { ...this.state.upstreamDraft, payjoinBaseUrl: e.target.value } })}
                />
              </Form.Field>
              <Form.Field>
                <label htmlFor='bitcoin-upstream-token'>{c.upstream.token}</label>
                <Input
                  id='bitcoin-upstream-token'
                  type='password'
                  placeholder={c.upstream.tokenPlaceholder}
                  value={this.state.upstreamDraft.apiToken}
                  onChange={(e) => this.setState({ upstreamDraft: { ...this.state.upstreamDraft, apiToken: e.target.value } })}
                />
              </Form.Field>
            </Form>
          </Modal.Content>
          <Modal.Actions>
            <Button onClick={() => this.setState({ settingsOpen: false })}>{t.common.actions.cancel}</Button>
            <Button
              primary
              onClick={() => {
                const saved = saveUpstreamSettings(this.state.upstreamDraft);
                this.setState({ upstream: saved, settingsOpen: false }, () => this.refresh());
              }}
            >
              {t.common.actions.save}
            </Button>
          </Modal.Actions>
        </Modal>
      </div>
    );
  }
}

module.exports = BitcoinHome;
