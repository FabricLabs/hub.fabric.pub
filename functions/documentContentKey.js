'use strict';

/**
 * Sealing helpers — `@fabric/core` `Document` statics (`isSealedDocument`,
 * `sealPlaintext`, `openCiphertext`, `SCHEME`, …). A priced Hub document's
 * blob keys live in `documents/<id>.sealed` (`functions/hubSealedDocument`);
 * there is no single content key.
 */

module.exports = require('@fabric/core/types/document');
