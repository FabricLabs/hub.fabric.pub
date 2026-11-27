'use strict';

const assert = require('assert');
const constants = require('@fabric/core/constants');
const registry = require('../functions/fabricMessageRegistry');

describe('fabricMessageRegistry', function () {
  it('outer wire names are unique', function () {
    const names = registry.outerTypeNames();
    assert.strictEqual(new Set(names).size, names.length);
  });

  it('JSONCall opcode matches @fabric/core', function () {
    const row = registry.findOuterByName('JSONCall');
    assert.ok(row);
    assert.strictEqual(row.opcodeDec, constants.JSON_CALL_TYPE);
  });

  it('GenericMessage opcode matches @fabric/core GENERIC_MESSAGE_TYPE', function () {
    const row = registry.findOuterByName('GenericMessage');
    assert.strictEqual(row.opcodeDec, constants.GENERIC_MESSAGE_TYPE);
  });

  it('JSONBlob is GENERIC_MESSAGE_TYPE + 1', function () {
    const row = registry.findOuterByName('JSONBlob');
    assert.strictEqual(row.opcodeDec, constants.GENERIC_MESSAGE_TYPE + 1);
  });

  it('P2P_CHAT_MESSAGE opcode matches @fabric/core', function () {
    const row = registry.findOuterByName('P2P_CHAT_MESSAGE');
    assert.ok(row, 'P2P_CHAT_MESSAGE should be a first-class outer type');
    assert.strictEqual(row.encoding, registry.PayloadEncoding.utf8Text);
    // 0x68 = 104. When the linked @fabric/core exports the constant, require
    // exact alignment; otherwise assert the canonical literal (pre-core-upgrade).
    if (typeof constants.P2P_CHAT_MESSAGE === 'number') {
      assert.strictEqual(row.opcodeDec, constants.P2P_CHAT_MESSAGE);
    } else {
      assert.strictEqual(row.opcodeDec, 104);
    }
  });

  it('P2P_FORWARD opcode matches @fabric/core directed onion', function () {
    const row = registry.findOuterByName('P2P_FORWARD');
    assert.ok(row, 'P2P_FORWARD should be registered');
    assert.strictEqual(row.encoding, registry.PayloadEncoding.structuredBinary);
    if (typeof constants.P2P_FORWARD === 'number') {
      assert.strictEqual(row.opcodeDec, constants.P2P_FORWARD);
    } else {
      assert.strictEqual(row.opcodeDec, 69);
    }
  });

  it('contract outer types match @fabric/core opcodes', function () {
    assert.strictEqual(registry.findOuterByName('CONTRACT_PUBLISH').opcodeDec, constants.P2P_CONTRACT_PUBLISH);
    assert.strictEqual(registry.findOuterByName('CONTRACT_MESSAGE').opcodeDec, constants.P2P_CONTRACT_MESSAGE);
  });

  it('P2P_CONTRACT_* aliases share opcodes with CONTRACT_*', function () {
    assert.strictEqual(registry.findOuterByName('P2P_CONTRACT_PUBLISH').opcodeDec, constants.P2P_CONTRACT_PUBLISH);
    assert.strictEqual(registry.findOuterByName('P2P_CONTRACT_MESSAGE').opcodeDec, constants.P2P_CONTRACT_MESSAGE);
    assert.strictEqual(registry.findOuterByName('P2P_CONTRACT_PROPOSAL').opcodeDec, constants.CONTRACT_PROPOSAL_TYPE);
  });

  it('P2P_MUSIG_* opcodes match @fabric/core', function () {
    const names = [
      'P2P_MUSIG_START',
      'P2P_MUSIG_ACCEPT',
      'P2P_MUSIG_RECEIVE_COUNTER',
      'P2P_MUSIG_SEND_PROPOSAL',
      'P2P_MUSIG_REPLY_TO_PROPOSAL',
      'P2P_MUSIG_ACCEPT_PROPOSAL'
    ];
    for (const name of names) {
      const row = registry.findOuterByName(name);
      assert.ok(row, name);
      assert.strictEqual(row.encoding, registry.PayloadEncoding.structuredBinary);
      assert.strictEqual(row.opcodeDec, constants[name]);
    }
  });

  it('APPLICATION_CONTRACT_BODY_TYPES lists shared namespace body types', function () {
    const types = registry.APPLICATION_CONTRACT_BODY_TYPES.map((r) => r.type);
    assert.ok(types.includes('GroupChat'));
    assert.ok(types.includes('FederationContractInvite'));
    assert.ok(types.includes('MissionBroadcast'));
    assert.ok(types.includes('GameStateSnapshot'), 'GameStateSnapshot from core applicationNamespaces');
    const core = require('@fabric/core/functions/applicationNamespaces');
    for (const key of Object.keys(core.CONTRACT_BODY_TYPES)) {
      assert.ok(types.includes(key), `missing core CONTRACT_BODY_TYPES.${key}`);
    }
  });

  it('does not queue inventory or file send for a Hub opcode', function () {
    const pending = registry.INNER_DOMAIN_PENDING_PROMOTION.map((row) => row.innerType);
    for (const name of ['INVENTORY_REQUEST', 'INVENTORY_RESPONSE', 'FABRIC_DOCUMENT_OFFER', 'FABRIC_DOCUMENT_OFFER_RESPONSE', 'P2P_FILE_SEND']) {
      assert.strictEqual(pending.includes(name), false, name);
    }
    assert.ok(pending.includes('Tombstone'));
    assert.ok(pending.includes('WebRTCSignal'));
    const file = registry.findOuterByName('P2P_FILE_SEND');
    assert.strictEqual(file.opcodeDec, constants.P2P_FILE_SEND);
    assert.strictEqual(file.encoding, registry.PayloadEncoding.fieldsLegacyJson);
    assert.strictEqual(registry.findOuterByName('P2P_INVENTORY_REQUEST').opcodeDec, constants.P2P_INVENTORY_REQUEST);
    assert.strictEqual(registry.findOuterByName('P2P_INVENTORY_RESPONSE').opcodeDec, constants.P2P_INVENTORY_RESPONSE);
  });

  it('marks types core maps from legacy JSON as fields', function () {
    const Message = require('@fabric/core/types/message');
    for (const name of ['Ping', 'Pong', 'DocumentPublish', 'DocumentRequest', 'CONTRACT_PUBLISH', 'CONTRACT_MESSAGE']) {
      const row = registry.OUTER_WIRE_TYPES.find((r) => r.name === name);
      assert.ok(row, name);
      assert.strictEqual(row.encoding, registry.PayloadEncoding.fieldsLegacyJson, name);
      assert.ok(Message.LEGACY_BODY_TYPES.includes(Message.canonicalTypeName(row.opcodeDec)), name);
    }
  });
});
