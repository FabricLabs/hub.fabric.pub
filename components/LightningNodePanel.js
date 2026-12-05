'use strict';

const React = require('react');
const { Link } = require('react-router-dom');
const { Button, Form, Header, Icon, Input, Message, Segment, Table } = require('semantic-ui-react');
const { createLightningChannel } = require('../functions/bitcoinClient');
const t = require('../locales/en');

const c = t.bitcoin.home;

/** Copy text to the clipboard, falling back to a hidden textarea. */
function copyText (text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  } catch (e) {}
}

/**
 * Lightning node details, on-chain funding, payment channels, and the open-channel form.
 * Props: `upstream`, `lightningStatus`, `lightningChannels`, `lightningOutputs`, `network`,
 * `onRefresh` (called after a channel opens), `navigate` (optional).
 */
class LightningNodePanel extends React.Component {
  constructor (props) {
    super(props);
    this.state = {
      channelCreateRemote: '',
      channelCreateAmountSats: '100000',
      channelCreatePushMsat: '',
      channelCreateResult: null,
      channelCreateLoading: false
    };
  }

  async refresh () {
    if (this.props && typeof this.props.onRefresh === 'function') await this.props.onRefresh();
  }

  trimHash (value = '', left = 8, right = 8) {
    const text = String(value || '');
    if (text.length <= left + right + 1) return text;
    return `${text.slice(0, left)}...${text.slice(-right)}`;
  }

  getLightningBalanceFromOutputs (outputs = []) {
    const out = { confirmed: 0, unconfirmed: 0, immature: 0 };
    for (const o of (Array.isArray(outputs) ? outputs : [])) {
      const amt = o.amount_msat != null ? Math.floor(Number(o.amount_msat) / 1000) : (o.amount_sat != null ? Number(o.amount_sat) : 0);
      const status = String(o.status || '').toLowerCase();
      if (status === 'confirmed') out.confirmed += amt;
      else if (status === 'unconfirmed') out.unconfirmed += amt;
      else if (status === 'immature') out.immature += amt;
      else if (status !== 'spent') out.unconfirmed += amt;
    }
    return out;
  }

  navigateInternalPath (path) {
    const p = String(path || '');
    if (!p.startsWith('/') || p.includes('//')) return;
    const nav = this.props.navigate;
    if (typeof nav === 'function') nav(p);
    else if (typeof window !== 'undefined') window.location.assign(p);
  }

  async handleCreateChannel () {
    const remote = String(this.state.channelCreateRemote || '').trim();
    const amountSats = Number(this.state.channelCreateAmountSats || 0);
    if (!remote) {
      this.setState({ channelCreateResult: { error: c.lightning.remoteRequired } });
      return;
    }
    if (!remote.includes('@')) {
      this.setState({ channelCreateResult: { error: c.lightning.remoteFormat } });
      return;
    }
    if (!Number.isFinite(amountSats) || amountSats < 10000) {
      this.setState({ channelCreateResult: { error: c.lightning.amountMin(10000) } });
      return;
    }
    this.setState({ channelCreateLoading: true, channelCreateResult: null });
    try {
      const result = await createLightningChannel(this.props.upstream, {
        remote,
        amountSats,
        pushMsat: this.state.channelCreatePushMsat ? Number(this.state.channelCreatePushMsat) : undefined
      });
      const hasError = result && (result.error || result.detail);
      this.setState({
        channelCreateResult: result,
        channelCreateLoading: false,
        ...(hasError ? {} : { channelCreateRemote: '', channelCreatePushMsat: '' })
      });
      if (!hasError) await this.refresh();
    } catch (error) {
      this.setState({
        channelCreateResult: { error: error && error.message ? error.message : String(error) },
        channelCreateLoading: false
      });
    }
  }

