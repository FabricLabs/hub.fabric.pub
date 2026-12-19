'use strict';

const assert = require('assert');
const crypto = require('crypto');
const Key = require('@fabric/core/types/key');
const view = require('../functions/identityHomeView');
const { createVault, switchVaultAccount } = require('../functions/hubAccountVault');

const accountKeys = Key.Accounts;
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PASSWORD = 'correct horse battery';

describe('identityHomeView', function () {
  this.timeout(30000);

  let master;
  before(function () {
    master = accountKeys.importSeed(PHRASE);
  });

  describe('master key', function () {
    it('fingerprints the master as BIP32 does', function () {
      // Well-known fingerprint of the all-"abandon" test phrase.
      assert.strictEqual(view.masterSummary(master).fingerprint, '73c5da0a');
      assert.ok(view.masterSummary(master).xpub.startsWith('xpub'));
    });

    it('accepts a depth-0 xprv or tprv and refuses others', function () {
      assert.strictEqual(view.parseMasterKeyInput(`  ${master}\n`), master);
      const tprv = accountKeys.extendedKeyForNetwork(master, 'testnet');
      assert.ok(tprv.startsWith('tprv'));
      assert.strictEqual(view.parseMasterKeyInput(tprv), master);
      const root = new Key({ xprv: master });
      assert.throws(() => view.parseMasterKeyInput(root.xpub), /public key/);
      assert.throws(() => view.parseMasterKeyInput(root.derive("m/84'/0'/0'").xprv), /child key/);
      assert.throws(() => view.parseMasterKeyInput(PHRASE), /recovery phrase/);
      assert.throws(() => view.parseMasterKeyInput(''), /Enter/);
      assert.throws(() => view.parseMasterKeyInput('xprvnotakey'), /Not a master/);
    });
  });

  describe('site identities', function () {
    it('normalizes origins and peer scopes', function () {
      assert.strictEqual(view.normalizeSiteScope('Example.COM/login?x=1'), 'https://example.com');
      assert.strictEqual(view.normalizeSiteScope('http://localhost:8080/a'), 'http://localhost:8080');
      const pk = '02' + 'ab'.repeat(32);
      assert.strictEqual(view.normalizeSiteScope(`fabric-peer:${pk.toUpperCase().replace('0X', '')}`), `fabric-peer:${pk}`);
      assert.strictEqual(view.normalizeSiteScope('ftp://example.com'), '');
      assert.strictEqual(view.normalizeSiteScope(''), '');
    });

    it('derives the pairwise index as Passport does', function () {
      const scope = 'https://example.com';
      const digest = crypto.createHash('sha256').update(`fabric-passport:pairwise:1\n${scope}`, 'utf8').digest();
      assert.strictEqual(view.pairwiseIndex(scope), digest.readUInt32BE(0) & 0x7fffffff);
      assert.notStrictEqual(view.pairwiseIndex('https://other.example'), view.pairwiseIndex(scope));
    });

    it('main is the account identity; pairwise is the site key under it', function () {
      const pair = { account: 2, network: 'regtest' };
      const derived = accountKeys.deriveAccount(master, pair);
      const main = view.siteIdentityFromMaster(master, pair, 'https://example.com', 'main');
      assert.strictEqual(main.pubkey, derived.identity.pubkey);
      const pw = view.siteIdentityFromMaster(master, pair, 'https://example.com', 'pairwise');
      assert.notStrictEqual(pw.pubkey, main.pubkey);
      assert.strictEqual(pw.path, derived.identity.path.replace(/\/0$/, `/${view.pairwiseIndex('https://example.com')}`));
      assert.strictEqual(String(new Key({ xprv: master }).derive(pw.path).pubkey).toLowerCase(), pw.pubkey);
    });
  });

  describe('notes', function () {
    it('drops malformed rows', function () {
      const notes = view.normalizeNotes({
        type: view.NOTES_TYPE,
        accounts: { 'mainnet:0': { note: ' hi ' }, bad: { note: 'x' } },
        keys: { nothex: { label: 'x' }, ['03' + '11'.repeat(32)]: { label: 'Friend' } },
        sites: { 'not a url ::': { kind: 'main' }, 'https://a.example': { kind: 'manual' } }
      });
      assert.deepStrictEqual(notes.accounts, { 'mainnet:0': { note: 'hi' } });
      assert.deepStrictEqual(Object.keys(notes.keys), ['03' + '11'.repeat(32)]);
      assert.deepStrictEqual(notes.sites, {}, 'a manual link without a pubkey is dropped');
      assert.deepStrictEqual(view.normalizeNotes({ type: 'other' }), view.emptyNotes());
    });

    it('adds site links while locked and fills them in once unlocked', function () {
      const { vault } = createVault({ master, lockPassword: PASSWORD, account: 0, network: 'regtest' });
      let notes = view.upsertSiteLink(view.emptyNotes(), { scope: 'shop.example', kind: 'pairwise', account: 0, network: 'regtest', label: 'Shop' }, { vault, now: 5 });
      notes = view.upsertSiteLink(notes, { scope: 'https://news.example', kind: 'main', account: 0, network: 'regtest' }, { vault });
      assert.strictEqual(notes.sites['https://shop.example'].pubkey, '', 'pairwise needs the master');
      assert.strictEqual(notes.sites['https://shop.example'].addedAt, 5);
      assert.strictEqual(notes.sites['https://news.example'].pubkey, vault.accounts['regtest:0'].identity.pubkey);

      const filled = view.deriveSiteLinks(notes, master);
      const expected = view.siteIdentityFromMaster(master, { account: 0, network: 'regtest' }, 'https://shop.example', 'pairwise');
      assert.strictEqual(filled.sites['https://shop.example'].pubkey, expected.pubkey);
      assert.strictEqual(filled.sites['https://shop.example'].label, 'Shop');

      const relabelled = view.upsertSiteLink(filled, { scope: 'https://shop.example', kind: 'pairwise', account: 0, network: 'regtest', note: 'cart' }, {});
      assert.strictEqual(relabelled.sites['https://shop.example'].pubkey, expected.pubkey, 'a locked re-save keeps the derived key');
      assert.strictEqual(relabelled.sites['https://shop.example'].label, 'Shop');
      assert.strictEqual(relabelled.sites['https://shop.example'].note, 'cart');

      assert.throws(() => view.upsertSiteLink(notes, { scope: 'x.example', kind: 'manual', account: 0, network: 'regtest' }), /public key/);
      assert.throws(() => view.upsertSiteLink(notes, { scope: '', account: 0, network: 'regtest' }), /origin/);
      assert.deepStrictEqual(view.removeSiteLink(filled, 'shop.example').sites['https://shop.example'], undefined);
    });

    it('labels keys and accounts, and renames vault accounts', function () {
      const { vault } = createVault({ master, lockPassword: PASSWORD, account: 0, network: 'regtest' });
      const pk = vault.accounts['regtest:0'].cosigner.pubkey;
      let notes = view.setKeyNote(view.emptyNotes(), pk.toUpperCase(), { label: 'Fed', note: 'vault cosigner' });
      notes = view.setAccountNote(notes, 0, 'regtest', 'daily');
      assert.strictEqual(notes.keys[pk].label, 'Fed');
      assert.deepStrictEqual(view.setKeyNote(notes, pk, {}).keys, {}, 'empty label and note removes it');
      assert.throws(() => view.setKeyNote(notes, 'zz', {}), /public key/);

      const renamed = view.setVaultAccountLabel(vault, 0, 'regtest', '  Spending ');
      assert.strictEqual(renamed.accounts['regtest:0'].label, 'Spending');
      assert.strictEqual(vault.accounts['regtest:0'].label, 'Account 0', 'input vault is not mutated');
      assert.strictEqual(renamed.seal, vault.seal);
      assert.throws(() => view.setVaultAccountLabel(vault, 9, 'regtest', 'x'), /not in this vault/);

      assert.throws(() => view.setMasterNote(notes, {}), /fingerprint/);
      const withMaster = view.setMasterNote(notes, { fingerprint: '73c5da0a', label: 'Test seed' });
      assert.strictEqual(withMaster.master.label, 'Test seed');
    });
  });

  describe('identityHomeModel', function () {
    it('lists accounts with keys, sites, and notes; finds pubkeys', function () {
      const created = createVault({ master, lockPassword: PASSWORD, account: 0, network: 'regtest' });
      const switched = switchVaultAccount(created.vault, { account: 1, network: 'regtest', master, label: 'Savings' });
      let notes = view.setMasterNote(view.emptyNotes(), { fingerprint: '73c5da0a', note: 'paper backup' });
      notes = view.setAccountNote(notes, 1, 'regtest', 'cold');
      notes = view.upsertSiteLink(notes, { scope: 'https://shop.example', kind: 'pairwise', account: 1, network: 'regtest' }, { master });

      const model = view.identityHomeModel({ vault: switched.vault, identity: switched.identity, notes });
      assert.strictEqual(model.master.state, 'unlocked');
      assert.strictEqual(model.master.fingerprint, '73c5da0a');
      assert.ok(model.master.fingerprintVerified);
      assert.strictEqual(model.master.notesForOtherMaster, false);
      assert.deepStrictEqual(model.current, { account: 1, network: 'regtest' });
      assert.deepStrictEqual(model.accounts.map((a) => a.key), ['regtest:0', 'regtest:1']);

      const savings = model.accounts[1];
      assert.strictEqual(savings.label, 'Savings');
      assert.strictEqual(savings.note, 'cold');
      assert.ok(savings.current);
      assert.ok(savings.keys[0].path.startsWith("m/7777'"), 'identity path derived while unlocked');
      assert.ok(savings.keys[1].path.startsWith("m/87'"), 'cosigner path derived while unlocked');
      assert.deepStrictEqual(savings.wallet.map((w) => w.side), ['segwit', 'taproot', 'standard']);
      assert.strictEqual(savings.sites.length, 1);

      const hits = view.findPubkey(model, model.sites[0].pubkey);
      assert.deepStrictEqual(hits.map((h) => h.kind), ['site:pairwise']);
      assert.strictEqual(hits[0].scope, 'https://shop.example');
      assert.deepStrictEqual(view.findPubkey(model, savings.keys[1].pubkey).map((h) => h.kind), ['cosigner']);
      assert.deepStrictEqual(view.findPubkey(model, '02' + '00'.repeat(32)), []);

      const locked = view.identityHomeModel({ vault: switched.vault, identity: Object.assign({}, switched.identity, { xprv: null, masterXprv: null }), notes });
      assert.strictEqual(locked.master.state, 'locked');
      assert.strictEqual(locked.master.fingerprint, '73c5da0a', 'fingerprint remembered from notes');
      assert.strictEqual(locked.master.fingerprintVerified, false);
      assert.strictEqual(locked.master.xpub, '');
      assert.ok(locked.unverifiedCache);
      assert.strictEqual(locked.accounts[1].keys[0].path, '');

      const other = view.identityHomeModel({ vault: switched.vault, identity: switched.identity, notes: view.setMasterNote(notes, { fingerprint: 'deadbeef' }) });
      assert.ok(other.master.notesForOtherMaster);

      const memoryOnly = view.identityHomeModel({ vault: null, identity: switched.identity, notes: null });
      assert.deepStrictEqual(memoryOnly.accounts.map((a) => [a.key, a.inVault]), [['regtest:1', false]], 'a master without a vault still lists its account');
      assert.strictEqual(model.accounts[0].inVault, true);

      assert.strictEqual(view.identityHomeModel({}).master.state, 'none');
      assert.strictEqual(view.identityHomeModel({ identity: { id: 'x', linkedFromPassport: true } }).master.state, 'passport');
    });
  });
});
