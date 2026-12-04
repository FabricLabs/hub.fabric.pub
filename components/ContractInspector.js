'use strict';

const React = require('react');
const { Link } = require('react-router-dom');
const {
  Button,
  Dropdown,
  Form,
  Header,
  Icon,
  Label,
  Loader,
  Menu,
  Message,
  Progress,
  Segment,
  Step,
  Table
} = require('semantic-ui-react');
const ContractJournal = require('./ContractJournal');
const { browserContractsClient } = require('../functions/hubContractsBrowser');
const { readHubAdminTokenFromBrowser } = require('../functions/hubAdminTokenBrowser');
const { hubJsonRpc } = require('../functions/sidechainHubClient');
const { describeHubRpcFailure } = require('../functions/hubRpcHints');
const { contractSteps, contractKind } = require('../functions/contractStepsView');
const { buildMessageThreads, threadAncestors } = require('../functions/contractMessageChain');
const { journalRows } = require('../functions/contractJournalView');
const { messageHref } = require('../functions/fabricMessageView');
const strings = require('../locales/en');

const common = strings.common;
const ci = strings.network.contractsHome.inspector;

const TAB_STEPS = 'steps';
const TAB_JOURNAL = 'journal';
const TAB_CHAIN = 'chain';
const TAB_CODEC = 'codec';
const TABS = [TAB_STEPS, TAB_JOURNAL, TAB_CHAIN, TAB_CODEC];

const MESSAGE_LIMIT = 200;
const KIND_ICON = {
  application: 'sitemap',
  storage: 'cloud',
  execution: 'microchip',
  document: 'file alternate outline',
  unknown: 'question circle outline'
};

/** @private */
function short (v, n = 12) {
  const s = String(v == null ? '' : v);
  return s.length > n ? `${s.slice(0, n)}…` : (s || '—');
}

/** @private */
function when (iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString();
}

const preStyle = {
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-all',
  fontSize: '0.8em',
  background: '#f8f8f8',
  padding: '0.6em',
  borderRadius: 6,
  margin: 0,
  maxHeight: '22em',
  overflow: 'auto'
};

/**
 * Lazy `fabric:` decoder (pulls `@fabric/core` Message only when used).
 * @private
 */
function decodeFabric (text) {
  const { decodeOpaqueFabricUri } = require('../functions/fabricProtocolUrl');
  return decodeOpaqueFabricUri(text);
}

/**
 * Contracts inspector: pick any contract this Hub knows, follow its steps
 * (with the next action where the Hub can take it), read its journal, and
 * debug its message chain (log rows threaded by parent frame, missing
 * parents flagged) or decode a pasted `fabric:` frame.
 * @param {Object} props
 * @param {Object[]} [props.contracts] `GET /contracts` rows for the picker
 * @param {Object[]} [props.tracked] Tracked application contracts `{ contractId, name, status }`
 * @param {string} [props.contractId] Selected contract
 * @param {Function} [props.onSelect] `(contractId) => void`
 * @param {Function} [props.onChanged] Called after an action changes a contract
 */
