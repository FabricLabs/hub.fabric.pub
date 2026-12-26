'use strict';

/**
 * @fileoverview One-key federation membership. Adding or removing a signer
 * builds a new descriptor and a new vault. The previous vault stays spendable
 * by the previous signer set. n-of-n records a MuSig2 key path; a lower
 * threshold stays script-path (`nums`).
 */

const Federation = require('@fabric/core/types/federation');

const MEMBERSHIP_TYPE = 'FederationMembership';

/**
 * Compressed secp256k1 pubkey, or null.
 * @param {*} value
 * @returns {(string|null)}
 * @private
 */
function compressed (value) {
  const s = String(value || '').trim().toLowerCase().replace(/^0x/, '');
  return /^0[23][0-9a-f]{64}$/.test(s) ? s : null;
}

/**
 * X-only hex for a compressed or x-only key.
 * @param {*} value
 * @returns {string}
 * @private
 */
function xOnly (value) {
  const s = String(value || '').trim().toLowerCase().replace(/^0x/, '');
  if (/^0[23][0-9a-f]{64}$/.test(s)) return s.slice(2);
  return /^[0-9a-f]{64}$/.test(s) ? s : '';
}

/**
 * Local successor, used when the installed core has no `Federation.successor`.
 * Same rule as core: one key, then `Federation.buildDescriptor`.
 * @param {Object} descriptor
 * @param {Object} opts
 * @returns {{ descriptor: Object, id: string, superseded: string, add: (string|null), remove: (string|null) }}
 * @private
 */
function successorLocal (descriptor, opts = {}) {
  const current = Federation.canonicalDescriptor(descriptor);
  const add = opts.add != null && opts.add !== '' ? compressed(opts.add) : null;
  const remove = opts.remove != null && opts.remove !== '' ? compressed(opts.remove) : null;
  if ((opts.add != null && opts.add !== '' && !add) || (opts.remove != null && opts.remove !== '' && !remove)) {
    throw new Error('successor pubkey must be compressed');
  }
  if (!!add === !!remove) throw new Error('successor changes exactly one validator');
  let validators = current.validators.slice();
  if (add) {
    if (validators.some((v) => v.slice(2) === add.slice(2))) throw new Error('validator is already a signer');
    validators = validators.concat([add]);
  } else {
    if (!validators.some((v) => v.slice(2) === remove.slice(2))) throw new Error('validator is not a signer');
    validators = validators.filter((v) => v.slice(2) !== remove.slice(2));
  }
  if (!validators.length) throw new Error('a federation needs a signer');
  let publisher = current.publisher;
  if (!validators.some((v) => v.slice(2) === publisher.slice(2))) {
    publisher = validators.slice().sort()[0];
  }
  const threshold = opts.threshold != null
    ? Number(opts.threshold)
    : Math.min(current.threshold, validators.length);
  const next = Federation.buildDescriptor({
    validators,
    threshold,
    network: current.network,
    publisher,
    csvBlocks: current.ladder && current.ladder.csvBlocks
  });
  return {
    descriptor: next,
    id: Federation.descriptorId(next),
    superseded: Federation.descriptorId(current),
    add: add || null,
    remove: remove || null
  };
}

/**
 * The federation that follows one added or one removed signer.
 * @param {Object} descriptor
 * @param {Object} opts
 * @param {string} [opts.add]
 * @param {string} [opts.remove]
 * @param {number} [opts.threshold]
 * @returns {{ descriptor: Object, id: string, superseded: string, add: (string|null), remove: (string|null) }}
 */
function successor (descriptor, opts = {}) {
  if (typeof Federation.successor === 'function') return Federation.successor(descriptor, opts);
  return successorLocal(descriptor, opts);
}

/**
 * True when the keys that remain still meet the descriptor's threshold.
 * An evicted signer still blocks an n-of-n vault. They do not block a k-of-n
 * vault once k of the others remain.
 * @param {Object} descriptor
 * @param {Array<string>|string} removedKeys
 * @returns {boolean}
 */
function spendableWithout (descriptor, removedKeys) {
  const current = Federation.canonicalDescriptor(descriptor);
  const list = Array.isArray(removedKeys) ? removedKeys : [removedKeys];
  const drop = new Set(list.map(xOnly).filter(Boolean));
  const left = current.validators.filter((v) => !drop.has(v.slice(2)));
  return left.length >= current.threshold;
}

/**
 * `FederationMembership` body. The contract id is the successor.
 * @param {Object} descriptor The federation being replaced
 * @param {Object} [opts]
 * @param {string} [opts.add]
 * @param {string} [opts.remove]
 * @param {number} [opts.threshold]
 * @returns {Object}
 */
function membershipMessage (descriptor, opts = {}) {
  const next = successor(descriptor, opts);
  return {
    contract: next.id,
    type: MEMBERSHIP_TYPE,
    federationId: next.id,
    superseded: next.superseded,
    add: next.add,
    remove: next.remove,
    threshold: next.descriptor.threshold,
    descriptor: next.descriptor
  };
}

/**
 * Refuse a body whose descriptor is not the successor of `previousDescriptor`.
 * @param {Object} previousDescriptor
 * @param {Object} body
 * @param {string} signer
 * @returns {{ descriptor: Object, id: string, superseded: string, add: (string|null), remove: (string|null) }}
 */
function verifyMembership (previousDescriptor, body, signer) {
  if (!body || body.type !== MEMBERSHIP_TYPE) throw new Error('not a federation membership');
  if (body.contract !== body.federationId) throw new Error('contract must be the federation id');
  const previous = Federation.canonicalDescriptor(previousDescriptor);
  if (String(body.superseded) !== Federation.descriptorId(previous)) {
    throw new Error('membership is for another federation');
  }
  const { pubkeyXOnly } = require('@fabric/core/types/key');
  const x = pubkeyXOnly(signer);
  if (!x || !Federation.isValidator(previous, x)) throw new Error('signer is not a member');
  const threshold = (body.threshold != null && body.threshold !== '') ? Number(body.threshold) : undefined;
  const expected = successor(previous, { add: body.add, remove: body.remove, threshold });
  let presented;
  try {
    presented = Federation.canonicalDescriptor(body.descriptor);
  } catch (_) {
    throw new Error('descriptor does not match its successor');
  }
  const { stableStringify } = require('@fabric/core/functions/fabricCanonicalJson');
  if (stableStringify(presented) !== stableStringify(expected.descriptor) ||
      String(body.federationId) !== expected.id) {
    throw new Error('descriptor does not match its successor');
  }
  return expected;
}

module.exports = {
  MEMBERSHIP_TYPE,
  successor,
  spendableWithout,
  membershipMessage,
  verifyMembership
};
