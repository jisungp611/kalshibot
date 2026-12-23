'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const PaperBroker = require('../lib/paper-broker');

function makeBroker(markets, startingBalanceDollars = 100) {
  const book = { ...markets };
  const broker = new PaperBroker({
    fetchMarket: async (ticker) => book[ticker] || null,
    startingBalanceDollars,
    now: () => 1700000000000,
    log: () => {},
  });
  return { broker, book };
}

const open = (over = {}) => ({
  status: 'active', result: '',
  yesBidCents: 48, yesAskCents: 50, noBidCents: 49, noAskCents: 51,
  ...over,
});

const buy = (side, count, price, ticker = 'KXBTC15M-T1') => ({
  ticker, action: 'buy', side, count, type: 'limit', client_order_id: 'c1',
  [`${side}_price`]: price,
});

test('marketable buy fills at the ask, charges fee, and reduces cash', async () => {
  const { broker } = makeBroker({ 'KXBTC15M-T1': open() });
  const order = await broker.placeOrder(buy('yes', 10, 55));
  assert.equal(order.status, 'executed');
  assert.equal(order.fill_count, 10);
  assert.equal(order.taker_fill_cost, 500); // filled at 50c ask, not 55c limit
  assert.equal(order.taker_fees, 18);       // ceil(0.07*10*0.5*0.5*100) = 18c
  assert.ok(order.order_id.startsWith('paper-'));
  const bal = await broker.getBalance();
  assert.equal(bal.balance, 10000 - 500 - 18);
  assert.deepEqual(await broker.getOrder(order.order_id), order);
});

test('non-marketable limit is canceled with no fill and no cash change', async () => {
  const { broker } = makeBroker({ 'KXBTC15M-T1': open() });
  const order = await broker.placeOrder(buy('no', 5, 40)); // ask is 51
  assert.equal(order.status, 'canceled');
  assert.equal(order.fill_count, 0);
  assert.equal((await broker.getBalance()).balance, 10000);
});

test('orders on missing or closed markets are canceled', async () => {
  const { broker } = makeBroker({ 'KXBTC15M-C': open({ status: 'closed' }) });
  assert.equal((await broker.placeOrder(buy('yes', 1, 60, 'KXBTC15M-NOPE'))).status, 'canceled');
  assert.equal((await broker.placeOrder(buy('yes', 1, 60, 'KXBTC15M-C'))).status, 'canceled');
});

test('rejects orders the account cannot afford', async () => {
  const { broker } = makeBroker({ 'KXBTC15M-T1': open() }, 1);
  await assert.rejects(broker.placeOrder(buy('yes', 10, 50)), /insufficient balance/);
});

test('rejects malformed orders', async () => {
  const { broker } = makeBroker({ 'KXBTC15M-T1': open() });
  await assert.rejects(broker.placeOrder({ ...buy('yes', 1, 50), count: 0 }), /invalid count/);
  await assert.rejects(broker.placeOrder({ ...buy('yes', 1, 50), yes_price: 100 }), /1-99/);
  await assert.rejects(broker.placeOrder({ ...buy('yes', 1, 50), side: 'maybe' }), /required/);
});

test('settlement pays $1 per winning contract and clears the position', async () => {
  const { broker, book } = makeBroker({ 'KXBTC15M-T1': open() });
  await broker.placeOrder(buy('yes', 4, 50)); // 200c + 7c fee
  assert.deepEqual(broker.getPositions('KXBTC15M'), [{ ticker: 'KXBTC15M-T1', yes_sub_total: 4, no_sub_total: 0, paper: true }]);

  book['KXBTC15M-T1'] = open({ status: 'settled', result: 'yes' });
  const bal = await broker.getBalance();
  assert.equal(bal.balance, 10000 - 200 - 7 + 400);
  assert.deepEqual(broker.getPositions('KXBTC15M'), []);
});

test('losing side settles to zero', async () => {
  const { broker, book } = makeBroker({ 'KXBTC15M-T1': open() });
  await broker.placeOrder(buy('no', 2, 51)); // 102c + 4c fee
  book['KXBTC15M-T1'] = open({ status: 'settled', result: 'yes' });
  assert.equal((await broker.getBalance()).balance, 10000 - 102 - 4);
});

test('sell fills at the bid only for contracts actually held', async () => {
  const { broker } = makeBroker({ 'KXBTC15M-T1': open() });
  await assert.rejects(
    broker.placeOrder({ ...buy('yes', 1, 40), action: 'sell' }),
    /cannot sell/,
  );
  await broker.placeOrder(buy('yes', 3, 50));
  const sell = await broker.placeOrder({ ...buy('yes', 3, 45), action: 'sell' });
  assert.equal(sell.status, 'executed');
  assert.equal(sell.taker_fill_cost, 144); // 3 x 48c bid
  assert.deepEqual(broker.getPositions(), []);
});
