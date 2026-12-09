'use strict';

const React = require('react');
const { Link, useNavigate } = require('react-router-dom');
const { Button, Header, Icon, Message } = require('semantic-ui-react');
const {
  paymentChannelRows,
  summarizePaymentChannels,
  filterPaymentChannels,
  liquiditySplit
} = require('../functions/paymentChannelsView');
const strings = require('../locales/en');

const common = strings.common;
const pc = strings.network.contractsHome.lightning;

/** Series colors: this Hub's side (can send) and the peer's side (can receive). */
const LOCAL_COLOR = '#257de0';
const REMOTE_COLOR = '#f47230';
const TRACK_COLOR = '#e8e8e8';

/** Status presentation: icon + label always; color never alone. */
const STATUS_STYLE = Object.freeze({
  active: { icon: 'check circle', color: '#0aac23' },
  offline: { icon: 'unlink', color: '#f18a59' },
  pending: { icon: 'clock outline', color: '#fbb315' },
  closing: { icon: 'hourglass half', color: '#f18a59' },
  closed: { icon: 'archive', color: '#8c8c8c' }
});

const KIND_ICON = Object.freeze({ lightning: 'bolt', fabric: 'exchange' });

const fmt = (n) => common.sats(n);
const pct = (share) => `${Math.round(share * 100)}%`;

function shortKey (value) {
  const text = String(value || '');
  if (text.length <= 20) return text;
  return `${text.slice(0, 10)}…${text.slice(-6)}`;
}

function StatusBadge ({ status }) {
  const st = STATUS_STYLE[status] || STATUS_STYLE.pending;
  return (
    <span style={{ whiteSpace: 'nowrap', fontSize: '0.85em', color: '#444' }}>
      <Icon name={st.icon} style={{ color: st.color }} aria-hidden="true" />
      {pc.status[status] || status}
    </span>
  );
}

/**
 * Two-part bar: this Hub's balance, then the peer's. Thin (8px) per channel,
 * tall (28px, shares printed inside) for the total.
 */
function LiquidityBar ({ localSats, remoteSats, tall = false, muted = false }) {
  const split = liquiditySplit(localSats, remoteSats);
  const height = tall ? 28 : 8;
  const radius = tall ? 4 : height / 2;
  const label = pc.bar.aria(fmt(localSats), split.local, fmt(remoteSats), split.remote);
  if (!split.local && !split.remote) {
    return <div role="img" aria-label={pc.bar.empty} style={{ height, borderRadius: radius, background: TRACK_COLOR }} />;
  }
  const part = (key, width, color, text, title) => (width > 0 ? (
    <div
      key={key}
      title={title}
      style={{
        width: `${width}%`,
        background: color,
        opacity: muted ? 0.35 : 1,
        borderRadius: radius,
        color: '#fff',
        fontSize: '0.8em',
        fontWeight: 600,
        lineHeight: `${height}px`,
        paddingLeft: tall && width >= 12 ? '0.6em' : 0,
        overflow: 'hidden',
        whiteSpace: 'nowrap'
      }}
    >
      {tall && width >= 12 ? text : null}
    </div>
  ) : null);
  return (
    <div role="img" aria-label={label} style={{ display: 'flex', gap: 2, height }}>
      {part('local', split.local, LOCAL_COLOR, `${Math.round(split.local)}%`, pc.bar.localTitle(fmt(localSats), split.local))}
      {part('remote', split.remote, REMOTE_COLOR, `${Math.round(split.remote)}%`, pc.bar.remoteTitle(fmt(remoteSats), split.remote))}
    </div>
  );
}

function Legend () {
  const swatch = (color) => (
    <span aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: color, marginRight: '0.4em', verticalAlign: 'middle' }} />
  );
  return (
    <div style={{ display: 'flex', gap: '1.25em', flexWrap: 'wrap', fontSize: '0.85em', color: '#555', marginTop: '0.5em' }}>
      <span>{swatch(LOCAL_COLOR)}{pc.legend.local}</span>
      <span>{swatch(REMOTE_COLOR)}{pc.legend.remote}</span>
    </div>
  );
}

