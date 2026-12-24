'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const PaperBroker = require('../lib/paper-broker');

const T = 'KXBTC15M-26DEC231730-30';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-'));
  const book = { [T]: { ticker: T, status: 'active', yesAskCents: 46, yesBidCents: 45, noAskCents: 55, noBidCents: 54, closeTime: 2000 } };
  const clock = { t: 1000 };
  const make = () => new PaperBroker({
    fetchMarket: async (ticker) => book[ticker] || null,
    statePath: path.join(dir, 'account.json'),
    ledgerPath: path.join(dir, 'ledger.jsonl'),
    now: () => clock.t,
    log: () => {},
  });
  const ledger = () => fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  return { dir, book, clock, make, ledger };
}

test('a restarted broker resumes the same cash, positions and orders', async () => {
  const { make, ledger } = setup();
  const a = make();
  const order = await a.placeOrder({ ticker: T, action: 'buy', side: 'yes', count: 10, yes_price: 46, client_order_id: 'c1' });
  const cashAfterBuy = a.cashCents;
  assert.ok(cashAfterBuy < 10000);

  const b = make(); // simulated restart
  assert.equal(b.cashCents, cashAfterBuy);
  assert.deepEqual(b.getPositions(), [{ ticker: T, yes_sub_total: 10, no_sub_total: 0, paper: true }]);
  assert.equal((await b.getOrder(order.order_id)).fill_count, 10);

  const types = ledger().map((e) => e.type);
  assert.deepEqual(types, ['start', 'buy', 'resume']);
  const buy = ledger()[1];
  assert.equal(buy.client_order_id, 'c1');
  assert.equal(buy.price_cents, 46);
  assert.equal(buy.close_time, 2000);
});

test('settlement pays out, is saved, and the result is logged once', async () => {
  const { make, book, clock, ledger } = setup();
  const a = make();
  await a.placeOrder({ ticker: T, action: 'buy', side: 'yes', count: 10, yes_price: 46, client_order_id: 'c1' });
  const cash = a.cashCents;

  book[T].result = 'yes';
  await a.settle(); // before close time: not even asked
  assert.equal(a.cashCents, cash);

  clock.t = 2001;
  await a.settle();
  assert.equal(a.cashCents, cash + 1000);
  await a.settle(); // nothing left to do
  assert.equal(make().cashCents, cash + 1000);

  const events = ledger().filter((e) => e.type === 'settle' || e.type === 'result');
  assert.deepEqual(events.map((e) => e.type), ['settle', 'result']);
  assert.equal(events[0].payout_cents, 1000);
});

test('the market result is still logged after the position was sold', async () => {
  const { make, book, clock, ledger } = setup();
  const a = make();
  await a.placeOrder({ ticker: T, action: 'buy', side: 'yes', count: 10, yes_price: 46, client_order_id: 'c1' });
  await a.placeOrder({ ticker: T, action: 'sell', side: 'yes', count: 10, yes_price: 45, client_order_id: 'c2' });
  assert.deepEqual(a.getPositions(), []);

  book[T].result = 'no';
  clock.t = 2001;
  await a.settle();
  const tail = ledger().slice(-1)[0];
  assert.deepEqual({ type: tail.type, ticker: tail.ticker, result: tail.result }, { type: 'result', ticker: T, result: 'no' });
});

test('an unreadable account file stops startup instead of resetting to $100', () => {
  const { dir, make } = setup();
  fs.writeFileSync(path.join(dir, 'account.json'), '{ not json');
  assert.throws(() => make(), /unreadable/);
});

test('without paths nothing is written to disk', async () => {
  const broker = new PaperBroker({ fetchMarket: async () => null, log: () => {} });
  assert.equal(broker.statePath, null);
  assert.equal(broker.ledgerPath, null);
});
