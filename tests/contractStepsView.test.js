'use strict';

const assert = require('assert');
const { contractKind, contractSteps } = require('../functions/contractStepsView');
const { buildMessageThreads, threadAncestors } = require('../functions/contractMessageChain');
const { filterLibraryDocuments } = require('../functions/documentLibraryFilter');

describe('contractStepsView', function () {
  it('classifies contracts by their GET /contracts/:id parts', function () {
    assert.strictEqual(contractKind({ contract: { type: 'ExecutionContract' } }), 'execution');
    assert.strictEqual(contractKind({ contract: { type: 'StorageContract' } }), 'storage');
    assert.strictEqual(contractKind({ contract: { document: 'd1' } }), 'storage');
    assert.strictEqual(contractKind({ application: { contractId: 'a' } }), 'application');
    assert.strictEqual(contractKind({ document: { revisions: [] } }), 'document');
    assert.strictEqual(contractKind({}), 'unknown');
  });

  it('marks the first open application step active', function () {
    const v = contractSteps({ application: { status: 'pending' } });
    assert.strictEqual(v.kind, 'application');
    const active = v.steps.filter((s) => s.active);
    assert.strictEqual(active.length, 1);
    assert.strictEqual(active[0].key, 'accepted');
    assert.strictEqual(active[0].next, 'application');
    assert.strictEqual(v.complete, false);
  });

  it('tracks execution runs and anchors from options', function () {
    const contract = { id: 'x', type: 'ExecutionContract', program: { steps: [{ op: 'PUSH' }] } };
    const before = contractSteps({ contract });
    assert.strictEqual(before.steps.find((s) => s.active).key, 'run');
    const after = contractSteps({ contract }, { run: { runCommitmentHex: 'ab' }, anchorTxid: 'tx' });
    assert.strictEqual(after.complete, true);
    assert.strictEqual(after.progress, 1);
  });

  it('counts storage replication against desired copies', function () {
    const contract = { id: 's', document: 'd', txid: 't', desiredCopies: 2 };
    assert.strictEqual(contractSteps({ contract }, { acceptedCopies: 1 }).steps.find((s) => s.active).key, 'replicated');
    assert.strictEqual(contractSteps({ contract }, { acceptedCopies: 2 }).complete, true);
  });
});

describe('contractMessageChain', function () {
  const rows = [
    { id: '1', frameId: 'AA', seq: 1, type: 'CONTRACT_PUBLISH' },
    { id: '3', frameId: 'cc', parent: 'bb', seq: 3, type: 'CONTRACT_MESSAGE' },
    { id: '2', frameId: 'bb', parent: 'aa', seq: 2, type: 'CONTRACT_MESSAGE' },
    { id: '4', frameId: 'dd', parent: 'ff', seq: 4, type: 'CONTRACT_MESSAGE' },
    { id: '5', seq: 5, type: 'Note' }
  ];

  it('threads rows by parent frame, depth first', function () {
    const t = buildMessageThreads(rows);
    assert.deepStrictEqual(t.flat.map((f) => [f.row.id, f.depth]), [['1', 0], ['2', 1], ['3', 2], ['4', 0], ['5', 0]]);
    assert.strictEqual(t.roots, 3);
    assert.strictEqual(t.depth, 2);
    assert.strictEqual(t.missingParents, 1);
    assert.strictEqual(t.flat.find((f) => f.row.id === '4').missingParent, true);
    assert.deepStrictEqual(t.types, { CONTRACT_PUBLISH: 1, CONTRACT_MESSAGE: 3, Note: 1 });
  });

  it('walks ancestors nearest first and stops on cycles', function () {
    assert.deepStrictEqual(threadAncestors(rows, 'cc').map((r) => r.id), ['2', '1']);
    const loop = [{ frameId: 'a', parent: 'b' }, { frameId: 'b', parent: 'a' }];
    assert.deepStrictEqual(threadAncestors(loop, 'a').map((r) => r.frameId), ['b']);
    assert.strictEqual(buildMessageThreads(loop).flat.length, 0);
  });
});

describe('documentLibraryFilter', function () {
  const docs = [
    { id: 'p1', name: 'Notes', isLocal: true },
    { id: 'pub', name: 'Report', isPublished: true, isLocal: true, mime: 'text/plain' },
    { id: 'peer', name: 'Block', isInventory: true, isLocal: false }
  ];

  it('filters by origin and search text', function () {
    assert.deepStrictEqual(filterLibraryDocuments(docs, 'private').map((d) => d.id), ['p1']);
    assert.deepStrictEqual(filterLibraryDocuments(docs, 'published').map((d) => d.id), ['pub']);
    assert.deepStrictEqual(filterLibraryDocuments(docs, 'peers').map((d) => d.id), ['peer']);
    assert.deepStrictEqual(filterLibraryDocuments(docs, 'all', 'TEXT/').map((d) => d.id), ['pub']);
    assert.strictEqual(filterLibraryDocuments(docs).length, 3);
  });
});
