'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const KalshiClient = require('../bot/kalshi');
const { DEMO_API_BASE } = require('../lib/trading-mode');

const fakeState = { updateBalance() {}, updateKalshiConnection() {} };

function trapAxios(t) {
  const calls = [];
  for (const method of ['get', 'post', 'delete']) {
    t.mock.method(axios, method, async (url) => {
      calls.push(`${method.toUpperCase()} ${url}`);
      throw new Error(`unexpected network call: ${method} ${url}`);
    });
  }
  return calls;
}

test('paper client never sends order, cancel, or balance requests to Kalshi', async (t) => {
  const calls = trapAxios(t);
  const client = new KalshiClient({ TRADING_MODE: 'paper', PAPER_STARTING_BALANCE: 50 }, fakeState);
  assert.equal(client.isPaper, true);
  client.fetchMarket = async (ticker) => ({
    ticker, status: 'active', result: '',
    yesBidCents: 40, yesAskCents: 42, noBidCents: 57, noAskCents: 59,
  });

  const order = await client.placeOrder({
    ticker: 'KXBTC15M-T1', action: 'buy', side: 'yes', count: 2, type: 'limit', yes_price: 45,
  });
  assert.equal(order.status, 'executed');
  assert.equal(order.fill_count, 2);
  assert.equal((await client.getOrder(order.order_id)).order_id, order.order_id);
  await client.cancelOrder(order.order_id);

  const sell = await client.sellPosition('KXBTC15M-T1', 'yes', 2, 40);
  assert.equal(sell.status, 'executed');

  const balance = await client.fetchBalance();
  assert.ok(balance.total > 49 && balance.total < 50);
  assert.deepEqual(await client.fetchPositions('KXBTC15M'), []);
  assert.deepEqual(calls, []);
});

test('paper client blocks raw portfolio writes as a second line of defense', async (t) => {
  const calls = trapAxios(t);
  const client = new KalshiClient({ TRADING_MODE: 'paper' }, fakeState);
  await assert.rejects(client.post('/trade-api/v2/portfolio/orders', {}), /never sends orders/);
  await assert.rejects(client.delete('/trade-api/v2/portfolio/orders/abc'), /never sends orders/);
  assert.deepEqual(calls, []);
});

test('client defaults to paper when nothing is configured', () => {
  const saved = process.env.TRADING_MODE;
  delete process.env.TRADING_MODE;
  try {
    assert.equal(new KalshiClient({}, fakeState).isPaper, true);
  } finally {
    if (saved !== undefined) process.env.TRADING_MODE = saved;
  }
});

test('demo client targets the demo API and has no paper broker', () => {
  const client = new KalshiClient({ TRADING_MODE: 'demo' }, fakeState);
  assert.equal(client.isPaper, false);
  assert.equal(client.baseUrl, DEMO_API_BASE);
});

test('live client cannot be built without confirmation', () => {
  assert.throws(() => new KalshiClient({ TRADING_MODE: 'live', LIVE_TRADING_CONFIRM: '' }, fakeState), /LIVE_TRADING_CONFIRM/);
});
