'use strict';

/**
 * Identity Home (`/settings/identity`): the browser's master key, every
 * account the vault knows with the keys each derives, labels and notes, and
 * links from legacy web origins to the Fabric pubkey Passport shows them.
 * View model: `functions/identityHomeView.js`. Keys never leave the shell's
 * in-memory identity; this page only reads `masterXprv` to derive public keys.
 */

const React = require('react');
const { Link } = require('react-router-dom');
const {
  Button,
  Checkbox,
  Form,
  Header,
  Icon,
  Label,
  Message,
  Segment,
  Table
} = require('semantic-ui-react');

const {
  readStorageJSON,
  writeStorageJSON,
  removeStorageKey
} = require('../functions/fabricBrowserState');
const {
  STORAGE_KEY,
  ACCOUNT_NETWORKS,
  isAccountVault
} = require('../functions/hubAccountVault');
const view = require('../functions/identityHomeView');
const t = require('../locales/en');

const copy = t.identity.home;

const mono = { fontFamily: 'monospace', wordBreak: 'break-all', fontSize: '0.9em' };
const muted = { color: '#666' };

function shortKey (hex) {
  const s = String(hex || '');
  return s.length > 24 ? `${s.slice(0, 12)}…${s.slice(-8)}` : s;
}

function readVault () {
  try {
    const v = readStorageJSON(STORAGE_KEY, null);
    return isAccountVault(v) ? v : null;
  } catch (_) {
    return null;
  }
}

function readNotes () {
  try {
    return view.normalizeNotes(readStorageJSON(view.NOTES_STORAGE_KEY, null));
  } catch (_) {
    return view.emptyNotes();
  }
}

function openIdentityManager (method) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('fabricOpenIdentityManager', { detail: method ? { method } : {} }));
}

/** A key with its role, path, and copy button. */
function KeyCell (props) {
  const { pubkey, path, label } = props;
  if (!pubkey) return <span style={muted}>{copy.unknownKey}</span>;
  return (
    <div>
      {label ? <Label size="tiny" color="blue" style={{ marginRight: '0.5em' }}>{label}</Label> : null}
      <code style={mono} title={pubkey}>{shortKey(pubkey)}</code>
      <Button
        basic
        compact
        size="mini"
        icon="copy outline"
        title={copy.copy}
        aria-label={copy.copy}
        style={{ marginLeft: '0.5em' }}
        onClick={() => {
          try { navigator.clipboard.writeText(pubkey); } catch (_) {}
        }}
      />
      {path ? <div style={{ ...muted, fontSize: '0.85em' }}><code>{path}</code></div> : null}
    </div>
  );
}

/** Inline label + note editor. */
function NoteEditor (props) {
  const [label, setLabel] = React.useState(props.label || '');
  const [note, setNote] = React.useState(props.note || '');
  React.useEffect(() => { setLabel(props.label || ''); setNote(props.note || ''); }, [props.label, props.note]);
  const dirty = label !== (props.label || '') || note !== (props.note || '');
  return (
    <Form size="small" onSubmit={(e) => { e.preventDefault(); props.onSave({ label, note }); }}>
      {props.withLabel !== false ? (
        <Form.Field>
          <label htmlFor={`${props.id}-label`}>{copy.labelField}</label>
          <input
            id={`${props.id}-label`}
            value={label}
            maxLength={view.LABEL_MAX}
            placeholder={props.labelPlaceholder || ''}
            onChange={(e) => setLabel(e.target.value)}
          />
        </Form.Field>
      ) : null}
      <Form.Field>
        <label htmlFor={`${props.id}-note`}>{copy.noteField}</label>
        <textarea
          id={`${props.id}-note`}
          rows={2}
          value={note}
          maxLength={view.NOTE_MAX}
          onChange={(e) => setNote(e.target.value)}
        />
      </Form.Field>
      <Button type="submit" size="mini" primary disabled={!dirty}>{copy.save}</Button>
    </Form>
  );
}

/**
 * @param {object} props
 * @param {object|null} props.identity The shell's in-memory identity.
 * @param {function(number, string):void} [props.onFabricAccountChange]
 * @param {function(object):void} [props.onVaultLabelChange] `(vault)` after a rename
 */
