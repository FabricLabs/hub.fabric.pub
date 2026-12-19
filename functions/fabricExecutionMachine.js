'use strict';

/**
 * Hub execution contracts — thin wrapper over `@fabric/core` Machine/Program
 * runner (`fabric-execution` language).
 *
 * Injects Hub message-registry FabricOpcode resolution so ChatMessage etc.
 * resolve to canonical outer types (Ping/Pong remain rejected).
 *
 * @see @fabric/core/functions/executionProgramRunner
 */

const { findOuterByName, findOuterByOpcodeDec } = require('./fabricMessageRegistry');

let runner = null;
try {
  runner = require('@fabric/core/types/machine').runner;
} catch (_) {
  runner = null;
}

function _runner () {
  if (!runner) {
    throw new Error('@fabric/core/types/machine Machine.runner required — npm run link:fabric');
  }
  return runner;
}

/** Outer wire names that are transport keepalives — not allowed in FabricOpcode steps. */
const NON_EXECUTION_FABRIC_TYPES = new Set(['Ping', 'Pong']);

function assertExecutableOuterType (entry) {
  if (!entry || !entry.name) return;
  if (NON_EXECUTION_FABRIC_TYPES.has(entry.name)) {
    throw new Error(`${entry.name} is a transport keepalive, not an Execution program opcode`);
  }
}

function resolveFabricEntry (step) {
  const hasName = step.fabricType != null && String(step.fabricType).trim() !== '';
  const hasOpcode = step.fabricOpcode != null && step.fabricOpcode !== '';
  let entry = null;
  if (hasName && hasOpcode) {
    const byName = findOuterByName(step.fabricType);
    const byOp = findOuterByOpcodeDec(step.fabricOpcode);
    if (!byName || !byOp || byName.opcodeDec !== byOp.opcodeDec) {
      throw new Error('fabricType and fabricOpcode disagree');
    }
    entry = byName;
  } else if (hasName) {
    entry = findOuterByName(step.fabricType);
    if (!entry) throw new Error(`unknown fabricType: ${step.fabricType}`);
  } else if (hasOpcode) {
    entry = findOuterByOpcodeDec(step.fabricOpcode);
    if (!entry) throw new Error(`unknown fabricOpcode: ${step.fabricOpcode}`);
  } else {
    throw new Error('FabricOpcode requires fabricType or fabricOpcode');
  }
  assertExecutableOuterType(entry);
  return entry;
}

/**
 * The nesting limit core applies: `options.maxDepth` clamped to 1..64,
 * else core's default (`@fabric/core/types/machine` `clampLimit`).
 * @param {*} value
 * @param {number} fallback core's `DEFAULT_MAX_DEPTH`
 * @returns {number}
 */
function effectiveMaxDepth (value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(64, Math.max(1, Math.floor(n)));
}

function assertPlainPush (value, depth, maxDepth) {
  if (depth > maxDepth) throw new Error('value exceeds max nesting depth');
  if (value === null) return;
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return;
  if (kind === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite number not allowed');
    return;
  }
  if (kind !== 'object') throw new Error('unsupported value type in Push');
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) assertPlainPush(value[i], depth + 1, maxDepth);
    return;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) throw new Error('non-plain object in Push');
  for (const key of Object.keys(value)) assertPlainPush(value[key], depth + 1, maxDepth);
}

/**
 * Run a sandboxed Fabric execution program on core Machine/Program.
 *
 * The isolate receives a structured clone, which turns a Date into a string
 * before the worker can reject it. Refuse non-plain Push values here.
 *
 * @param {Object} program - `{ version?: number, steps: Array<{ op: string, ... }> }`
 * @param {Object} [options]
 * @returns {{ ok: boolean, stepsExecuted?: number, stack?: any[], trace?: any[], error?: string, programHash?: string, runCommitmentHex?: string, program?: object }}
 */
function runExecutionProgram (program, options = {}) {
  const core = _runner();
  const steps = program && program.steps;
  try {
    if (Array.isArray(steps)) {
      const maxDepth = effectiveMaxDepth(options && options.maxDepth, core.DEFAULT_MAX_DEPTH);
      for (const step of steps) {
        if (!step || core.normalizeOpName(step.op) !== 'Push') continue;
        if (!Object.prototype.hasOwnProperty.call(step, 'value')) continue;
        assertPlainPush(step.value, 0, maxDepth);
      }
    }
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
  return core.runExecutionProgram(program, Object.assign({}, options, {
    resolveFabricEntry
  }));
}

function executionProgramDigest (program) {
  const { executionProgramFromHub } = _runner();
  return executionProgramFromHub(program).programHash;
}

// Install Hub resolver as core default when this module loads.
try {
  _runner().setFabricEntryResolver(resolveFabricEntry);
} catch (_) { /* core not linked yet */ }

module.exports = {
  runExecutionProgram,
  executionProgramDigest,
  resolveFabricEntry,
  DEFAULT_MAX_STEPS: 256,
  DEFAULT_MAX_STACK: 64,
  NON_EXECUTION_FABRIC_TYPES
};

try {
  const r = _runner();
  module.exports.DEFAULT_MAX_STEPS = r.DEFAULT_MAX_STEPS;
  module.exports.DEFAULT_MAX_STACK = r.DEFAULT_MAX_STACK;
} catch (_) { /* defaults above */ }
