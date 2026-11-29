'use strict';

const assert = require('assert');
const crypto = require('crypto');
const Key = require('@fabric/core/types/key');
const Federation = require('@fabric/core/types/federation');
const { successor, spendableWithout, membershipMessage, verifyMembership } = require('../functions/federationMembership');

function key () {
  return new Key({ private: crypto.randomBytes(32).toString('hex') }).pubkey;
}

describe('federationMembership', function () {
  const pubs = [key(), key(), key()];
  const nOfN = Federation.buildDescriptor({
    validators: pubs,
    threshold: 3,
    network: 'regtest',
    publisher: pubs[0]
  });
  const twoOfThree = Federation.buildDescriptor({
    validators: pubs,
    threshold: 2,
    network: 'regtest',
    publisher: pubs[0]
  });

  it('adds one signer, removes one, and rejects a no-op', function () {
    const extra = key();
    const added = successor(twoOfThree, { add: extra });
    assert.strictEqual(added.descriptor.validators.length, 4);
    assert.notStrictEqual(added.id, Federation.descriptorId(twoOfThree));
    assert.strictEqual(added.descriptor.internalKeyMode, 'nums');

    const removed = successor(nOfN, { remove: pubs[2] });
    assert.strictEqual(removed.descriptor.validators.length, 2);
    assert.strictEqual(removed.descriptor.threshold, 2);
    assert.strictEqual(removed.descriptor.internalKeyMode, 'musig2');

    assert.throws(() => successor(nOfN, { add: pubs[0] }), /already a signer/);
    assert.throws(() => successor(nOfN, { remove: extra }), /not a signer/);
    assert.throws(() => successor(nOfN, {}), /exactly one/);
    assert.throws(() => successor(nOfN, { add: extra, remove: pubs[2] }), /exactly one/);
  });

  it('says when the remaining signers can spend the vault they left', function () {
    assert.strictEqual(spendableWithout(nOfN, [pubs[2]]), false);
    assert.strictEqual(spendableWithout(twoOfThree, [pubs[2]]), true);
  });

  it('refuses a membership body whose descriptor is not the successor', function () {
    const body = membershipMessage(nOfN, { remove: pubs[2] });
    const ok = verifyMembership(nOfN, body, pubs[0]);
    assert.strictEqual(ok.id, body.federationId);
    assert.strictEqual(ok.descriptor.internalKeyMode, 'musig2');
    const raised = membershipMessage(twoOfThree, { add: key(), threshold: 4 });
    assert.strictEqual(raised.threshold, 4);
    assert.strictEqual(verifyMembership(twoOfThree, raised, pubs[0]).descriptor.threshold, 4);
    const forged = Object.assign({}, body, {
      descriptor: Object.assign({}, body.descriptor, { threshold: 1 })
    });
    assert.throws(() => verifyMembership(nOfN, forged, pubs[0]), /does not match its successor/);
  });
});
