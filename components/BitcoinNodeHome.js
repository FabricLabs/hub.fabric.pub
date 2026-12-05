'use strict';

const React = require('react');
const { Link } = require('react-router-dom');
const {
  Button,
  Form,
  Header,
  Icon,
  Input,
  Message,
  Segment,
  Table
} = require('semantic-ui-react');

const {
  broadcastRawTransaction,
  fetchBitcoinNetworkSummary,
  fetchBitcoinPeers,
  fetchBitcoinStatus,
  loadUpstreamSettings
} = require('../functions/bitcoinClient');
const { readHubAdminTokenFromBrowser } = require('../functions/hubAdminTokenBrowser');
const { loadHubUiFeatureFlags, subscribeHubUiFeatureFlags } = require('../functions/hubUiFeatureFlags');
const { UI_NUMBER_LOG_EXP_THRESHOLD } = require('../constants');
const t = require('../locales/en');

const c = t.bitcoin.home;
const shared = t.bitcoin.shared;
const health = t.bitcoin.health;
const nodeCopy = t.bitcoin.node;

function bitcoinHealthState (status) {
  if (!status || typeof status !== 'object') return 'unknown';
  if (status.available === true) return 'ok';
  const code = String(status.status || '').toUpperCase();
  if (code === 'STARTING') return 'starting';
  if (code === 'UNAVAILABLE') return 'off';
  if (code) return 'unreachable';
  return 'unknown';
}

/**
 * Bitcoin node console: chain, mempool, network, soft-fork deployments, Bitcoin Core peers,
 * transaction lookup, and raw transaction broadcast. Split out of the Bitcoin dashboard.
 */
class BitcoinNodeHome extends React.Component {
  constructor (props) {
    super(props);
    this.state = {
      loading: true,
      refreshing: false,
      upstream: loadUpstreamSettings(),
      bitcoinStatus: { available: false, status: 'STARTING' },
      nodePeers: [],
      nodeNetwork: {},
      rawTxHex: '',
      rawTxResult: null,
      txLookupId: '',
      txLookupError: null,
      hubUiFlagsRev: 0,
      bitcoinPeerSortColumn: 'bytes',
      bitcoinPeerSortDirection: 'descending'
    };
  }

  componentDidMount () {
    this._unsubFlags = subscribeHubUiFeatureFlags(() => {
      this.setState((s) => ({ hubUiFlagsRev: (s.hubUiFlagsRev || 0) + 1 }));
    });
    this.refresh();
  }

  componentWillUnmount () {
    if (typeof this._unsubFlags === 'function') this._unsubFlags();
  }

  async refresh () {
    this.setState({ refreshing: true });
    const upstream = this.state.upstream;
    const [bitcoinStatus, nodePeers, nodeNetwork] = await Promise.all([
      fetchBitcoinStatus(upstream).catch(() => ({ available: false, status: 'UNAVAILABLE' })),
      fetchBitcoinPeers(upstream).catch(() => []),
      fetchBitcoinNetworkSummary(upstream).catch(() => ({}))
    ]);
    this.setState({
      loading: false,
      refreshing: false,
      bitcoinStatus: bitcoinStatus || { available: false, status: 'UNAVAILABLE' },
      nodePeers: Array.isArray(nodePeers) ? nodePeers : [],
      nodeNetwork: nodeNetwork && typeof nodeNetwork === 'object' ? nodeNetwork : {}
    });
  }

  formatDifficulty (value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return t.common.none;
    if (n >= UI_NUMBER_LOG_EXP_THRESHOLD) return n.toExponential(4);
    return n.toLocaleString();
  }

  formatFeeRate (btcPerKvB) {
    const n = Number(btcPerKvB);
    if (!Number.isFinite(n)) return t.common.none;
    return c.console.feeRate((n * 100000).toLocaleString(undefined, { maximumFractionDigits: 3 }));
  }