function Tile ({ label, value, hint }) {
  return (
    <div role="listitem" style={{ padding: '0.7em 0.9em', borderRadius: 8, background: 'rgba(0,0,0,0.025)', border: '1px solid rgba(34,36,38,0.08)', minWidth: 0 }}>
      <div style={{ fontSize: '0.78em', color: '#767676', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</div>
      <div style={{ fontSize: '1.3em', fontWeight: 600, marginTop: '0.15em', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{value}</div>
      {hint ? <div style={{ fontSize: '0.82em', color: '#767676', marginTop: '0.1em' }}>{hint}</div> : null}
    </div>
  );
}

function ChannelRow ({ row }) {
  const navigate = useNavigate();
  const live = row.status === 'active';
  const clickable = !!row.href;
  const open = () => { if (clickable) navigate(row.href); };
  return (
    <div role="listitem">
    <div
      role={clickable ? 'link' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={open}
      onKeyDown={(e) => { if (clickable && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); } }}
      aria-label={clickable ? pc.row.open(pc.kinds[row.kind], shortKey(row.peer || row.id)) : undefined}
      style={{
        padding: '0.75em 0.9em',
        borderRadius: 8,
        border: '1px solid rgba(34,36,38,0.1)',
        cursor: clickable ? 'pointer' : 'default',
        background: '#fff'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75em', flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6em', minWidth: 0, flex: '1 1 16rem' }}>
          <Icon name={KIND_ICON[row.kind]} color={row.kind === 'lightning' ? 'yellow' : 'teal'} aria-hidden="true" />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontFamily: 'monospace', fontSize: '0.9em', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={row.peer || row.id}>
              {row.peer ? shortKey(row.peer) : pc.row.unknownPeer}
            </div>
            <div style={{ fontSize: '0.78em', color: '#767676' }}>
              {pc.kinds[row.kind]}
              {row.shortChannelId ? <> · <code>{row.shortChannelId}</code></> : null}
              {row.kind === 'fabric' ? <> · <span title={row.id}>{shortKey(row.id)}</span></> : null}
            </div>
          </div>
        </div>
        <StatusBadge status={row.status} />
        <div style={{ textAlign: 'right', minWidth: '8em' }}>
          <div style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{fmt(row.capacitySats)}</div>
          <div style={{ fontSize: '0.78em', color: '#767676' }}>{pc.row.capacity}</div>
        </div>
      </div>
      <div style={{ marginTop: '0.6em' }}>
        <LiquidityBar localSats={row.localSats} remoteSats={row.remoteSats} muted={!live} />
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75em', flexWrap: 'wrap', marginTop: '0.35em', fontSize: '0.82em', color: '#555', fontVariantNumeric: 'tabular-nums' }}>
        <span>{pc.row.local(fmt(row.localSats), row.localShare != null ? pct(row.localShare) : common.none)}</span>
        {live && row.liquidity !== 'balanced' && row.liquidity !== 'empty' ? (
          <span style={{ color: '#444' }}>
            <Icon name="info circle" aria-hidden="true" />
            {pc.liquidity[row.liquidity]}
          </span>
        ) : null}
        {row.pendingHtlcs > 0 ? <span>{pc.row.htlcs(row.pendingHtlcs)}</span> : null}
        {row.busy ? <span>{pc.row.busy}</span> : null}
        <span>{pc.row.remote(fmt(row.remoteSats), row.localShare != null ? pct(1 - row.localShare) : common.none)}</span>
      </div>
    </div>
    </div>
  );
}

/**
 * Contracts → Payments: Lightning and Fabric payment channels, with the
 * Hub's liquidity (what it can send vs receive) across them and per channel.
 * @param {{ lightningEnabled: boolean, lightningChannels: object[], fabric: { available?: boolean, reason?: string, channels?: object[] }|null, loading?: boolean }} props
 */
function PaymentChannelsPanel (props) {
  const { lightningEnabled, lightningChannels, fabric, loading } = props;
  const [kind, setKind] = React.useState('all');
  const fabricChannels = fabric && fabric.available && Array.isArray(fabric.channels) ? fabric.channels : [];
  const rows = paymentChannelRows({
    lightning: lightningEnabled ? lightningChannels : [],
    fabric: fabricChannels
  });
  const summary = summarizePaymentChannels(rows);
  const kinds = ['all', 'lightning', 'fabric'].filter((k) => k !== 'lightning' || lightningEnabled);
  const visible = filterPaymentChannels(rows, kind);

  let fabricNote = null;
  if (!fabric) fabricNote = pc.fabricNote.loading;
  else if (fabric.reason === 'admin') fabricNote = pc.fabricNote.admin;
  else if (fabric.available === false) fabricNote = fabric.reason === 'disabled' ? pc.fabricNote.disabled : pc.fabricNote.unavailable;

  return (
    <section aria-labelledby="contracts-payments-h4">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5em' }}>
        <Header as="h4" id="contracts-payments-h4" style={{ margin: 0 }}>
          <Icon name="exchange" color="blue" aria-hidden="true" />
          <Header.Content>
            {pc.heading}
            <Header.Subheader>{pc.subheading}</Header.Subheader>
          </Header.Content>
        </Header>
        {lightningEnabled ? (
          <Button as={Link} to="/services/bitcoin/lightning" basic size="small" title={pc.manageTitle}>
            <Icon name="bolt" aria-hidden="true" />
            {pc.manage}
          </Button>
        ) : null}
      </div>

      {summary.total > 0 ? (
      <>
      <div role="list" aria-label={pc.summary.label} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(10rem, 1fr))', gap: '0.75em', marginTop: '1em' }}>
        <Tile label={pc.summary.capacity} value={fmt(summary.capacitySats)} hint={pc.summary.capacityHint} />
        <Tile label={pc.summary.canSend} value={fmt(summary.localSats)} hint={summary.localShare != null ? pct(summary.localShare) : null} />
        <Tile label={pc.summary.canReceive} value={fmt(summary.remoteSats)} hint={summary.localShare != null ? pct(1 - summary.localShare) : null} />
        <Tile label={pc.summary.channels} value={pc.summary.channelsValue(summary.usable, summary.total)} hint={pc.summary.channelsHint} />
      </div>

      <div style={{ marginTop: '1em' }}>
        <div style={{ fontSize: '0.85em', fontWeight: 600, color: '#444', marginBottom: '0.4em' }}>{pc.summary.barHeading}</div>
        <LiquidityBar localSats={summary.localSats} remoteSats={summary.remoteSats} tall />
        <Legend />
        {summary.usable > 0 ? (
          <p style={{ margin: '0.5em 0 0', fontSize: '0.88em', color: '#555' }}>
            {pc.liquiditySummary[summary.liquidity] || ''}
            {summary.lopsided > 0 ? ` ${pc.lopsided(summary.lopsided)}` : ''}
          </p>
        ) : null}
      </div>
      </>
      ) : null}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5em', flexWrap: 'wrap', marginTop: '1.25em' }}>
        <Button.Group size="mini" basic aria-label={pc.filtersLabel}>
          {kinds.map((k) => (
            <Button key={k} type="button" active={kind === k} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k === 'all' ? pc.filters.all : pc.kinds[k]}
              <span style={{ marginLeft: '0.4em', color: '#888' }}>{k === 'all' ? summary.total : summary.byKind[k]}</span>
            </Button>
          ))}
        </Button.Group>
        <span style={{ fontSize: '0.82em', color: '#767676' }}>
          {['pending', 'offline', 'closing', 'closed'].filter((s) => summary.byStatus[s] > 0)
            .map((s) => `${summary.byStatus[s]} ${pc.status[s].toLowerCase()}`).join(' · ')}
        </span>
      </div>

      {fabricNote && kind !== 'lightning' ? (
        <Message info size="small" style={{ marginTop: '0.75em' }} content={fabricNote} />
      ) : null}

      {loading && !rows.length ? (
        <p style={{ color: '#666', marginTop: '0.75em' }}>{pc.loading}</p>
      ) : visible.length === 0 ? (
        <div role="status" style={{ textAlign: 'center', padding: '1.75em 1em', color: '#666' }}>
          <Icon name="exchange" size="big" color="grey" aria-hidden="true" />
          <p style={{ margin: '0.5em auto 0', maxWidth: '34rem', lineHeight: 1.5 }}>
            {kind === 'fabric' || !lightningEnabled ? pc.emptyFabric : (kind === 'lightning' ? pc.empty : pc.emptyAll)}
          </p>
        </div>
      ) : (
        <div role="list" aria-label={pc.listLabel} style={{ display: 'grid', gap: '0.6em', marginTop: '0.75em' }}>
          {visible.map((row) => <ChannelRow key={`${row.kind}:${row.id}`} row={row} />)}
        </div>
      )}
    </section>
  );
}

module.exports = PaymentChannelsPanel;
module.exports.LiquidityBar = LiquidityBar;
