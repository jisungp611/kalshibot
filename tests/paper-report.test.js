'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/paper-report');

const A = 'KXBTC15M-A';
const B = 'KXBTC15M-B';
const C = 'KXBTC15M-C';

// A: bought 10 YES @46 (fee 18), sold @56 (fee 18), market later NO  -> +100 - 36 = +64
// B: bought 10 YES @46 (fee 18), held, market NO                     -> -478
// C: bought 4 NO @50 (fee 7), held, market NO (win)                  -> +400 - 207 = +193
// plus an open trade on D with no result.
const events = [
  { ts: 1, type: 'start', cash_cents: 10000 },
  { ts: 10, type: 'buy', client_order_id: 'a1', ticker: A, side: 'yes', count: 10, price_cents: 46, fee_cents: 18 },
  { ts: 20, type: 'sell', client_order_id: 'a2', ticker: A, side: 'yes', count: 10, price_cents: 56, fee_cents: 18 },
  { ts: 30, type: 'result', ticker: A, result: 'no' },
  { ts: 40, type: 'buy', client_order_id: 'b1', ticker: B, side: 'yes', count: 10, price_cents: 46, fee_cents: 18 },
  { ts: 50, type: 'settle', ticker: B, side: 'yes', contracts: 10, result: 'no', payout_cents: 0 },
  { ts: 50, type: 'result', ticker: B, result: 'no' },
  { ts: 60, type: 'buy', client_order_id: 'c1', ticker: C, side: 'no', count: 4, price_cents: 50, fee_cents: 7 },
  { ts: 70, type: 'settle', ticker: C, side: 'no', contracts: 4, result: 'no', payout_cents: 400 },
  { ts: 70, type: 'result', ticker: C, result: 'no' },
  { ts: 80, type: 'buy', client_order_id: 'd1', ticker: 'KXBTC15M-D', side: 'yes', count: 1, price_cents: 50, fee_cents: 2 },
];

test('trades are priced with every fee, early exits included', () => {
  const trades = R.groupTrades(events);
  const pnl = Object.fromEntries(trades.map((t) => [t.ticker, t.pnlCents]));
  assert.deepEqual(pnl, { [A]: 64, [B]: -478, [C]: 193, 'KXBTC15M-D': null });
  assert.equal(trades.find((t) => t.ticker === A).exit, 'sold');
  assert.equal(trades.find((t) => t.ticker === B).exit, 'settled');
});

test('summary shows the lopsided wins and losses', () => {
  const s = R.summarize(R.groupTrades(events), 10000);
  assert.equal(s.trades, 3);
  assert.equal(s.open, 1);
  assert.equal(s.wins, 2);
  assert.equal(s.pnlCents, 64 - 478 + 193);
  assert.equal(s.avgWinCents, (64 + 193) / 2);
  assert.equal(s.avgLossCents, -478);
  assert.equal(s.soldEarly, 1);
  // Peak 10064 after A, then down 478 after B.
  assert.equal(s.maxDrawdownCents, 478);
  assert.ok(Math.abs(s.maxDrawdownPct - (478 / 10064) * 100) < 1e-9);
});

test('calibration compares the model with outcomes and the market price', () => {
  const probs = { a1: 0.8, b1: 0.8, c1: 0.6 };
  const cal = R.calibrate(R.groupTrades(events), (id) => probs[id] ?? null);
  assert.equal(cal.entries, 3); // the open trade is excluded
  assert.equal(cal.scored, 3);
  // A and B: YES lost; C: NO won. Model said 73.3%, actual 33.3%.
  assert.ok(Math.abs(cal.gapPts - ((0.8 + 0.8 + 0.6) / 3 - 1 / 3) * 100) < 1e-9);
  assert.ok(cal.brierModel > cal.brierMarket, 'an overconfident model scores worse than the price');
  assert.deepEqual(cal.buckets.map((b) => [Math.round(b.lo * 10), b.n]), [[6, 1], [8, 2]]);
});

test('go/no-go fails with too few trades and passes a strong record', () => {
  const s = R.summarize(R.groupTrades(events), 10000);
  const cal = R.calibrate(R.groupTrades(events), () => 0.5);
  assert.equal(R.goNoGo(s, cal).go, false);

  const good = { trades: 400, pnlCents: 2500, maxDrawdownPct: 12 };
  const goodCal = { gapPts: 1.5, brierModel: 0.21, brierMarket: 0.23 };
  assert.equal(R.goNoGo(good, goodCal).go, true);
});

test('dollars formats cents', () => {
  assert.equal(R.dollars(-478), '-$4.78');
  assert.equal(R.dollars(64), '$0.64');
  assert.equal(R.dollars(null), '-');
});