  formatBytes (n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v < 0) return t.common.none;
    if (v < 1024) return `${Math.round(v)} B`;
    if (v < 1048576) return `${(v / 1024).toFixed(1)} KiB`;
    return `${(v / 1048576).toFixed(2)} MiB`;
  }

  _bitcoinPeerSortValue (p, col) {
    switch (col) {
      case 'addr':
        return String((p && (p.addr || p.addrbind)) || '').toLowerCase();
      case 'direction':
        return p && p.inbound ? 0 : 1;
      case 'ping':
        return Number(p && p.pingtime) || 0;
      case 'bytes':
        return (Number(p && p.bytesrecv) || 0) + (Number(p && p.bytessent) || 0);
      case 'subver':
        return String((p && p.subver) || '').toLowerCase();
      case 'height':
        return Number(p && p.synced_headers) || 0;
      default:
        return 0;
    }
  }

  _sortedBitcoinNodePeers (nodePeers) {
    const col = this.state.bitcoinPeerSortColumn || 'bytes';
    const dir = this.state.bitcoinPeerSortDirection === 'ascending' ? 1 : -1;
    const arr = Array.isArray(nodePeers) ? nodePeers.slice() : [];
    arr.sort((a, b) => {
      const va = this._bitcoinPeerSortValue(a, col);
      const vb = this._bitcoinPeerSortValue(b, col);
      if (typeof va === 'string' || typeof vb === 'string') {
        return String(va).localeCompare(String(vb)) * dir;
      }
      if (va !== vb) return va > vb ? dir : -dir;
      return String((a && a.addr) || '').localeCompare(String((b && b.addr) || ''));
    });
    return arr;
  }

  _handleBitcoinPeerSort (col) {
    this.setState((s) => {
      if (s.bitcoinPeerSortColumn === col) {
        return {
          bitcoinPeerSortDirection: s.bitcoinPeerSortDirection === 'ascending' ? 'descending' : 'ascending'
        };
      }
      const numeric = col === 'ping' || col === 'bytes' || col === 'height' || col === 'direction';
      return {
        bitcoinPeerSortColumn: col,
        bitcoinPeerSortDirection: numeric ? 'descending' : 'ascending'
      };
    });
  }

  async handleBroadcastRawTx () {
    const token = this.props.adminToken;
    if (!token) {
      this.setState({ rawTxResult: { error: t.common.errors.adminTokenRequired } });
      return;
    }
    const settings = { ...this.state.upstream, apiToken: token };
    try {
      const r = await broadcastRawTransaction(settings, this.state.rawTxHex);
      const err = r && (r.error || r.message);
      if (err) {
        this.setState({ rawTxResult: { error: String(err) } });
        return;
      }
      this.setState({ rawTxResult: r, rawTxHex: '' });
      await this.refresh();
    } catch (error) {
      this.setState({ rawTxResult: { error: error && error.message ? error.message : String(error) } });
    }
  }

  handleTxLookup () {
    const id = String(this.state.txLookupId || '').trim();
    if (!/^[0-9a-fA-F]{64}$/.test(id)) {
      this.setState({ txLookupError: c.tools.txidInvalid });
      return;
    }
    const f = loadHubUiFeatureFlags();
    if (!f.bitcoinExplorer) {
      this.setState({
        txLookupError: shared.explorerRoutesOff
      });
      return;
    }
    this.setState({ txLookupError: null });
    const nav = this.props.navigate;
    if (typeof nav === 'function') nav(`/services/bitcoin/transactions/${encodeURIComponent(id)}`);
    else if (typeof window !== 'undefined') window.location.assign(`/services/bitcoin/transactions/${encodeURIComponent(id)}`);
  }

  render () {
    void this.state.hubUiFlagsRev;
    const hubUi = loadHubUiFeatureFlags();
    const bitcoinReady = !!(this.state.bitcoinStatus && this.state.bitcoinStatus.available);
    const bitcoinNetwork = String((this.state.bitcoinStatus && this.state.bitcoinStatus.network) || '').toLowerCase();
    const isRegtest = bitcoinNetwork === 'regtest';
    const hasAdminToken = !!readHubAdminTokenFromBrowser(this.props.adminToken);
    const bc = this.state.bitcoinStatus && this.state.bitcoinStatus.blockchain;
    const mp = this.state.bitcoinStatus && this.state.bitcoinStatus.mempoolInfo;
    const nodePeers = Array.isArray(this.state.nodePeers) ? this.state.nodePeers : [];
    const sortedNodePeers = this._sortedBitcoinNodePeers(nodePeers);
    const nn = this.state.nodeNetwork && typeof this.state.nodeNetwork === 'object' ? this.state.nodeNetwork : {};
    const ni = nn.networkInfo && typeof nn.networkInfo === 'object' ? nn.networkInfo : null;
    const depRoot = nn.deployments && typeof nn.deployments === 'object' ? nn.deployments : null;
    const deploymentsInner = depRoot && depRoot.deployments && typeof depRoot.deployments === 'object'
      ? depRoot.deployments
      : null;
    const deploymentEntries = deploymentsInner
      ? Object.entries(deploymentsInner)
      : (depRoot ? Object.entries(depRoot).filter(([k]) => k !== 'deployments') : []);
    const bitcoinHealth = bitcoinHealthState(this.state.bitcoinStatus);
    const bitcoinHealthLabel = bitcoinHealth === 'ok'
      ? health.running(bitcoinNetwork)
      : bitcoinHealth === 'starting'
        ? health.starting
        : bitcoinHealth === 'off'
          ? health.off
          : health.unreachable;

    return (
      <div className='fade-in'>
        <Segment>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5em', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5em', flexWrap: 'wrap' }}>
              <Button as={Link} to='/services/bitcoin' basic size='small' title={shared.backToBitcoinTitle}>
                <Icon name='arrow left' />
                {shared.backToBitcoin}
              </Button>
              <Header as='h2' style={{ margin: 0 }}>
                <Icon name='server' />
                <Header.Content>{nodeCopy.title}</Header.Content>
              </Header>
            </div>
            <Button basic size='small' loading={this.state.refreshing} onClick={() => this.refresh()}>
              <Icon name='refresh' />
              {t.common.actions.refresh}
            </Button>
          </div>
          <p style={{ color: '#666', margin: '0.6em 0 0' }}>{nodeCopy.intro}</p>
        </Segment>

        <Segment loading={this.state.loading}>
          <Header as='h3'>{c.console.chain}</Header>
          <p style={{ color: '#666', marginBottom: '0.75em' }}>
            {c.console.intro}
            {bitcoinHealth !== 'ok' && !this.state.loading && !this.state.refreshing ? ` ${bitcoinHealthLabel}.` : null}
          </p>

          <Table compact celled unstackable size='small' style={{ marginBottom: '1em' }}>
            <Table.Body>
              <Table.Row>
                <Table.Cell><strong>{c.console.chainHeight}</strong></Table.Cell>
                <Table.Cell>{bc && bc.blocks != null ? bc.blocks : (this.state.bitcoinStatus.height != null ? this.state.bitcoinStatus.height : t.common.none)}</Table.Cell>
                <Table.Cell><strong>{c.console.headers}</strong></Table.Cell>
                <Table.Cell>{bc && bc.headers != null ? bc.headers : t.common.none}</Table.Cell>
              </Table.Row>
              <Table.Row>
                <Table.Cell><strong>{c.console.verification}</strong></Table.Cell>
                <Table.Cell>
                  {bc && bc.verificationprogress != null
                    ? `${(Number(bc.verificationprogress) * 100).toFixed(2)}%`
                    : t.common.none}
                  {bc && bc.initialblockdownload ? ` ${c.console.initialSync}` : ''}
                </Table.Cell>
                <Table.Cell><strong>{c.console.difficulty}</strong></Table.Cell>
                <Table.Cell>{bc ? this.formatDifficulty(bc.difficulty) : t.common.none}</Table.Cell>
              </Table.Row>
              <Table.Row>
                <Table.Cell><strong>{c.console.network}</strong></Table.Cell>
                <Table.Cell>{bc && bc.chain ? String(bc.chain) : t.common.none}</Table.Cell>
                <Table.Cell><strong>{c.console.medianTime}</strong></Table.Cell>
                <Table.Cell>
                  {bc && bc.mediantime
                    ? new Date(Number(bc.mediantime) * 1000).toLocaleString()
                    : t.common.none}
                </Table.Cell>
              </Table.Row>
              {(this.state.bitcoinStatus.bitcoinPruned || (bc && bc.pruned)) ? (
                <Table.Row>
                  <Table.Cell><strong>{c.console.pruning}</strong></Table.Cell>
                  <Table.Cell colSpan={3} style={{ fontSize: '0.92em', lineHeight: 1.45 }}>
                    {c.console.prunedBefore}{' '}
                    <strong>
                      {this.state.bitcoinStatus.bitcoinPruneHeight != null
                        ? this.state.bitcoinStatus.bitcoinPruneHeight
                        : (bc && bc.pruneheight != null ? bc.pruneheight : t.common.none)}
                    </strong>{' '}
                    {c.console.prunedAfter}
                  </Table.Cell>
                </Table.Row>
              ) : null}
            </Table.Body>
          </Table>

          <Header as='h4'>{c.console.mempool}</Header>
          <Table compact celled unstackable size='small' style={{ marginBottom: '1em' }}>
            <Table.Body>
              <Table.Row>
                <Table.Cell><strong>{c.console.mempoolTxs}</strong></Table.Cell>
                <Table.Cell>
                  {this.state.bitcoinStatus.mempoolTxCount != null
                    ? this.state.bitcoinStatus.mempoolTxCount
                    : (mp && mp.size != null ? mp.size : t.common.none)}
                </Table.Cell>
                <Table.Cell><strong>{c.console.memoryUsage}</strong></Table.Cell>
                <Table.Cell>{mp && mp.usage != null ? this.formatBytes(mp.usage) : t.common.none}</Table.Cell>
              </Table.Row>
              <Table.Row>
                <Table.Cell><strong>{c.console.mempoolSize}</strong></Table.Cell>
                <Table.Cell>{mp && mp.bytes != null ? this.formatBytes(mp.bytes) : t.common.none}</Table.Cell>
                <Table.Cell><strong>{c.console.mempoolFees}</strong></Table.Cell>
                <Table.Cell>
                  {this.state.bitcoinStatus.mempoolFeeSats != null
                    ? (
                      <>{t.common.sats(this.state.bitcoinStatus.mempoolFeeSats)}</>
                      )
                    : t.common.none}
                  {this.state.bitcoinStatus.mempoolFeesTruncated
                    ? <span style={{ color: '#b60' }}> {c.console.partialSum}</span>
                    : null}
                </Table.Cell>
              </Table.Row>
              <Table.Row>
                <Table.Cell><strong>{c.console.minRelayFee}</strong></Table.Cell>
                <Table.Cell>{mp && mp.minrelaytxfee != null ? this.formatFeeRate(mp.minrelaytxfee) : t.common.none}</Table.Cell>
                <Table.Cell><strong>{c.console.mempoolMinFee}</strong></Table.Cell>
                <Table.Cell>{mp && mp.mempoolminfee != null ? this.formatFeeRate(mp.mempoolminfee) : t.common.none}</Table.Cell>
              </Table.Row>
            </Table.Body>
          </Table>

          <Header as='h4'>{c.console.networkTitle}</Header>
          <Table compact celled unstackable size='small' style={{ marginBottom: '1em' }}>
            <Table.Body>
              <Table.Row>
                <Table.Cell><strong>{c.console.connections}</strong></Table.Cell>
                <Table.Cell>
                  {ni
                    ? c.console.connectionsValue(ni.connections != null ? ni.connections : t.common.none, ni.connections_in != null ? ni.connections_in : 0, ni.connections_out != null ? ni.connections_out : 0)
                    : t.common.none}
                </Table.Cell>
                <Table.Cell><strong>{c.console.relayFee}</strong></Table.Cell>
                <Table.Cell>{ni && ni.relayfee != null ? this.formatFeeRate(ni.relayfee) : t.common.none}</Table.Cell>
              </Table.Row>
              <Table.Row>
                <Table.Cell><strong>{c.console.userAgent}</strong></Table.Cell>
                <Table.Cell colSpan='3'>{ni && ni.subversion ? String(ni.subversion) : t.common.none}</Table.Cell>
              </Table.Row>
              <Table.Row>
                <Table.Cell><strong>{c.console.protocol}</strong></Table.Cell>
                <Table.Cell colSpan='3'>
                  {ni
                    ? c.console.protocolValue(ni.protocolversion != null ? ni.protocolversion : t.common.none, ni.version != null ? ni.version : t.common.none)
                    : t.common.none}
                </Table.Cell>
              </Table.Row>
              {Array.isArray(this.state.bitcoinStatus.p2pAddNodeTargets) && this.state.bitcoinStatus.p2pAddNodeTargets.length > 0 && (
                <Table.Row>
                  <Table.Cell><strong>{c.console.playnet}</strong></Table.Cell>
                  <Table.Cell colSpan='3'>
                    <span style={{ color: '#555' }}>{c.console.playnetLead} </span>
                    {this.state.bitcoinStatus.p2pAddNodeTargets.map((h, i) => (
                      <span key={String(h) + i}>
                        {i > 0 ? ', ' : ''}
                        <code>{h}</code>
                      </span>
                    ))}
                  </Table.Cell>
                </Table.Row>
              )}
            </Table.Body>
          </Table>

          <Header as='h4'>{c.console.deployments}</Header>
          {deploymentEntries.length === 0 ? (
            <p style={{ color: '#666', marginBottom: '1em' }}>{c.console.deploymentsEmpty}</p>
          ) : (
            <Table compact celled unstackable size='small' style={{ marginBottom: '1em' }}>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>{c.console.deployment}</Table.HeaderCell>
                  <Table.HeaderCell>{c.console.status}</Table.HeaderCell>
                  <Table.HeaderCell>{c.console.heightBit}</Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {deploymentEntries.map(([name, info]) => {
                  const row = info && typeof info === 'object' ? info : {};
                  const active = row.active === true ? c.console.active : (row.active === false ? c.console.inactive : t.common.none);
                  const h = row.height != null ? row.height : (row.min_activation_height != null ? row.min_activation_height : t.common.none);
                  const bit = row.bip9 && row.bip9.bit != null ? row.bip9.bit : row.bit;
                  return (
                    <Table.Row key={name}>
                      <Table.Cell><code>{name}</code></Table.Cell>
                      <Table.Cell>{active}{row.type ? ` · ${row.type}` : ''}</Table.Cell>
                      <Table.Cell>{h}{bit != null && bit !== '' ? c.console.bit(bit) : ''}</Table.Cell>
                    </Table.Row>
                  );
                })}
              </Table.Body>
            </Table>
          )}

          <Header as='h4'>{c.console.peers(nodePeers.length)}</Header>
          {nodePeers.length === 0 ? (
            <div style={{ marginBottom: '1em' }}>
              <p style={{ color: '#666', margin: '0 0 0.5em' }}>
                {bitcoinReady
                  ? (
                    <>
                      {ni && Number(ni.connections) > 0
                        ? (
                          <span>{c.console.peersTableFailed(Number(ni.connections))}</span>
                          )
                        : (
                          <span>
                            {c.console.noPeers}
                            {isRegtest
                              ? (
                                <>
                                  {' '}{c.console.noPeersRegtest}{' '}
                                  {c.console.noPeersFaucetBefore}{' '}
                                  <a href="https://hub.fabric.pub/services/bitcoin/faucet" target="_blank" rel="noopener noreferrer">{c.console.noPeersFaucetLink}</a>
                                  {c.console.noPeersFaucetAfter}
                                </>
                                )
                              : ` ${c.console.noPeersMainnet}`}
                          </span>
                          )}
                    </>
                    )
                  : (
                    <>{bitcoinHealthLabel}. {c.console.peersOffline}</>
                    )}
              </p>
              {bitcoinReady && isRegtest && !(ni && Number(ni.connections) > 0) ? (
                <details className="hub-developer-details" style={{ margin: '0 0 0.5em', color: '#666' }}>
                  <summary>{t.common.developerDetails}</summary>
                  {c.console.noPeersDeveloper}
                </details>
              ) : null}
              <Button
                type="button"
                size="small"
                basic
                icon
                labelPosition="left"
                loading={this.state.refreshing}
                disabled={this.state.refreshing}
                onClick={() => this.refresh()}
              >
                <Icon name="refresh" />
                {bitcoinReady ? c.console.refreshPeers : t.common.actions.retry}
              </Button>
            </div>
          ) : (
            <div style={{ overflowX: 'auto', marginBottom: '1em' }}>
              <Table compact celled unstackable sortable size='small'>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell
                      sorted={this.state.bitcoinPeerSortColumn === 'addr' ? this.state.bitcoinPeerSortDirection : null}
                      onClick={() => this._handleBitcoinPeerSort('addr')}
                    >
                      {c.console.address}
                    </Table.HeaderCell>
                    <Table.HeaderCell
                      sorted={this.state.bitcoinPeerSortColumn === 'direction' ? this.state.bitcoinPeerSortDirection : null}
                      onClick={() => this._handleBitcoinPeerSort('direction')}
                    >
                      {c.console.direction}
                    </Table.HeaderCell>
                    <Table.HeaderCell
                      sorted={this.state.bitcoinPeerSortColumn === 'ping' ? this.state.bitcoinPeerSortDirection : null}
                      onClick={() => this._handleBitcoinPeerSort('ping')}
                    >
                      {c.console.ping}
                    </Table.HeaderCell>
                    <Table.HeaderCell
                      sorted={this.state.bitcoinPeerSortColumn === 'bytes' ? this.state.bitcoinPeerSortDirection : null}
                      onClick={() => this._handleBitcoinPeerSort('bytes')}
                    >
                      {c.console.traffic}
                    </Table.HeaderCell>
                    <Table.HeaderCell
                      sorted={this.state.bitcoinPeerSortColumn === 'subver' ? this.state.bitcoinPeerSortDirection : null}
                      onClick={() => this._handleBitcoinPeerSort('subver')}
                    >
                      {c.console.userAgent}
                    </Table.HeaderCell>
                    <Table.HeaderCell
                      sorted={this.state.bitcoinPeerSortColumn === 'height' ? this.state.bitcoinPeerSortDirection : null}
                      onClick={() => this._handleBitcoinPeerSort('height')}
                    >
                      {c.console.height}
                    </Table.HeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {sortedNodePeers.slice(0, 40).map((p, i) => (
                    <Table.Row key={`${p.id != null ? p.id : i}-${p.addr || i}`}>
                      <Table.Cell><code style={{ fontSize: '0.85em' }}>{p.addr || p.addrbind || t.common.none}</code></Table.Cell>
                      <Table.Cell>{p.inbound ? 'inbound' : 'outbound'}</Table.Cell>
                      <Table.Cell>{p.pingtime != null ? Number(p.pingtime).toFixed(0) : t.common.none}</Table.Cell>
                      <Table.Cell>
                        {p.bytesrecv != null || p.bytessent != null
                          ? `${p.bytesrecv != null ? this.formatBytes(p.bytesrecv) : t.common.none} / ${p.bytessent != null ? this.formatBytes(p.bytessent) : t.common.none}`
                          : t.common.none}
                      </Table.Cell>
                      <Table.Cell style={{ maxWidth: '14em', wordBreak: 'break-word', fontSize: '0.85em' }}>
                        {p.subver || t.common.none}
                      </Table.Cell>
                      <Table.Cell>
                        {p.synced_headers != null
                          ? p.synced_headers
                          : (p.synced_blocks != null ? p.synced_blocks : (p.startingheight != null ? p.startingheight : t.common.none))}
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </div>
          )}

          <Header as='h4'>{c.tools.title}</Header>
          <Form style={{ marginBottom: '0.75em' }}>
            <Form.Group widths='equal'>
              <Form.Field>
                <label htmlFor='bitcoin-tx-lookup'>{c.tools.txidLabel}</label>
                <Input
                  id='bitcoin-tx-lookup'
                  placeholder={c.tools.txidPlaceholder}
                  value={this.state.txLookupId}
                  onChange={(e) => this.setState({ txLookupId: e.target.value, txLookupError: null })}
                />
              </Form.Field>
              <Form.Field style={{ alignSelf: 'flex-end' }}>
                <Button
                  type='button'
                  primary
                  disabled={!bitcoinReady || !hubUi.bitcoinExplorer}
                  title={!hubUi.bitcoinExplorer ? shared.explorerRoutesOff : undefined}
                  onClick={() => this.handleTxLookup()}
                >
                  <Icon name='search' />
                  {c.tools.openTransaction}
                </Button>
              </Form.Field>
            </Form.Group>
            {this.state.txLookupError && (
              <Message negative size='small'>{this.state.txLookupError}</Message>
            )}
          </Form>

          <p style={{ color: '#666', marginBottom: '0.35em' }}>
            <strong>{c.tools.broadcastTitle}</strong> {c.tools.broadcastIntro}
          </p>
          <Form>
            <Form.TextArea
              id='bitcoin-broadcast-hex'
              label={c.tools.broadcastLabel}
              rows={4}
              placeholder={c.tools.broadcastPlaceholder}
              value={this.state.rawTxHex}
              onChange={(e) => this.setState({ rawTxHex: e.target.value, rawTxResult: null })}
              disabled={!hasAdminToken}
            />
            <Button
              type='button'
              color='orange'
              style={{ marginTop: '0.5em' }}
              disabled={!bitcoinReady || !hasAdminToken || !(this.state.rawTxHex || '').trim()}
              onClick={() => this.handleBroadcastRawTx()}
            >
              <Icon name='send' />
              {c.tools.broadcast}
            </Button>
          </Form>
          {this.state.rawTxResult && (
            <Message
              style={{ marginTop: '0.75em' }}
              negative={!!this.state.rawTxResult.error}
              positive={!this.state.rawTxResult.error}
            >
              <Message.Header>{this.state.rawTxResult.error ? c.tools.broadcastFailed : c.tools.broadcastOk}</Message.Header>
              {this.state.rawTxResult.error ? (
                <p>{this.state.rawTxResult.error}</p>
              ) : (
                <p>
                  {c.tools.txidLead}{' '}
                  {this.state.rawTxResult.txid
                    ? (
                      hubUi.bitcoinExplorer ? (
                        <Link to={`/services/bitcoin/transactions/${encodeURIComponent(String(this.state.rawTxResult.txid))}`}>
                          <code>{this.state.rawTxResult.txid}</code>
                        </Link>
                      ) : (
                        <code>{this.state.rawTxResult.txid}</code>
                      )
                      )
                    : t.common.none}
                </p>
              )}
            </Message>
          )}
        </Segment>
      </div>
    );
  }
}

module.exports = BitcoinNodeHome;