function ContractInspector (props) {
  const p = props || {};
  const adminToken = readHubAdminTokenFromBrowser() || '';
  const client = React.useMemo(() => browserContractsClient(adminToken), [adminToken]);
  const contractId = p.contractId ? String(p.contractId) : '';

  const [tab, setTab] = React.useState(TAB_STEPS);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState(null);
  const [parts, setParts] = React.useState(null);
  const [messages, setMessages] = React.useState([]);
  const [messagesError, setMessagesError] = React.useState(null);
  const [run, setRun] = React.useState(null);
  const [actionBusy, setActionBusy] = React.useState(false);
  const [actionFeedback, setActionFeedback] = React.useState(null);
  const [selectedFrame, setSelectedFrame] = React.useState(null);
  const [record, setRecord] = React.useState(null);
  const [recordError, setRecordError] = React.useState(null);
  const [typeFilter, setTypeFilter] = React.useState('');
  const [codecInput, setCodecInput] = React.useState('');
  const [codecResult, setCodecResult] = React.useState(null);
  const [codecError, setCodecError] = React.useState(null);

  const load = React.useCallback(async () => {
    if (!contractId) return;
    setLoading(true);
    setError(null);
    setMessagesError(null);
    const [contractSettled, messagesSettled] = await Promise.allSettled([
      client.getContract(contractId),
      client.listMessages({ contract: contractId, limit: MESSAGE_LIMIT })
    ]);
    if (contractSettled.status === 'fulfilled') {
      setParts(contractSettled.value);
    } else {
      const e = contractSettled.reason;
      setParts(null);
      setError(e && e.status === 404 ? ci.notFound : (e && e.message) || ci.loadFailed);
    }
    if (messagesSettled.status === 'fulfilled') {
      const body = messagesSettled.value || {};
      setMessages(Array.isArray(body.messages) ? body.messages : []);
    } else {
      const e = messagesSettled.reason;
      setMessages([]);
      setMessagesError((e && e.message) || ci.chain.loadFailed);
    }
    setLoading(false);
  }, [client, contractId]);

  React.useEffect(() => {
    setParts(null);
    setMessages([]);
    setRun(null);
    setActionFeedback(null);
    setSelectedFrame(null);
    setRecord(null);
    setTypeFilter('');
    void load();
  }, [load]);

  const contractsList = Array.isArray(p.contracts) ? p.contracts : [];
  const trackedList = Array.isArray(p.tracked) ? p.tracked : [];

  const acceptedCopies = React.useMemo(() => {
    const c = parts && parts.contract;
    if (!c || !c.document) return null;
    return contractsList.filter((x) => x && x.document === c.document && x.type !== 'ExecutionContract').length;
  }, [parts, contractsList]);

  const stepsView = React.useMemo(
    () => (parts ? contractSteps(parts, { acceptedCopies, run }) : null),
    [parts, acceptedCopies, run]
  );

  const threads = React.useMemo(() => buildMessageThreads(messages), [messages]);
  const visibleThreads = React.useMemo(
    () => (typeFilter ? threads.flat.filter((f) => f.row.type === typeFilter) : threads.flat),
    [threads, typeFilter]
  );
  const ancestors = React.useMemo(
    () => (selectedFrame ? threadAncestors(messages, selectedFrame) : []),
    [messages, selectedFrame]
  );

  const pickerOptions = React.useMemo(() => {
    const seen = new Set();
    const out = [];
    const add = (id, text, kind) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push({ key: id, value: id, text, icon: KIND_ICON[kind] || KIND_ICON.unknown, description: short(id, 10) });
    };
    for (const t of trackedList) add(t.contractId, `${t.name || ci.unnamed} · ${ci.kinds.application}`, 'application');
    for (const c of contractsList) {
      if (!c || !c.id) continue;
      const kind = contractKind({ contract: c });
      const name = c.name || (c.document ? `${ci.kinds.storage} ${short(c.document, 8)}` : ci.unnamed);
      add(c.id, `${name} · ${ci.kinds[kind] || ci.kinds.unknown}`, kind);
    }
    if (contractId) add(contractId, short(contractId, 24), 'unknown');
    return out;
  }, [trackedList, contractsList, contractId]);

  const select = (id) => {
    const v = String(id || '').trim();
    if (typeof p.onSelect === 'function') p.onSelect(v);
  };

  const openRecord = async (frameIdOrId) => {
    setSelectedFrame(frameIdOrId);
    setRecord(null);
    setRecordError(null);
    try {
      setRecord(await client.getMessage(frameIdOrId));
    } catch (e) {
      setRecordError((e && e.message) || ci.chain.recordFailed);
    }
  };

  const runOnHub = async () => {
    setActionBusy(true);
    setActionFeedback(null);
    try {
      const out = await hubJsonRpc('RunExecutionContract', [{ contractId }]);
      const r = out && out.ok ? out.result : null;
      if (!out || !out.ok || !r || r.status === 'error') {
        setActionFeedback({ negative: true, content: describeHubRpcFailure((r && r.message) || (out && out.error), ci.actions.runFailed) });
        return;
      }
      setRun(r);
      setActionFeedback({ positive: true, content: ci.actions.ran });
    } finally {
      setActionBusy(false);
    }
  };

  const acceptApplication = async () => {
    if (!adminToken) {
      setActionFeedback({ negative: true, content: common.errors.adminTokenRequired });
      return;
    }
    setActionBusy(true);
    setActionFeedback(null);
    try {
      const out = await hubJsonRpc('AcceptTrackedApplicationContract', [{ contractId, adminToken }]);
      const r = out && out.ok ? out.result : null;
      if (!out || !out.ok || (r && r.status === 'error')) {
        setActionFeedback({ negative: true, content: describeHubRpcFailure((r && r.message) || (out && out.error), ci.actions.acceptFailed) });
        return;
      }
      setActionFeedback({ positive: true, content: ci.actions.accepted });
      if (typeof p.onChanged === 'function') p.onChanged();
      await load();
    } finally {
      setActionBusy(false);
    }
  };

  const decode = () => {
    setCodecError(null);
    setCodecResult(null);
    const text = codecInput.replace(/\s+/g, '');
    if (!text) {
      setCodecError(ci.codec.empty);
      return;
    }
    if (!/^fabric:/i.test(text)) {
      if (contractId) {
        void openRecord(text);
        setTab(TAB_CHAIN);
      } else {
        setCodecResult({ lookup: text });
      }
      return;
    }
    try {
      const out = decodeFabric(text);
      if (!out.ok) setCodecError(out.error || ci.codec.failed);
      else setCodecResult(out);
    } catch (e) {
      setCodecError((e && e.message) || ci.codec.failed);
    }
  };

  const stepAction = (step) => {
    if (!step.active || !stepsView) return null;
    const kind = stepsView.kind;
    if (kind === 'application' && step.key === 'accepted') {
      return (
        <Button size="mini" primary loading={actionBusy} disabled={actionBusy || !adminToken} title={adminToken ? undefined : common.errors.adminTokenRequired} onClick={acceptApplication}>
          {ci.actions.accept}
        </Button>
      );
    }
    if (kind === 'execution' && step.key === 'run') {
      return (
        <Button size="mini" primary loading={actionBusy} disabled={actionBusy} onClick={runOnHub}>
          {ci.actions.run}
        </Button>
      );
    }
    if (step.next) {
      return <Button size="mini" basic as={Link} to={`/contracts?view=${encodeURIComponent(step.next)}`}>{ci.actions.goTo}</Button>;
    }
    return <Button size="mini" basic as={Link} to={`/contracts/${encodeURIComponent(contractId)}`}>{ci.actions.open}</Button>;
  };

  const renderSteps = () => {
    if (!stepsView) return null;
    const copy = ci.steps[stepsView.kind] || ci.steps.unknown;
    return (
      <>
        <Progress
          percent={Math.round(stepsView.progress * 100)}
          size="tiny"
          success={stepsView.complete}
          color={stepsView.complete ? undefined : 'blue'}
          style={{ margin: '0 0 1em' }}
        >
          {stepsView.complete ? ci.complete : ci.progress(stepsView.steps.filter((s) => s.done).length, stepsView.steps.length)}
        </Progress>
        <Step.Group vertical fluid size="small">
          {stepsView.steps.map((s) => {
            const sc = copy[s.key] || { title: s.key, description: '' };
            return (
              <Step key={s.key} completed={s.done} active={s.active} disabled={!s.done && !s.active}>
                <Icon name={s.done ? 'check' : (s.active ? 'arrow right' : 'circle outline')} />
                <Step.Content style={{ width: '100%' }}>
                  <div style={{ display: 'flex', gap: '0.75em', alignItems: 'center', flexWrap: 'wrap' }}>
                    <Step.Title>{sc.title}</Step.Title>
                    {s.detail ? <code style={{ fontSize: '0.8em', color: '#555' }} title={s.detail}>{short(s.detail, 20)}</code> : null}
                    <span style={{ marginLeft: 'auto' }}>{stepAction(s)}</span>
                  </div>
                  <Step.Description>{sc.description}</Step.Description>
                </Step.Content>
              </Step>
            );
          })}
        </Step.Group>
        {run && run.runCommitmentHex ? (
          <Message size="small" info>
            <Message.Header>{ci.actions.runCommitment}</Message.Header>
            <code style={{ wordBreak: 'break-all' }}>{run.runCommitmentHex}</code>
          </Message>
        ) : null}
      </>
    );
  };

  const renderJournal = () => {
    if (parts && parts.application) return <ContractJournal application={parts.application} />;
    const rows = journalRows(messages.slice().reverse()).map((r) => Object.assign(r, {
      source: 'log',
      fabricHref: r.fabricHref || (r.data && r.data.href) || null
    }));
    return <ContractJournal rows={rows} help={ci.journalHelp} />;
  };

  const renderChain = () => {
    const typeOptions = [{ key: '', value: '', text: ci.chain.allTypes }].concat(
      Object.keys(threads.types).sort().map((t) => ({ key: t, value: t, text: `${t} (${threads.types[t]})` }))
    );
    return (
      <>
        <div style={{ display: 'flex', gap: '0.5em', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.75em' }}>
          <Label size="small" basic>{ci.chain.count(messages.length)}</Label>
          <Label size="small" basic>{ci.chain.threads(threads.roots)}</Label>
          <Label size="small" basic>{ci.chain.depth(threads.depth)}</Label>
          {threads.missingParents ? (
            <Label size="small" color="orange" title={ci.chain.missingTitle}>
              <Icon name="unlink" />
              {ci.chain.missing(threads.missingParents)}
            </Label>
          ) : null}
          <Dropdown
            selection
            compact
            style={{ marginLeft: 'auto', minWidth: '12em' }}
            aria-label={ci.chain.typeFilter}
            options={typeOptions}
            value={typeFilter}
            onChange={(e, d) => setTypeFilter(d.value)}
          />
          <Button size="small" basic as={Link} to={`/messages?contract=${encodeURIComponent(contractId)}`} title={ci.chain.openLogTitle}>
            <Icon name="external alternate" />
            {ci.chain.openLog}
          </Button>
        </div>
        {messagesError ? <Message warning size="small">{messagesError}</Message> : null}
        {!visibleThreads.length ? <p style={{ color: '#666' }}>{ci.chain.none}</p> : (
          <Table compact selectable unstackable size="small">
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell collapsing>#</Table.HeaderCell>
                <Table.HeaderCell>{ci.chain.columns.message}</Table.HeaderCell>
                <Table.HeaderCell collapsing>{ci.chain.columns.frame}</Table.HeaderCell>
                <Table.HeaderCell collapsing>{ci.chain.columns.author}</Table.HeaderCell>
                <Table.HeaderCell collapsing>{ci.chain.columns.when}</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {visibleThreads.map(({ row, depth, missingParent, childCount }) => {
                const key = row.frameId || row.id;
                const active = selectedFrame && key === selectedFrame;
                return (
                  <Table.Row key={key} active={!!active} style={{ cursor: 'pointer' }} onClick={() => openRecord(key)}>
                    <Table.Cell collapsing style={{ color: '#888' }}>{row.seq || '—'}</Table.Cell>
                    <Table.Cell>
                      <span style={{ paddingLeft: `${Math.min(depth, 12) * 1.1}em` }}>
                        {depth ? <Icon name="level up alternate" rotated="clockwise" style={{ color: '#aaa' }} /> : null}
                        <strong>{row.label || row.type}</strong>
                        {row.type && row.label !== row.type ? <code style={{ marginLeft: '0.5em', fontSize: '0.8em', color: '#777' }}>{row.type}</code> : null}
                        {childCount ? <Label size="mini" circular style={{ marginLeft: '0.5em' }} title={ci.chain.childrenTitle}>{childCount}</Label> : null}
                        {missingParent ? (
                          <Label size="mini" color="orange" style={{ marginLeft: '0.5em' }} title={ci.chain.missingRowTitle(row.parent)}>
                            <Icon name="unlink" />
                            {ci.chain.missingRow}
                          </Label>
                        ) : null}
                      </span>
                    </Table.Cell>
                    <Table.Cell collapsing><code title={row.frameId || ''}>{short(row.frameId, 10)}</code></Table.Cell>
                    <Table.Cell collapsing><code title={row.author || ''}>{short(row.author, 10)}</code></Table.Cell>
                    <Table.Cell collapsing style={{ color: '#666' }}>{when(row.created)}</Table.Cell>
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table>
        )}
        {selectedFrame ? (
          <Segment secondary>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5em', flexWrap: 'wrap' }}>
              <Header as="h4" style={{ margin: 0 }}>{ci.chain.recordTitle}</Header>
              <code style={{ fontSize: '0.8em' }}>{short(selectedFrame, 24)}</code>
              <Button size="mini" basic as={Link} to={messageHref(selectedFrame)} style={{ marginLeft: 'auto' }}>{ci.chain.openRecord}</Button>
              <Button size="mini" basic icon="close" aria-label={common.actions.close} onClick={() => { setSelectedFrame(null); setRecord(null); }} />
            </div>
            {ancestors.length ? (
              <div style={{ margin: '0.75em 0' }} aria-label={ci.chain.ancestors}>
                <span style={{ color: '#666', marginRight: '0.5em' }}>{ci.chain.ancestors}:</span>
                {ancestors.slice().reverse().map((a) => (
                  <Label key={a.frameId} size="small" as="a" onClick={() => openRecord(a.frameId)} style={{ marginBottom: '0.25em' }}>
                    {a.label || a.type}
                    <Label.Detail>{short(a.frameId, 8)}</Label.Detail>
                  </Label>
                ))}
                <Icon name="angle right" />
                <Label size="small" color="blue">{ci.chain.thisMessage}</Label>
              </div>
            ) : null}
            {recordError ? <Message warning size="small">{recordError}</Message> : null}
            {!record && !recordError ? <Loader active inline size="small" /> : null}
            {record ? (
              <>
                {record.children && record.children.length ? (
                  <p style={{ margin: '0.5em 0' }}>
                    <span style={{ color: '#666', marginRight: '0.5em' }}>{ci.chain.children}:</span>
                    {record.children.map((k) => (
                      <Label key={k.frameId || k.id} size="small" as="a" onClick={() => openRecord(k.frameId || k.id)}>
                        {k.label || k.type}
                      </Label>
                    ))}
                  </p>
                ) : null}
                <pre style={preStyle}>{JSON.stringify(record.payload, null, 2)}</pre>
              </>
            ) : null}
          </Segment>
        ) : null}
      </>
    );
  };

  const renderCodec = () => (
    <>
      <p style={{ color: '#666' }}>{ci.codec.help}</p>
      <Form onSubmit={decode}>
        <Form.TextArea
          aria-label={ci.codec.label}
          placeholder={ci.codec.placeholder}
          value={codecInput}
          rows={4}
          spellCheck={false}
          style={{ fontFamily: 'monospace', fontSize: '0.85em' }}
          onChange={(e) => { setCodecInput(e.target.value); setCodecError(null); }}
        />
        <Button size="small" primary type="submit" disabled={!codecInput.trim()}>
          <Icon name="search" />
          {ci.codec.decode}
        </Button>
      </Form>
      {codecError ? <Message negative size="small">{codecError}</Message> : null}
      {codecResult && codecResult.lookup ? (
        <p style={{ marginTop: '0.75em' }}>
          <Link to={messageHref(codecResult.lookup)}>{ci.chain.openRecord}</Link>{' '}
          <code style={{ fontSize: '0.85em' }}>{short(codecResult.lookup, 24)}</code>
        </p>
      ) : null}
      {codecResult && !codecResult.lookup ? (
        <Segment secondary>
          <div style={{ display: 'flex', gap: '0.5em', flexWrap: 'wrap', marginBottom: '0.5em' }}>
            <Label size="small">{ci.codec.type} <Label.Detail>{codecResult.summary && codecResult.summary.typeName}</Label.Detail></Label>
            <Label size="small" color={codecResult.signed ? 'green' : 'grey'}>
              <Icon name={codecResult.signed ? 'check' : 'question'} />
              {codecResult.signed ? ci.codec.signedBy(short(codecResult.author, 16)) : ci.codec.unsigned}
            </Label>
            <Label size="small">{ci.codec.bytes} <Label.Detail>{codecResult.hex ? codecResult.hex.length / 2 : 0}</Label.Detail></Label>
          </div>
          <pre style={preStyle}>{JSON.stringify(codecResult.summary, null, 2)}</pre>
        </Segment>
      ) : null}
    </>
  );

  const kind = stepsView ? stepsView.kind : null;

  return (
    <section aria-labelledby="contracts-inspector-h4">
      <Header as="h4" id="contracts-inspector-h4" dividing>
        <Icon name="search" aria-hidden="true" />
        {ci.heading}
      </Header>
      <p style={{ color: '#666', marginTop: 0 }}>{ci.intro}</p>
      <div style={{ display: 'flex', gap: '0.5em', flexWrap: 'wrap', alignItems: 'center', marginBottom: '1em' }}>
        <Dropdown
          search
          selection
          clearable
          allowAdditions
          additionLabel={ci.pickerAddition}
          placeholder={ci.pickerPlaceholder}
          aria-label={ci.pickerPlaceholder}
          options={pickerOptions}
          value={contractId}
          onAddItem={(e, d) => select(d.value)}
          onChange={(e, d) => select(d.value)}
          noResultsMessage={ci.pickerEmpty}
          style={{ flex: '1 1 24em', minWidth: '16em' }}
        />
        <Button size="small" basic icon="refresh" disabled={!contractId || loading} loading={loading} onClick={() => void load()} aria-label={common.actions.refresh} title={common.actions.refresh} />
        {contractId ? (
          <Button size="small" basic as={Link} to={`/contracts/${encodeURIComponent(contractId)}`}>
            <Icon name="file alternate outline" />
            {ci.actions.open}
          </Button>
        ) : null}
      </div>

      {!contractId ? <Message info size="small">{ci.choose}</Message> : null}
      {contractId && error ? <Message negative size="small">{error}</Message> : null}
      {actionFeedback ? (
        <Message size="small" positive={!!actionFeedback.positive} negative={!!actionFeedback.negative} onDismiss={() => setActionFeedback(null)}>
          {actionFeedback.content}
        </Message>
      ) : null}

      {contractId && (parts || messages.length) ? (
        <>
          <div style={{ display: 'flex', gap: '0.5em', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.75em' }}>
            {kind ? (
              <Label size="small" color="blue" basic>
                <Icon name={KIND_ICON[kind] || KIND_ICON.unknown} />
                {ci.kinds[kind] || ci.kinds.unknown}
              </Label>
            ) : null}
            <code style={{ fontSize: '0.85em', color: '#555', wordBreak: 'break-all' }}>{contractId}</code>
          </div>
          <Menu pointing secondary size="small" aria-label={ci.tabsLabel} style={{ flexWrap: 'wrap' }}>
            {TABS.map((key) => (
              <Menu.Item
                key={key}
                name={key}
                active={tab === key}
                onClick={() => setTab(key)}
                content={key === TAB_CHAIN ? `${ci.tabs[key]} (${messages.length})` : ci.tabs[key]}
              />
            ))}
          </Menu>
          {tab === TAB_STEPS ? (parts ? renderSteps() : <p style={{ color: '#666' }}>{ci.noRecord}</p>) : null}
          {tab === TAB_JOURNAL ? renderJournal() : null}
          {tab === TAB_CHAIN ? renderChain() : null}
          {tab === TAB_CODEC ? renderCodec() : null}
        </>
      ) : null}
      {!contractId ? renderCodecCollapsed() : null}
    </section>
  );

  function renderCodecCollapsed () {
    return (
      <details className="hub-developer-details">
        <summary style={{ cursor: 'pointer' }}>{ci.tabs[TAB_CODEC]}</summary>
        <div style={{ marginTop: '0.5em' }}>{renderCodec()}</div>
      </details>
    );
  }
}

module.exports = ContractInspector;
