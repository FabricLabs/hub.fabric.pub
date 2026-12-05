'use strict';

const assert = require('assert');
const v = require('../functions/paymentChannelsView');

describe('paymentChannelsView', function () {
  it('reads Core Lightning channels in msat or "msat" strings', function () {
    const row = v.lightningChannelRow({
      peer_id: '02aa', state: 'CHANNELD_NORMAL', connected: true, short_channel_id: '101x1x0',
      channel_id: 'c1', amount_msat: 1000000000, our_amount_msat: '750000000msat'
    });
    assert.strictEqual(row.kind, 'lightning');
    assert.strictEqual(row.status, 'active');
    assert.strictEqual(row.capacitySats, 1000000);
    assert.strictEqual(row.localSats, 750000);
    assert.strictEqual(row.remoteSats, 250000);
    assert.strictEqual(row.localShare, 0.75);
    assert.strictEqual(row.liquidity, 'balanced');
    assert.strictEqual(row.href, '/services/bitcoin/channels/c1');
  });

  it('maps Lightning states', function () {
    assert.strictEqual(v.lightningStatus('CHANNELD_NORMAL', false), 'offline');
    assert.strictEqual(v.lightningStatus('CHANNELD_AWAITING_LOCKIN'), 'pending');
    assert.strictEqual(v.lightningStatus('DUALOPEND_OPEN_INIT'), 'pending');
    assert.strictEqual(v.lightningStatus('CHANNELD_SHUTTING_DOWN'), 'closing');
    assert.strictEqual(v.lightningStatus('CLOSINGD_COMPLETE'), 'closing');
    assert.strictEqual(v.lightningStatus('ONCHAIN'), 'closed');
  });

  it('reads Fabric ChannelBook summaries', function () {
    const row = v.fabricChannelRow({
      channelId: 'f1', remotePubkey: '03bb', status: 'open', balances: { localSats: 9500, remoteSats: 500 }, pendingHtlcs: 2, busy: true
    });
    assert.strictEqual(row.kind, 'fabric');
    assert.strictEqual(row.status, 'active');
    assert.strictEqual(row.capacitySats, 10000);
    assert.strictEqual(row.liquidity, 'outbound');
    assert.strictEqual(row.pendingHtlcs, 2);
    assert.strictEqual(row.busy, true);
    assert.strictEqual(row.href, null);
    assert.strictEqual(v.fabricStatus('opening'), 'pending');
    assert.strictEqual(v.fabricStatus('closing'), 'closing');
  });

  it('classifies liquidity', function () {
    assert.strictEqual(v.liquidityClass(null), 'empty');
    assert.strictEqual(v.liquidityClass(0.1), 'inbound');
    assert.strictEqual(v.liquidityClass(0.5), 'balanced');
    assert.strictEqual(v.liquidityClass(0.9), 'outbound');
  });

  it('orders live channels first and totals only active liquidity', function () {
    const rows = v.paymentChannelRows({
      lightning: [
        { channel_id: 'closed', state: 'ONCHAIN', amount_msat: 5e9, our_amount_msat: 5e9 },
        { channel_id: 'small', state: 'CHANNELD_NORMAL', amount_msat: 1e8, our_amount_msat: 0 }
      ],
      fabric: [{ channelId: 'big', status: 'open', balances: { localSats: 300000, remoteSats: 100000 } }]
    });
    assert.deepStrictEqual(rows.map((r) => r.id), ['big', 'small', 'closed']);
    const s = v.summarizePaymentChannels(rows);
    assert.strictEqual(s.capacitySats, 500000);
    assert.strictEqual(s.localSats, 300000);
    assert.strictEqual(s.remoteSats, 200000);
    assert.strictEqual(s.usable, 2);
    assert.strictEqual(s.total, 3);
    assert.strictEqual(s.byStatus.closed, 1);
    assert.deepStrictEqual(s.byKind, { lightning: 2, fabric: 1 });
    assert.strictEqual(s.lopsided, 1);
    assert.deepStrictEqual(v.filterPaymentChannels(rows, 'fabric').map((r) => r.id), ['big']);
    assert.strictEqual(v.filterPaymentChannels(rows, 'all').length, 3);
  });

  it('splits a liquidity bar into percentages', function () {
    assert.deepStrictEqual(v.liquiditySplit(3, 1), { local: 75, remote: 25 });
    assert.deepStrictEqual(v.liquiditySplit(0, 0), { local: 0, remote: 0 });
    assert.deepStrictEqual(v.liquiditySplit(1, 2), { local: 33.3, remote: 66.7 });
  });
});
