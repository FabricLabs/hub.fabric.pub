'use strict';

const assert = require('assert');
const { runExecutionProgram } = require('../functions/fabricExecutionMachine');

describe('fabricExecutionMachine', function () {
  it('runs FabricOpcode and stack ops', function () {
    const r = runExecutionProgram({
      version: 1,
      steps: [
        { op: 'FabricOpcode', fabricType: 'ChatMessage' },
        { op: 'Push', value: { x: 1 } },
        { op: 'Dup' },
        { op: 'Pop' }
      ]
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.stepsExecuted, 4);
    assert.strictEqual(r.stack.length, 2);
    assert.strictEqual(r.stack[0].name, 'ChatMessage');
    assert.deepStrictEqual(r.stack[1], { x: 1 });
  });

  it('resolves fabricOpcode by decimal', function () {
    const r = runExecutionProgram({
      steps: [{ op: 'FabricOpcode', fabricOpcode: 103 }]
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.stack[0].name, 'ChatMessage');
    assert.strictEqual(r.stack[0].opcodeDec, 103);
  });

  it('rejects Ping and Pong in FabricOpcode steps', function () {
    assert.strictEqual(runExecutionProgram({
      steps: [{ op: 'FabricOpcode', fabricType: 'Ping' }]
    }).ok, false);
    assert.strictEqual(runExecutionProgram({
      steps: [{ op: 'FabricOpcode', fabricType: 'Pong' }]
    }).ok, false);
    assert.strictEqual(runExecutionProgram({
      steps: [{ op: 'FabricOpcode', fabricOpcode: 18 }]
    }).ok, false);
    assert.strictEqual(runExecutionProgram({
      steps: [{ op: 'FabricOpcode', fabricOpcode: 19 }]
    }).ok, false);
  });

  it('rejects unknown op', function () {
    const r = runExecutionProgram({
      steps: [{ op: 'Evil', code: 'process.exit(1)' }]
    });
    assert.strictEqual(r.ok, false);
    assert.ok(String(r.error).includes('unknown op'));
  });

  it('rejects stack underflow', function () {
    const r = runExecutionProgram({
      steps: [{ op: 'Pop' }]
    });
    assert.strictEqual(r.ok, false);
    assert.ok(String(r.error).includes('underflow'));
  });

  it('enforces maxSteps', function () {
    const steps = [];
    for (let i = 0; i < 20; i++) steps.push({ op: 'Push', value: i });
    const r = runExecutionProgram({ steps }, { maxSteps: 5 });
    assert.strictEqual(r.ok, false);
    assert.ok(String(r.error).includes('maxSteps'));
  });

  it('rejects non-plain Push values', function () {
    const r = runExecutionProgram({
      steps: [{ op: 'Push', value: new Date() }]
    });
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /non-plain object/);
    for (const value of [Buffer.alloc(1), new Map(), /x/, Object.create(null)]) {
      const bad = runExecutionProgram({ steps: [{ op: 'Push', value }] });
      assert.strictEqual(bad.ok, false);
    }
    const nested = runExecutionProgram({
      steps: [{ op: 'Push', value: { when: new Date() } }]
    });
    assert.strictEqual(nested.ok, false);
    assert.match(nested.error, /non-plain object/);
    const nestedBuf = runExecutionProgram({
      steps: [{ op: 'Push', value: [1, Buffer.from('x')] }]
    });
    assert.strictEqual(nestedBuf.ok, false);
  });

  it('validates values for padded Push opcodes', function () {
    const push = (value) => runExecutionProgram({ steps: [{ op: '  pUsH  ', value }] });
    assert.deepStrictEqual(push({ x: 1 }).stack, [{ x: 1 }]);
    assert.match(push(new Date()).error, /non-plain object/);
  });

  it('returns an error when an opcode cannot be converted to a string', function () {
    const op = { toString () { throw new Error('cannot convert opcode'); } };
    assert.deepStrictEqual(runExecutionProgram({ steps: [{ op }] }), { ok: false, error: 'cannot convert opcode' });
  });

  it('uses the configured Push nesting limit, capped at 64', function () {
    function push (depth, options) {
      let value = null;
      for (let i = 0; i < depth; i++) value = [value];
      return runExecutionProgram({ steps: [{ op: 'Push', value }] }, options);
    }
    assert.strictEqual(push(16).ok, true);
    assert.match(push(17).error, /nesting depth/);
    assert.strictEqual(push(17, { maxDepth: 17 }).ok, true);
    assert.match(push(3, { maxDepth: 2 }).error, /nesting depth/);
    assert.match(push(65, { maxDepth: 100 }).error, /nesting depth/);
  });

  it('DelegationSignRequest pushes envelope for hub wire Message', function () {
    const author32 = 'cc'.repeat(32);
    const envelope = {
      '@fabric/MessageEnvelope': '1',
      encryption: 'none',
      author: { kind: 'taproot_contract_pubkey_hash', hex: author32 },
      signers: [],
      display: { prompt: 'Execution contract asks you to sign:' },
      intent: 'demo'
    };
    const r = runExecutionProgram({
      steps: [{ op: 'DelegationSignRequest', envelope }]
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.stack.length, 1);
    assert.strictEqual(r.stack[0].kind, 'DelegationSignRequest');
    assert.deepStrictEqual(r.stack[0].envelope, envelope);
  });
});