  render () {
    const props = this.props || {};
    const lightningStatus = props.lightningStatus || {};
    const lightningAvailable = !!(lightningStatus.available === true || lightningStatus.status === 'RUNNING' || lightningStatus.status === 'OK' || lightningStatus.status === 'STUB');
    const lightningChannels = Array.isArray(props.lightningChannels) ? props.lightningChannels : [];
    const isRegtest = String(props.network || '').toLowerCase() === 'regtest';
    return (
      <Segment id='fabric-lightning-node'>
        <Header as='h3'>{c.lightning.title}</Header>
        <p style={{ color: '#666', marginBottom: '0.5em' }}>{c.lightning.intro}</p>
          {lightningAvailable && lightningStatus && lightningStatus.status === 'RUNNING' && (
            <>
              <Message positive style={{ marginBottom: '1em' }}>
                <Message.Header>
                  <Icon name='bolt' />
                  {c.lightning.running}
                  {lightningStatus.node && lightningStatus.node.alias
                    ? ` — ${lightningStatus.node.alias}`
                    : ''}
                </Message.Header>
                <p>
                  {c.lightning.channels(lightningChannels.length)}
                </p>
              </Message>
              {lightningStatus.node && (lightningStatus.node.id || lightningStatus.node.address || lightningStatus.node.binding) && (
                <Segment style={{ padding: '0.75em', marginBottom: '1em', background: 'rgba(0,0,0,0.03)' }}>
                  <Header as='h5' style={{ margin: '0 0 0.5em 0' }}>{c.lightning.share}</Header>
                  {lightningStatus.node.id && (
                    <div style={{ marginBottom: '0.5em' }}>
                      <strong>{c.lightning.nodeId}</strong>{' '}
                      <code style={{ wordBreak: 'break-all', fontSize: '0.9em' }}>{lightningStatus.node.id}</code>
                    </div>
                  )}
                  {(lightningStatus.node.address || lightningStatus.node.binding) && (
                    <div style={{ marginBottom: '0.5em' }}>
                      <strong>{c.lightning.address}</strong>{' '}
                      <code style={{ wordBreak: 'break-all', fontSize: '0.9em' }}>{lightningStatus.node.address || lightningStatus.node.binding}</code>
                    </div>
                  )}
                  {lightningStatus.node.id && (lightningStatus.node.address || lightningStatus.node.binding) && (
                    <div style={{ marginBottom: '0.5em' }}>
                      <strong>{c.lightning.connect}</strong>{' '}
                      <code style={{ wordBreak: 'break-all', fontSize: '0.9em' }}>{lightningStatus.node.id}@{lightningStatus.node.address || lightningStatus.node.binding}</code>
                    </div>
                  )}
                  {(lightningStatus.node.id || lightningStatus.node.address || lightningStatus.node.binding) && (
                    <Button
                      size='small'
                      basic
                      icon
                      labelPosition='left'
                      onClick={() => {
                        const node = lightningStatus.node;
                        const hostPort = node.address || node.binding;
                        const parts = [];
                        if (node.id) parts.push(node.id);
                        if (hostPort) parts.push(hostPort);
                        if (node.id && hostPort) parts.push(`${node.id}@${hostPort}`);
                        const text = parts.join('\n');
                        copyText(text);
                      }}
                      title={c.lightning.copyNodeTitle}
                    >
                      <Icon name='copy' />
                      {c.lightning.copyNode}
                    </Button>
                  )}
                </Segment>
              )}
            </>
          )}
          {!lightningAvailable && (
            <Message info>
              <Message.Header>{c.lightning.unavailableTitle}</Message.Header>
              <p>{(lightningStatus && lightningStatus.message) || c.lightning.unavailable}</p>
            </Message>
          )}

          {lightningAvailable && lightningStatus && lightningStatus.status === 'RUNNING' && (
            <Segment style={{ padding: '0.75em', marginBottom: '1em', background: 'rgba(0,0,0,0.02)' }}>
              <Header as='h5' style={{ margin: '0 0 0.5em 0' }}>{c.lightning.fundTitle}</Header>
              <p style={{ color: '#666', marginBottom: '0.5em', fontSize: '0.95em' }}>{c.lightning.fundIntro}</p>
              {lightningStatus.node && lightningStatus.node.depositAddress && (
                <div style={{ marginBottom: '0.5em' }}>
                  <strong>{c.lightning.depositAddress}</strong>{' '}
                  <code style={{ wordBreak: 'break-all', fontSize: '0.9em' }}>{lightningStatus.node.depositAddress}</code>
                  <Button
                    size='mini'
                    basic
                    icon
                    style={{ marginLeft: '0.25em' }}
                    onClick={() => {
                      const addr = lightningStatus.node.depositAddress;
                      copyText(addr);
                    }}
                    title={c.lightning.copyDeposit}
                    aria-label={c.lightning.copyDeposit}
                  >
                    <Icon name='copy' />
                  </Button>
                  {isRegtest ? (
                    <Button
                      as={Link}
                      to='/services/bitcoin/faucet'
                      size='mini'
                      basic
                      style={{ marginLeft: '0.25em' }}
                      onClick={() => copyText(lightningStatus.node.depositAddress)}
                      title={c.lightning.useInFaucetTitle}
                    >
                      <Icon name='tint' />
                      {c.lightning.useInFaucet}
                    </Button>
                  ) : null}
                </div>
              )}
              {lightningStatus.node && (() => {
                const node = lightningStatus.node;
                const fromStatus = {
                  confirmed: Number(node.balanceSats ?? 0),
                  unconfirmed: Number(node.balanceUnconfirmedSats ?? 0),
                  immature: Number(node.balanceImmatureSats ?? 0)
                };
                const fromOutputs = this.getLightningBalanceFromOutputs(props.lightningOutputs);
                const statusTotal = fromStatus.confirmed + fromStatus.unconfirmed + fromStatus.immature;
                const outputsTotal = fromOutputs.confirmed + fromOutputs.unconfirmed + fromOutputs.immature;
                const bal = outputsTotal > statusTotal ? fromOutputs : fromStatus;
                const total = bal.confirmed + bal.unconfirmed + bal.immature;
                return (
                <div style={{ marginBottom: '0.5em' }}>
                  <strong>{c.lightning.onChain}</strong>{' '}
                  {c.lightning.confirmed(t.common.sats(bal.confirmed))}
                  {bal.unconfirmed > 0 && (
                    <span style={{ marginLeft: '0.5em' }}>
                      {c.lightning.plusUnconfirmed(t.common.sats(bal.unconfirmed))}
                    </span>
                  )}
                  {bal.immature > 0 && (
                    <span style={{ marginLeft: '0.5em' }}>
                      {c.lightning.plusImmature(t.common.sats(bal.immature))}
                    </span>
                  )}
                  {total > 0 && (bal.unconfirmed > 0 || bal.immature > 0) && (
                    <span style={{ marginLeft: '0.5em', fontWeight: 600 }}>
                      {c.lightning.total(t.common.sats(total))}
                    </span>
                  )}
                  {total < 10000 && (
                    <span style={{ marginLeft: '0.5em', color: '#b00' }}>{c.lightning.needMin(10000)}</span>
                  )}
                  {isRegtest && (
                    <p style={{ fontSize: '0.85em', color: '#666', marginTop: '0.25em', marginBottom: 0 }}>
                      {c.lightning.regtestConfirm}
                    </p>
                  )}
                </div>
                );
              })()}
            </Segment>
          )}

          {lightningAvailable && (
            <>
              <Header as='h4' style={{ marginTop: '1em' }}>
                <Link to="/contracts" style={{ color: 'inherit' }}>
                  {c.lightning.channelsTitle(lightningChannels.length)}
                </Link>
              </Header>
              {lightningChannels.length === 0 ? (
                <p style={{ color: '#666' }}>{c.lightning.noChannels}</p>
              ) : (
                <Table celled compact size='small'>
                  <Table.Header>
                    <Table.Row>
                      <Table.HeaderCell>{c.lightning.peer}</Table.HeaderCell>
                      <Table.HeaderCell>{c.lightning.state}</Table.HeaderCell>
                      <Table.HeaderCell>{c.lightning.capacity}</Table.HeaderCell>
                      <Table.HeaderCell>{c.lightning.ourBalance}</Table.HeaderCell>
                      <Table.HeaderCell>{c.lightning.shortChannelId}</Table.HeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {lightningChannels.map((lnChannel, listIndex) => {
                      const idForPath = lnChannel.channel_id || lnChannel.funding_txid;
                      const path = (idForPath != null && String(idForPath).trim() !== '')
                        ? `/services/bitcoin/channels/${encodeURIComponent(String(idForPath).trim())}`
                        : null;
                      const rowKey = path != null ? path : `ln-ch-${listIndex}`;
                      return (
                        <Table.Row
                          key={rowKey}
                          style={{ cursor: 'pointer' }}
                          onClick={path ? () => this.navigateInternalPath(path) : undefined}
                        >
                          <Table.Cell>
                            <code style={{ fontSize: '0.85em' }}>{this.trimHash(lnChannel.peer_id || lnChannel.funding_txid || '')}</code>
                          </Table.Cell>
                          <Table.Cell>{lnChannel.state || t.common.none}</Table.Cell>
                          <Table.Cell>
                            {lnChannel.amount_msat != null ? t.common.sats(Math.floor(Number(lnChannel.amount_msat) / 1000)) : (lnChannel.channel_sat != null ? t.common.sats(lnChannel.channel_sat) : t.common.none)}
                          </Table.Cell>
                          <Table.Cell>
                            {lnChannel.our_amount_msat != null ? t.common.sats(Math.floor(Number(lnChannel.our_amount_msat) / 1000)) : t.common.none}
                          </Table.Cell>
                          <Table.Cell>
                            <code style={{ fontSize: '0.8em' }}>{lnChannel.short_channel_id || t.common.none}</code>
                          </Table.Cell>
                        </Table.Row>
                      );
                    })}
                  </Table.Body>
                </Table>
              )}

              <Header as='h4' style={{ marginTop: '1.5em' }}>{c.lightning.createTitle}</Header>
              <p style={{ color: '#666', marginBottom: '0.5em' }}>{c.lightning.createIntro}</p>
              <Form>
                <Form.Group widths='equal'>
                  <Form.Field>
                    <label htmlFor='bitcoin-ln-remote'>{c.lightning.remote}</label>
                    <Input
                      id='bitcoin-ln-remote'
                      placeholder='03abc123…@192.168.50.5:9735'
                      value={this.state.channelCreateRemote}
                      onChange={(e) => this.setState({ channelCreateRemote: e.target.value })}
                    />
                  </Form.Field>
                </Form.Group>
                <Form.Group widths='equal'>
                  <Form.Field>
                    <label htmlFor='bitcoin-ln-amount'>{c.lightning.channelAmount(10000)}</label>
                    <Input
                      id='bitcoin-ln-amount'
                      type='number'
                      min='10000'
                      value={this.state.channelCreateAmountSats}
                      onChange={(e) => this.setState({ channelCreateAmountSats: e.target.value })}
                    />
                  </Form.Field>
                  <Form.Field>
                    <label htmlFor='bitcoin-ln-push'>{c.lightning.push}</label>
                    <Input
                      id='bitcoin-ln-push'
                      type='number'
                      min='0'
                      value={this.state.channelCreatePushMsat}
                      onChange={(e) => this.setState({ channelCreatePushMsat: e.target.value })}
                    />
                  </Form.Field>
                </Form.Group>
                <Button
                  primary
                  loading={this.state.channelCreateLoading}
                  disabled={!lightningAvailable || this.state.channelCreateLoading}
                  onClick={() => this.handleCreateChannel()}
                >
                  <Icon name='plug' />
                  {c.lightning.create}
                </Button>
              </Form>
              {this.state.channelCreateResult && (
                <Message
                  style={{ marginTop: '1em' }}
                  negative={!!this.state.channelCreateResult.error}
                  positive={!this.state.channelCreateResult.error}
                >
                  <Message.Header>{this.state.channelCreateResult.error ? c.lightning.createFailed : c.lightning.created}</Message.Header>
                  {this.state.channelCreateResult.error && (
                    <p style={{ marginBottom: '0.5em' }}>
                      {this.state.channelCreateResult.error}
                      {this.state.channelCreateResult.detail && ` — ${this.state.channelCreateResult.detail}`}
                    </p>
                  )}
                  {this.state.channelCreateResult.error && /connect|peer|connection/i.test(this.state.channelCreateResult.error) && (
                    <p style={{ fontSize: '0.9em', color: '#666', marginTop: '0.5em' }}>
                      {c.lightning.hintConnect}
                    </p>
                  )}
                  {this.state.channelCreateResult.error && /wrong key|handshake/i.test(this.state.channelCreateResult.error) && (
                    <p style={{ fontSize: '0.9em', color: '#666', marginTop: '0.5em' }}>
                      {c.lightning.hintWrongKey}
                    </p>
                  )}
                  {this.state.channelCreateResult.error && /bad file descriptor/i.test(this.state.channelCreateResult.error) && (
                    <p style={{ fontSize: '0.9em', color: '#666', marginTop: '0.5em' }}>
                      {c.lightning.hintBadFd}
                    </p>
                  )}
                  {this.state.channelCreateResult.error && /Unsupported feature|feature 44|WIRE_WARNING|peer_disconnected/i.test(
                    [this.state.channelCreateResult.error, this.state.channelCreateResult.detail].filter(Boolean).join(' ')
                  ) && (
                    <p style={{ fontSize: '0.9em', color: '#666', marginTop: '0.5em' }}>
                      {c.lightning.hintFeature44}
                    </p>
                  )}
                  {this.state.channelCreateResult.hint && (
                    <p style={{ fontSize: '0.9em', color: '#666', marginTop: '0.5em' }}>
                      {this.state.channelCreateResult.hint}
                    </p>
                  )}
                  {this.state.channelCreateResult.status && (
                    <p style={{ fontSize: '0.85em', color: '#555', marginTop: '0.5em' }}>
                      <strong>{c.lightning.statusLead}</strong> {this.state.channelCreateResult.status.peerCount != null ? c.lightning.statusPeers(this.state.channelCreateResult.status.peerCount) : t.common.none} {this.state.channelCreateResult.status.idleDisconnected != null ? c.lightning.statusIdle(this.state.channelCreateResult.status.idleDisconnected) : ''}
                    </p>
                  )}
                  <details className="hub-developer-details">
                    <summary>{t.common.developerDetails}</summary>
                    <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginTop: '0.5em' }}>{JSON.stringify(this.state.channelCreateResult, null, 2)}</pre>
                  </details>
                </Message>
              )}
            </>
          )}
      </Segment>
    );
  }
}

module.exports = LightningNodePanel;
