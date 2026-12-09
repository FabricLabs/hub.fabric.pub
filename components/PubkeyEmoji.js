'use strict';

/**
 * Large emoji fingerprint of a Fabric key, for checking a key in person
 * (pairing, invitations, delegation codes). Props: `source` (id / pubkey /
 * object with `id` / `pubkeyHex`) or `from` (an offer / prompt; its initiator
 * is fingerprinted), optional `label`, `inline` (a small span with no label,
 * for lists). Renders nothing without a key.
 * Shared with applications built on Hub (from GoonCitizen).
 */

const React = require('react');
const { emojiFingerprint, initiatorSource } = require('../functions/pubkeyEmoji');

const DEFAULT_LABEL = 'Match these emoji with the other device. They fingerprint this Fabric key.';

function PubkeyEmoji (props = {}) {
  const source = Object.prototype.hasOwnProperty.call(props, 'source')
    ? props.source
    : initiatorSource(props.from);
  const fp = emojiFingerprint(source);
  if (!fp) return null;
  if (props.inline) {
    return React.createElement('span', {
      className: 'fabric-pubkey-emoji-inline',
      role: 'img',
      'aria-label': 'Key fingerprint ' + fp.emoji,
      title: 'Key fingerprint',
      style: { marginLeft: '0.4em', letterSpacing: '0.08em', whiteSpace: 'nowrap' }
    }, fp.emoji);
  }
  return React.createElement('div', {
    className: 'fabric-pubkey-emoji',
    role: 'img',
    'aria-label': 'Key fingerprint ' + fp.emoji,
    style: { display: 'grid', gap: '0.4em', justifyItems: 'center', margin: '0.75em 0' }
  },
  React.createElement('div', {
    className: 'fabric-pubkey-emoji-row',
    style: { fontSize: '1.75em', letterSpacing: '0.18em', lineHeight: 1.25, textAlign: 'center' }
  }, fp.emoji),
  React.createElement('p', {
    style: { margin: 0, fontSize: '0.85em', opacity: 0.7, textAlign: 'center', maxWidth: '28em' }
  }, props.label || DEFAULT_LABEL));
}

module.exports = PubkeyEmoji;
