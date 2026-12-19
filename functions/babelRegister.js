'use strict';

/**
 * Install the `@babel/register` require hook.
 *
 * Babel 7 installed the hook on `require('@babel/register')` and exported the
 * function itself; Babel 8 is an ES module that only exports `register` as
 * `default`. This works with both.
 * @param {Object} [opts] `@babel/register` options.
 * @returns {void}
 */
function babelRegister (opts = {}) {
  const mod = require('@babel/register');
  const register = typeof mod === 'function' ? mod : mod.default;
  if (typeof register !== 'function') throw new Error('[BUILD] @babel/register exports no register function');
  register(opts);
}

module.exports = babelRegister;
