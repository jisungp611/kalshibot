'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resolveTradingMode,
  PRODUCTION_API_BASE,
  DEMO_API_BASE,
  LIVE_CONFIRM_PHRASE,
} = require('../lib/trading-mode');

test('defaults to paper when TRADING_MODE is unset or blank', () => {
  for (const env of [{}, { TRADING_MODE: '' }, { TRADING_MODE: '   ' }]) {
    const tm = resolveTradingMode(env);
    assert.equal(tm.mode, 'paper');
    assert.equal(tm.sendsRealOrders, false);
    assert.equal(tm.apiBase, PRODUCTION_API_BASE);
  }
});

test('rejects unknown modes instead of guessing', () => {
  assert.throws(() => resolveTradingMode({ TRADING_MODE: 'real' }), /Invalid TRADING_MODE/);
  assert.throws(() => resolveTradingMode({ TRADING_MODE: 'livee' }), /Invalid TRADING_MODE/);
});

test('mode names are case-insensitive', () => {
  assert.equal(resolveTradingMode({ TRADING_MODE: 'DEMO' }).mode, 'demo');
});

test('demo uses the demo API and refuses a production override', () => {
  const tm = resolveTradingMode({ TRADING_MODE: 'demo' });
  assert.equal(tm.apiBase, DEMO_API_BASE);
  assert.equal(tm.realMoney, false);
  assert.throws(
    () => resolveTradingMode({ TRADING_MODE: 'demo', KALSHI_API_BASE: PRODUCTION_API_BASE }),
    /cannot be combined/,
  );
});

test('live requires the exact confirmation phrase', () => {
  assert.throws(() => resolveTradingMode({ TRADING_MODE: 'live' }), /LIVE_TRADING_CONFIRM/);
  assert.throws(() => resolveTradingMode({ TRADING_MODE: 'live', LIVE_TRADING_CONFIRM: 'yes' }), /LIVE_TRADING_CONFIRM/);
  const tm = resolveTradingMode({ TRADING_MODE: 'live', LIVE_TRADING_CONFIRM: LIVE_CONFIRM_PHRASE });
  assert.equal(tm.mode, 'live');
  assert.equal(tm.realMoney, true);
  assert.equal(tm.apiBase, PRODUCTION_API_BASE);
});

test('live refuses to point at the demo API', () => {
  assert.throws(
    () => resolveTradingMode({ TRADING_MODE: 'live', LIVE_TRADING_CONFIRM: LIVE_CONFIRM_PHRASE, KALSHI_API_BASE: DEMO_API_BASE }),
    /demo API/,
  );
});
