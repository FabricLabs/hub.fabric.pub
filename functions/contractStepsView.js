'use strict';

/**
 * @fileoverview Lifecycle steps for each kind of contract the Hub tracks, for
 * the Contracts inspector and any downstream client (GoonCitizen). Framework
 * free: input is what `GET /contracts` and `GET /contracts/:id` return
 * (`contract`, `application`, `document`). Each step is
 * `{ key, done, active }`; the first step not done is `active`, and `next`
 * names the section of the Contracts page where it is taken.
 */

const KIND_APPLICATION = 'application';
const KIND_STORAGE = 'storage';
const KIND_EXECUTION = 'execution';
const KIND_DOCUMENT = 'document';
const KIND_UNKNOWN = 'unknown';

/**
 * Kind of a contract from its `GET /contracts/:id` parts.
 * @param {Object} [parts]
 * @param {Object} [parts.contract]
 * @param {Object} [parts.application]
 * @param {Object} [parts.document]
 * @returns {string}
 */
function contractKind (parts = {}) {
  const c = parts.contract || null;
  if (parts.document) return KIND_DOCUMENT;
  if (c && c.type === 'ExecutionContract') return KIND_EXECUTION;
  if (c && (c.type === 'StorageContract' || c.document)) return KIND_STORAGE;
  if (parts.application) return KIND_APPLICATION;
  if (c && c.type === 'DocumentContract') return KIND_DOCUMENT;
  return KIND_UNKNOWN;
}

/** @private */
function finish (steps) {
  let activeSet = false;
  return steps.map((s) => {
    const done = !!s.done;
    const active = !done && !activeSet;
    if (active) activeSet = true;
    return Object.assign({}, s, { done, active });
  });
}

/** @private */
function applicationSteps (application) {
  const app = application || {};
  const tracked = app.tracked || {};
  const status = String(app.status || tracked.status || '').toLowerCase();
  const seals = Array.isArray(app.seals) ? app.seals.length : 0;
  const queued = app.queue ? Number(app.queue.count) || 0 : 0;
  const logged = Array.isArray(app.messages) ? app.messages.length : 0;
  return [
    { key: 'published', done: true, detail: tracked.signer || null },
    { key: 'accepted', done: status === 'accepted', next: status === 'accepted' ? null : KIND_APPLICATION },
    { key: 'sidechain', done: !!app.sidechain, detail: app.sidechain ? app.sidechain.parentSealPath || null : null },
    { key: 'sealed', done: seals > 0, detail: seals ? String(seals) : null },
    { key: 'messages', done: (queued + logged) > 0, detail: (queued + logged) ? String(queued + logged) : null }
  ];
}

/** @private */
function storageSteps (contract, opts) {
  const c = contract || {};
  const desired = Math.max(1, Number(c.desiredCopies) || 1);
  const accepted = opts.acceptedCopies != null ? Number(opts.acceptedCopies) : null;
  return [
    { key: 'document', done: !!c.document, detail: c.document || null },
    { key: 'paid', done: !!c.txid, detail: c.txid || null },
    { key: 'recorded', done: !!c.id, detail: c.id || null },
    {
      key: 'replicated',
      done: accepted != null && accepted >= desired,
      detail: accepted != null ? `${accepted}/${desired}` : null
    }
  ];
}

/** @private */
function executionSteps (contract, opts) {
  const c = contract || {};
  const program = c.program && typeof c.program === 'object' ? c.program : null;
  const steps = program && Array.isArray(program.steps) ? program.steps.length : 0;
  const run = opts.run || c.lastRun || null;
  const anchor = opts.anchorTxid || c.anchorTxid || null;
  return [
    { key: 'program', done: steps > 0, detail: steps ? String(steps) : null },
    { key: 'registered', done: !!c.id, detail: c.txid || null },
    { key: 'run', done: !!(run && run.runCommitmentHex), detail: run && run.runCommitmentHex ? run.runCommitmentHex : null },
    { key: 'anchored', done: !!anchor, detail: anchor }
  ];
}

/** @private */
function documentSteps (doc) {
  const d = doc || {};
  const revisions = Array.isArray(d.revisions) ? d.revisions.length : 0;
  const editors = Array.isArray(d.editors) ? d.editors.length : 0;
  return [
    { key: 'published', done: true, detail: editors ? String(editors) : null },
    { key: 'revised', done: revisions > 1, detail: revisions ? String(revisions) : null },
    { key: 'head', done: !!d.head, detail: d.head && d.head.frameId ? d.head.frameId : null }
  ];
}

/**
 * Steps of a contract, in order, the first not done marked `active`.
 * @param {Object} [parts] `{ contract, application, document }`
 * @param {Object} [opts]
 * @param {number} [opts.acceptedCopies] Storage contracts held for the same document
 * @param {Object} [opts.run] Latest `RunExecutionContract` result
 * @param {string} [opts.anchorTxid]
 * @returns {{ kind: string, steps: Object[], complete: boolean, progress: number }}
 */
function contractSteps (parts = {}, opts = {}) {
  const kind = contractKind(parts);
  let raw;
  switch (kind) {
    case KIND_APPLICATION: raw = applicationSteps(parts.application); break;
    case KIND_STORAGE: raw = storageSteps(parts.contract, opts); break;
    case KIND_EXECUTION: raw = executionSteps(parts.contract, opts); break;
    case KIND_DOCUMENT: raw = documentSteps(parts.document); break;
    default: raw = [{ key: 'recorded', done: !!(parts.contract && parts.contract.id) }];
  }
  const steps = finish(raw);
  const doneCount = steps.filter((s) => s.done).length;
  return {
    kind,
    steps,
    complete: doneCount === steps.length,
    progress: steps.length ? doneCount / steps.length : 0
  };
}

module.exports = {
  KIND_APPLICATION,
  KIND_STORAGE,
  KIND_EXECUTION,
  KIND_DOCUMENT,
  KIND_UNKNOWN,
  contractKind,
  contractSteps
};
