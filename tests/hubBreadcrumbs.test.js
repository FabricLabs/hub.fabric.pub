'use strict';

const assert = require('assert');
const { hubBreadcrumbs, shortId, humanize } = require('../functions/hubBreadcrumbs');
const t = require('../locales/en');

const labels = t.shell.breadcrumbs;
const trail = (path, search) => hubBreadcrumbs(path, { labels, search })
  .map((c) => `${c.label}${c.to ? `<${c.to}>` : ''}`)
  .join(' / ');

describe('hubBreadcrumbs', function () {
  it('is empty on Home', function () {
    assert.deepStrictEqual(hubBreadcrumbs('/', { labels }), []);
    assert.deepStrictEqual(hubBreadcrumbs('', { labels }), []);
  });

  it('names a top-level section under Home', function () {
    assert.strictEqual(trail('/peers'), 'Home</> / Peers');
    assert.strictEqual(trail('/documents/'), 'Home</> / Documents');
    assert.strictEqual(trail('/settings'), 'Home</> / Settings');
  });

  it('shortens record ids and links their section', function () {
    const id = 'a'.repeat(64);
    assert.strictEqual(trail(`/peers/${id}`), `Home</> / Peers</peers> / ${shortId(id)}`);
    assert.strictEqual(trail('/documents/doc1'), 'Home</> / Documents</documents> / doc1');
  });

  it('puts Bitcoin pages under Bitcoin', function () {
    assert.strictEqual(trail('/services/bitcoin'), 'Home</> / Bitcoin');
    assert.strictEqual(trail('/services/bitcoin/blocks'), 'Home</> / Bitcoin</services/bitcoin> / Explorer');
    assert.strictEqual(
      trail('/services/bitcoin/blocks/00ff'),
      'Home</> / Bitcoin</services/bitcoin> / Explorer</services/bitcoin/blocks> / 00ff'
    );
    assert.strictEqual(
      trail('/services/bitcoin/channels/abc'),
      'Home</> / Bitcoin</services/bitcoin> / Channels</services/bitcoin/lightning> / abc'
    );
  });

  it('names other services by themselves', function () {
    assert.strictEqual(trail('/services/coinjoin'), 'Home</> / Coinjoin');
  });

  it('adds the Contracts section from ?view=', function () {
    assert.strictEqual(trail('/contracts', '?view=storage'), 'Home</> / Contracts</contracts> / Storage');
    assert.strictEqual(trail('/contracts', '?view=payments'), 'Home</> / Contracts</contracts> / Payments');
    assert.strictEqual(trail('/contracts', '?view=overview'), 'Home</> / Contracts');
    assert.strictEqual(trail('/contracts/c1'), 'Home</> / Contracts</contracts> / c1');
  });

  it('labels settings pages and links grouping segments to their list', function () {
    assert.strictEqual(trail('/settings/security'), 'Home</> / Settings</settings> / Security');
    assert.strictEqual(
      trail('/settings/admin/peers/p1'),
      'Home</> / Settings</settings> / Admin</settings/admin> / Peers</peers> / p1'
    );
    assert.strictEqual(trail('/collections/documents/x'), 'Home</> / Records / documents / x');
  });

  it('humanizes unknown segments', function () {
    assert.strictEqual(humanize('beacon-federation'), 'Beacon federation');
    assert.strictEqual(trail('/something-new'), 'Home</> / Something new');
  });
});