function IdentityHome (props) {
  const identity = props.identity || null;
  const [vault, setVault] = React.useState(readVault);
  const [notes, setNotes] = React.useState(readNotes);
  const [error, setError] = React.useState(null);
  const [showXpub, setShowXpub] = React.useState(false);
  const [openAccount, setOpenAccount] = React.useState(null);
  const [newAccount, setNewAccount] = React.useState({ account: '', network: '' });
  const [site, setSite] = React.useState({ scope: '', kind: 'pairwise', pair: '', pubkey: '', label: '', note: '' });
  const [lookup, setLookup] = React.useState('');

  const master = identity && identity.masterXprv ? String(identity.masterXprv).trim() : '';

  // The vault changes when the shell switches account or unlocks.
  React.useEffect(() => { setVault(readVault()); }, [identity && identity.id, identity && identity.network, identity && identity.fabricAccountIndex, !!master]);

  const saveNotes = React.useCallback((next) => {
    setNotes(next);
    if (!writeStorageJSON(view.NOTES_STORAGE_KEY, next)) setError(copy.saveFailed);
  }, []);

  // Unlocked: derive pubkeys of site links added while locked.
  React.useEffect(() => {
    if (!master) return;
    const missing = Object.values(notes.sites).some((s) => s.kind !== 'manual' && !s.pubkey);
    if (!missing) return;
    try {
      saveNotes(view.deriveSiteLinks(notes, master));
    } catch (_) {}
  }, [master]); // eslint-disable-line react-hooks/exhaustive-deps

  const model = React.useMemo(
    () => view.identityHomeModel({ vault, identity, notes }),
    [vault, identity, notes]
  );

  const run = (fn) => {
    setError(null);
    try {
      fn();
    } catch (e) {
      setError(e && e.message ? e.message : String(e));
    }
  };

  const renameAccount = (a, label) => run(() => {
    const next = view.setVaultAccountLabel(readVault(), a.account, a.network, label);
    if (!writeStorageJSON(STORAGE_KEY, next)) throw new Error(copy.saveFailed);
    setVault(next);
    if (typeof props.onVaultLabelChange === 'function') props.onVaultLabelChange(next);
  });

  const switchTo = (account, network) => {
    if (typeof props.onFabricAccountChange !== 'function') return;
    props.onFabricAccountChange(account, network);
  };

  const pairOptions = model.accounts.map((a) => ({ value: a.key, text: `${a.label} · ${a.network} #${a.account}` }));
  const defaultPair = model.current ? view.accountKey(model.current.account, model.current.network) : (pairOptions[0] && pairOptions[0].value) || '';

  const addSite = () => run(() => {
    const pairKey = site.pair || defaultPair;
    if (!pairKey) throw new Error(copy.sites.noAccount);
    const [network, account] = pairKey.split(':');
    const next = view.upsertSiteLink(notes, {
      scope: site.scope,
      kind: site.kind,
      account: Number(account),
      network,
      pubkey: site.pubkey,
      label: site.label,
      note: site.note
    }, { master: master || undefined, vault });
    saveNotes(next);
    setSite({ scope: '', kind: site.kind, pair: site.pair, pubkey: '', label: '', note: '' });
  });

  const lookupMatches = lookup.trim() ? view.findPubkey(model, lookup) : [];
  const lookupValid = !!view.normalizePubkey(lookup);

  // ── Master key ──────────────────────────────────────────────────────────
  const m = model.master;
  const stateBadge = {
    unlocked: <Label color="green" size="small"><Icon name="unlock" />{copy.master.unlocked}</Label>,
    locked: <Label color="grey" size="small"><Icon name="lock" />{copy.master.locked}</Label>,
    passport: <Label color="teal" size="small"><Icon name="id badge" />{copy.master.passport}</Label>,
    none: <Label size="small">{copy.master.none}</Label>
  }[m.state];

  const masterSection = (
    <Segment>
      <Header as="h3">
        <Icon name="key" aria-hidden="true" />
        <Header.Content>
          {m.label || copy.master.title} {stateBadge}
          <Header.Subheader>{copy.master.subtitle}</Header.Subheader>
        </Header.Content>
      </Header>

      {m.state === 'none' ? (
        <>
          <p style={muted}>{copy.master.noneBody}</p>
          <Button primary size="small" icon labelPosition="left" onClick={() => openIdentityManager()}>
            <Icon name="user plus" />{copy.master.create}
          </Button>
          <Button size="small" icon labelPosition="left" onClick={() => openIdentityManager('master')}>
            <Icon name="key" />{copy.master.useMaster}
          </Button>
        </>
      ) : null}

      {m.state === 'passport' ? (
        <p style={muted}>{copy.master.passportBody}</p>
      ) : null}

      {m.state === 'locked' || m.state === 'unlocked' ? (
        <>
          <Table definition compact="very" unstackable>
            <Table.Body>
              <Table.Row>
                <Table.Cell width={4}>{copy.master.fingerprint}</Table.Cell>
                <Table.Cell>
                  {m.fingerprint ? <code style={mono}>{m.fingerprint}</code> : <span style={muted}>{copy.master.unlockToSee}</span>}
                  {m.fingerprint && !m.fingerprintVerified ? <span style={{ ...muted, marginLeft: '0.5em' }}>{copy.master.fromNotes}</span> : null}
                </Table.Cell>
              </Table.Row>
              <Table.Row>
                <Table.Cell>{copy.master.rootXpub}</Table.Cell>
                <Table.Cell>
                  {m.xpub ? (
                    <>
                      <Checkbox toggle checked={showXpub} label={copy.master.reveal} onChange={(e, d) => setShowXpub(!!d.checked)} />
                      {showXpub ? (
                        <>
                          <div style={{ ...mono, marginTop: '0.5em' }}>{m.xpub}</div>
                          <div style={{ ...muted, fontSize: '0.85em' }}>{copy.master.xpubWarning}</div>
                        </>
                      ) : null}
                    </>
                  ) : <span style={muted}>{copy.master.unlockToSee}</span>}
                </Table.Cell>
              </Table.Row>
              <Table.Row>
                <Table.Cell>{copy.master.accounts}</Table.Cell>
                <Table.Cell>{model.accounts.length}</Table.Cell>
              </Table.Row>
            </Table.Body>
          </Table>
          {m.notesForOtherMaster ? (
            <Message warning size="small">
              <p>{copy.master.otherMaster}</p>
              <Button size="mini" onClick={() => { removeStorageKey(view.NOTES_STORAGE_KEY); setNotes(view.emptyNotes()); }}>
                {copy.master.clearNotes}
              </Button>
            </Message>
          ) : null}
          {m.fingerprint ? (
            <NoteEditor
              id="identity-master"
              label={m.label}
              note={m.note}
              labelPlaceholder={copy.master.labelPlaceholder}
              onSave={({ label, note }) => run(() => saveNotes(view.setMasterNote(notes, { fingerprint: m.fingerprint, label, note })))}
            />
          ) : null}
          <div style={{ marginTop: '1em' }}>
            <Button size="small" icon labelPosition="left" onClick={() => openIdentityManager()}>
              <Icon name={m.state === 'locked' ? 'unlock' : 'setting'} />
              {m.state === 'locked' ? copy.master.unlock : copy.master.manage}
            </Button>
            <Link to="/settings/bitcoin-wallet" style={{ marginLeft: '1em' }}>{copy.master.walletLink}</Link>
          </div>
          {model.unverifiedCache ? <p style={{ ...muted, fontSize: '0.85em', marginTop: '0.75em' }}>{copy.master.unverified}</p> : null}
        </>
      ) : null}
    </Segment>
  );

  // ── Accounts ────────────────────────────────────────────────────────────
  const accountsSection = model.accounts.length ? (
    <Segment>
      <Header as="h3">
        <Icon name="users" aria-hidden="true" />
        <Header.Content>
          {copy.accounts.title}
          <Header.Subheader>{copy.accounts.subtitle}</Header.Subheader>
        </Header.Content>
      </Header>
      <Table compact selectable unstackable>
        <Table.Header>
          <Table.Row>
            <Table.HeaderCell>{copy.accounts.label}</Table.HeaderCell>
            <Table.HeaderCell>{copy.accounts.network}</Table.HeaderCell>
            <Table.HeaderCell>{copy.accounts.identity}</Table.HeaderCell>
            <Table.HeaderCell>{copy.accounts.sites}</Table.HeaderCell>
            <Table.HeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {model.accounts.map((a) => {
            const open = openAccount === a.key;
            return (
              <React.Fragment key={a.key}>
                <Table.Row active={a.current} data-testid={`identity-account-${a.key}`}>
                  <Table.Cell>
                    <strong>{a.label}</strong>
                    {a.current ? <Label size="mini" color="green" style={{ marginLeft: '0.5em' }}>{copy.accounts.current}</Label> : null}
                    {a.note ? <div style={{ ...muted, fontSize: '0.85em', whiteSpace: 'pre-wrap' }}>{a.note}</div> : null}
                  </Table.Cell>
                  <Table.Cell>{a.network} <span style={muted}>#{a.account}</span></Table.Cell>
                  <Table.Cell><code style={mono} title={a.keys[0].pubkey}>{shortKey(a.keys[0].pubkey)}</code></Table.Cell>
                  <Table.Cell>{a.sites.length || ''}</Table.Cell>
                  <Table.Cell textAlign="right" collapsing>
                    {!a.current ? (
                      <Button size="mini" onClick={() => switchTo(a.account, a.network)}>{copy.accounts.switch}</Button>
                    ) : null}
                    <Button
                      size="mini"
                      basic
                      icon={open ? 'angle up' : 'angle down'}
                      aria-label={open ? copy.accounts.hide : copy.accounts.details}
                      title={open ? copy.accounts.hide : copy.accounts.details}
                      onClick={() => setOpenAccount(open ? null : a.key)}
                    />
                  </Table.Cell>
                </Table.Row>
                {open ? (
                  <Table.Row>
                    <Table.Cell colSpan={5}>
                      <Table definition compact="very" unstackable>
                        <Table.Body>
                          <Table.Row>
                            <Table.Cell width={4}>{copy.accounts.fabricId}</Table.Cell>
                            <Table.Cell><code style={mono}>{a.id}</code></Table.Cell>
                          </Table.Row>
                          {a.keys.map((k) => (
                            <Table.Row key={k.role}>
                              <Table.Cell>{copy.roles[k.role]}</Table.Cell>
                              <Table.Cell><KeyCell pubkey={k.pubkey} path={k.path} label={k.label} /></Table.Cell>
                            </Table.Row>
                          ))}
                          {a.wallet.map((w) => (
                            <Table.Row key={w.side}>
                              <Table.Cell>{copy.wallet[w.side]}</Table.Cell>
                              <Table.Cell>
                                <div style={mono}>{w.xpub}</div>
                                {w.path ? <div style={{ ...muted, fontSize: '0.85em' }}><code>{w.path}</code></div> : null}
                              </Table.Cell>
                            </Table.Row>
                          ))}
                          {a.sites.length ? (
                            <Table.Row>
                              <Table.Cell>{copy.accounts.sites}</Table.Cell>
                              <Table.Cell>{a.sites.map((s) => <div key={s.scope}><code>{s.scope}</code> <span style={muted}>({copy.kinds[s.kind]})</span></div>)}</Table.Cell>
                            </Table.Row>
                          ) : null}
                        </Table.Body>
                      </Table>
                      <NoteEditor
                        id={`identity-account-${a.key.replace(':', '-')}`}
                        label={a.label}
                        note={a.note}
                        withLabel={a.inVault}
                        onSave={({ label, note }) => {
                          if (a.inVault && label !== a.label) renameAccount(a, label);
                          if (note !== a.note) run(() => saveNotes(view.setAccountNote(notes, a.account, a.network, note)));
                        }}
                      />
                    </Table.Cell>
                  </Table.Row>
                ) : null}
              </React.Fragment>
            );
          })}
        </Table.Body>
      </Table>
      {typeof props.onFabricAccountChange === 'function' ? (
        <Form
          size="small"
          onSubmit={(e) => {
            e.preventDefault();
            const n = Math.floor(Number(newAccount.account));
            if (!Number.isFinite(n) || n < 0) { setError(copy.accounts.badIndex); return; }
            if (!master) { openIdentityManager(); return; }
            switchTo(n, newAccount.network || (model.current && model.current.network) || 'mainnet');
            setNewAccount({ account: '', network: newAccount.network });
          }}
        >
          <Form.Group inline>
            <Form.Field>
              <label htmlFor="identity-new-account">{copy.accounts.addIndex}</label>
              <input id="identity-new-account" type="number" min={0} style={{ width: '7em' }} value={newAccount.account} onChange={(e) => setNewAccount({ ...newAccount, account: e.target.value })} />
            </Form.Field>
            <Form.Field>
              <label htmlFor="identity-new-network">{copy.accounts.network}</label>
              <select
                id="identity-new-network"
                value={newAccount.network || (model.current && model.current.network) || 'mainnet'}
                onChange={(e) => setNewAccount({ ...newAccount, network: e.target.value })}
              >
                {ACCOUNT_NETWORKS.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </Form.Field>
            <Button type="submit" size="small" disabled={newAccount.account === ''}>
              {master ? copy.accounts.add : copy.accounts.unlockToAdd}
            </Button>
          </Form.Group>
          <p style={{ ...muted, fontSize: '0.85em' }}>{copy.accounts.addHint}</p>
        </Form>
      ) : null}
    </Segment>
  ) : null;

  // ── Site links ──────────────────────────────────────────────────────────
  const sitesSection = model.accounts.length ? (
    <Segment>
      <Header as="h3">
        <Icon name="world" aria-hidden="true" />
        <Header.Content>
          {copy.sites.title}
          <Header.Subheader>{copy.sites.subtitle}</Header.Subheader>
        </Header.Content>
      </Header>
      {model.sites.length ? (
        <Table compact unstackable>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>{copy.sites.origin}</Table.HeaderCell>
              <Table.HeaderCell>{copy.sites.kind}</Table.HeaderCell>
              <Table.HeaderCell>{copy.sites.account}</Table.HeaderCell>
              <Table.HeaderCell>{copy.sites.pubkey}</Table.HeaderCell>
              <Table.HeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {model.sites.map((s) => {
              const acct = model.accounts.find((a) => a.account === s.account && a.network === s.network);
              return (
                <Table.Row key={s.scope} data-testid={`identity-site-${s.scope}`}>
                  <Table.Cell>
                    {s.label ? <strong>{s.label}<br /></strong> : null}
                    <code>{s.scope}</code>
                    {s.note ? <div style={{ ...muted, fontSize: '0.85em', whiteSpace: 'pre-wrap' }}>{s.note}</div> : null}
                  </Table.Cell>
                  <Table.Cell>{copy.kinds[s.kind]}</Table.Cell>
                  <Table.Cell>{acct ? acct.label : `${s.network} #${s.account}`}</Table.Cell>
                  <Table.Cell>
                    {s.pubkey ? <KeyCell pubkey={s.pubkey} path={s.path} /> : <span style={muted}>{copy.sites.unlockToDerive}</span>}
                  </Table.Cell>
                  <Table.Cell collapsing>
                    <Button
                      size="mini"
                      basic
                      icon="trash alternate outline"
                      aria-label={copy.sites.remove}
                      title={copy.sites.remove}
                      onClick={() => run(() => saveNotes(view.removeSiteLink(notes, s.scope)))}
                    />
                  </Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table>
      ) : <p style={muted}>{copy.sites.empty}</p>}

      <Form size="small" onSubmit={(e) => { e.preventDefault(); addSite(); }}>
        <Form.Group widths="equal">
          <Form.Field>
            <label htmlFor="identity-site-scope">{copy.sites.origin}</label>
            <input id="identity-site-scope" placeholder="https://example.com" value={site.scope} onChange={(e) => setSite({ ...site, scope: e.target.value })} />
          </Form.Field>
          <Form.Field>
            <label htmlFor="identity-site-kind">{copy.sites.kind}</label>
            <select id="identity-site-kind" value={site.kind} onChange={(e) => setSite({ ...site, kind: e.target.value })}>
              {view.SITE_KINDS.map((k) => <option key={k} value={k}>{copy.kinds[k]}</option>)}
            </select>
          </Form.Field>
          <Form.Field>
            <label htmlFor="identity-site-account">{copy.sites.account}</label>
            <select id="identity-site-account" value={site.pair || defaultPair} onChange={(e) => setSite({ ...site, pair: e.target.value })}>
              {pairOptions.map((o) => <option key={o.value} value={o.value}>{o.text}</option>)}
            </select>
          </Form.Field>
        </Form.Group>
        {site.kind === 'manual' ? (
          <Form.Field>
            <label htmlFor="identity-site-pubkey">{copy.sites.pubkey}</label>
            <input id="identity-site-pubkey" style={{ fontFamily: 'monospace' }} placeholder="02…" value={site.pubkey} onChange={(e) => setSite({ ...site, pubkey: e.target.value })} />
          </Form.Field>
        ) : null}
        <Form.Group widths="equal">
          <Form.Field>
            <label htmlFor="identity-site-label">{copy.labelField}</label>
            <input id="identity-site-label" maxLength={view.LABEL_MAX} value={site.label} onChange={(e) => setSite({ ...site, label: e.target.value })} />
          </Form.Field>
          <Form.Field>
            <label htmlFor="identity-site-note">{copy.noteField}</label>
            <input id="identity-site-note" maxLength={view.NOTE_MAX} value={site.note} onChange={(e) => setSite({ ...site, note: e.target.value })} />
          </Form.Field>
        </Form.Group>
        <Button type="submit" size="small" primary disabled={!site.scope.trim()}>{copy.sites.add}</Button>
        <p style={{ ...muted, fontSize: '0.85em', marginTop: '0.5em' }}>{copy.kindHelp[site.kind]}</p>
      </Form>
    </Segment>
  ) : null;

  // ── Key lookup + labelled keys ──────────────────────────────────────────
  const keysSection = model.accounts.length ? (
    <Segment>
      <Header as="h3">
        <Icon name="search" aria-hidden="true" />
        <Header.Content>
          {copy.keys.title}
          <Header.Subheader>{copy.keys.subtitle}</Header.Subheader>
        </Header.Content>
      </Header>
      <Form size="small">
        <Form.Field>
          <label htmlFor="identity-key-lookup">{copy.keys.lookup}</label>
          <input id="identity-key-lookup" style={{ fontFamily: 'monospace' }} placeholder="02…" value={lookup} onChange={(e) => setLookup(e.target.value)} />
        </Form.Field>
      </Form>
      {lookup.trim() && !lookupValid ? <p style={muted}>{copy.keys.invalid}</p> : null}
      {lookupValid ? (
        <div style={{ marginTop: '0.75em' }}>
          {lookupMatches.length ? (
            <ul data-testid="identity-key-matches">
              {lookupMatches.map((r, i) => (
                <li key={i}>
                  {copy.keys.match(r.kind, r.label, r.network, r.account, r.scope)}
                </li>
              ))}
            </ul>
          ) : <p style={muted}>{copy.keys.noMatch}</p>}
          <NoteEditor
            id="identity-key-note"
            label={(notes.keys[view.normalizePubkey(lookup)] || {}).label}
            note={(notes.keys[view.normalizePubkey(lookup)] || {}).note}
            onSave={({ label, note }) => run(() => saveNotes(view.setKeyNote(notes, lookup, { label, note })))}
          />
        </div>
      ) : null}
      {model.keys.length ? (
        <Table compact unstackable style={{ marginTop: '1em' }}>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>{copy.labelField}</Table.HeaderCell>
              <Table.HeaderCell>{copy.sites.pubkey}</Table.HeaderCell>
              <Table.HeaderCell>{copy.noteField}</Table.HeaderCell>
              <Table.HeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {model.keys.map((k) => (
              <Table.Row key={k.pubkey}>
                <Table.Cell>{k.label}</Table.Cell>
                <Table.Cell><KeyCell pubkey={k.pubkey} /></Table.Cell>
                <Table.Cell style={{ whiteSpace: 'pre-wrap' }}>{k.note}</Table.Cell>
                <Table.Cell collapsing>
                  <Button size="mini" basic icon="pencil" aria-label={copy.keys.edit} title={copy.keys.edit} onClick={() => setLookup(k.pubkey)} />
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      ) : null}
    </Segment>
  ) : null;

  return (
    <Segment basic style={{ maxWidth: 1040, margin: '1em auto' }} data-testid="identity-home">
      <Header as="h2" id="identity-home-heading">
        <Icon name="user circle" aria-hidden="true" />
        <Header.Content>
          {copy.title}
          <Header.Subheader>{copy.summary}</Header.Subheader>
        </Header.Content>
      </Header>
      {error ? <Message negative size="small" onDismiss={() => setError(null)}>{error}</Message> : null}
      {masterSection}
      {accountsSection}
      {sitesSection}
      {keysSection}
      {model.accounts.length ? <p style={{ ...muted, fontSize: '0.85em' }}>{copy.storageNote}</p> : null}
    </Segment>
  );
}

module.exports = IdentityHome;
