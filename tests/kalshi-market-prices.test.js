'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseMarketPrices } = require('../lib/kalshi-market-prices');

test('reads the current dollar-string fields (live KXBTC15M shape)', () => {
  const p = parseMarketPrices({
    yes_bid_dollars: '0.7800', yes_ask_dollars: '0.7900',
    no_bid_dollars: '0.2100', no_ask_dollars: '0.2200',
    last_price_dollars: '0.7800', yes_bid_size_fp: '10327.67', yes_ask_size_fp: '9536.33',
  });
  assert.deepEqual(
    [p.yesBid, p.yesAsk, p.noBid, p.noAsk, p.lastPrice],
    [0.78, 0.79, 0.21, 0.22, 0.78],
  );
  assert.deepEqual([p.yesBidCents, p.yesAskCents, p.noBidCents, p.noAskCents], [78, 79, 21, 22]);
  assert.equal(p.yesBidSize, 10327.67);
});

test('still reads the old whole-cent fields', () => {
  const p = parseMarketPrices({ yes_bid: 48, yes_ask: 50, no_bid: 50, no_ask: 52, last_price: 49 });
  assert.deepEqual([p.yesBid, p.yesAsk, p.noBid, p.noAsk, p.lastPrice], [0.48, 0.5, 0.5, 0.52, 0.49]);
  assert.deepEqual([p.yesBidCents, p.yesAskCents], [48, 50]);
});

test('sub-cent prices round conservatively in cents: asks up, bids down', () => {
  const p = parseMarketPrices({ yes_bid_dollars: '0.9720', yes_ask_dollars: '0.9730', no_bid_dollars: '0.0270', no_ask_dollars: '0.0280' });
  assert.equal(p.yesAsk, 0.973);
  assert.equal(p.yesAskCents, 98); // never shows an ask cheaper than reality
  assert.equal(p.yesBidCents, 97); // never shows a bid richer than reality
  assert.equal(p.noAskCents, 3);
  assert.equal(p.noBidCents, 2);
});

test('missing or junk prices become null, not NaN or 0', () => {
  const p = parseMarketPrices({ yes_ask_dollars: '', no_ask_dollars: 'abc' });
  assert.equal(p.yesBid, null);
  assert.equal(p.yesAsk, null);
  assert.equal(p.noAsk, null);
  assert.equal(p.yesAskCents, null);
  assert.equal(p.lastPrice, null);
});
