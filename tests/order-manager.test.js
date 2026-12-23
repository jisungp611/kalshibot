'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('events');
const OrderManager = require('../bot/order-manager');
const PaperBroker = require('../lib/paper-broker');
const RiskManager = require('../agents/skills/trading/risk-manager');

// Minimal stand-in for BotState: the parts OrderManager and RiskManager use.
function makeState() {
  const state = new EventEmitter();
  state.pendingOrders = [];
  state.openPositions = [];
  state.balance = { total: 100, available: 100, reserved: 0 };
  state.addPendingOrder = (o) => state.pendingOrders.push(o);
  state.removePendingOrder = (id) => {
    state.pendingOrders = state.pendingOrders.filter((o) => o.orderId !== id);
  };
  state.addPosition = (p) => state.openPositions.push(p);
  return state;
}

const TICKER = 'KXBTC15M-26DEC231645-45';
const market = { ticker: TICKER, status: 'active', yesAskCents: 57, noAskCents: 44, yesBidCents: 56, noBidCents: 43 };

function pendingFrom(order, contracts) {
  return {
    orderId: order.order_id, clientOrderId: order.client_order_id,
    ticker: TICKER, signalType: 'DIRECTIONAL_YES', side: 'yes', contracts,
    fillCount: order.fill_count || 0, priceCents: 57, priceDecimal: 0.57,
    reservedCost: 0.57 * contracts, placedAt: Date.now(), closeTime: Date.now() + 60000,
    orderStatus: order.status,
  };
}

test('an order filled at placement becomes an open position', async () => {
  const broker = new PaperBroker({ fetchMarket: async () => market, log: () => {} });
  const state = makeState();
  const om = new OrderManager(broker, state, null);

  const order = await broker.placeOrder({ ticker: TICKER, action: 'buy', side: 'yes', count: 7, yes_price: 57, client_order_id: 'c1' });
  assert.equal(order.fill_count, 7);
  om.addPendingOrder(pendingFrom(order, 7));

  assert.equal(state.openPositions.length, 1);
  assert.equal(state.openPositions[0].filledContracts, 7);
  assert.ok(Math.abs(state.openPositions[0].totalCost - 3.99) < 1e-9);

  // The next poll sees status "executed": it clears the pending order and
  // does not double-count the fill.
  await om.poll();
  assert.equal(state.pendingOrders.length, 0);
  assert.equal(state.openPositions.length, 1);
  assert.equal(state.openPositions[0].filledContracts, 7);
});

test('a second signal on a contract already held is rejected', async () => {
  const broker = new PaperBroker({ fetchMarket: async () => market, log: () => {} });
  const state = makeState();
  const om = new OrderManager(broker, state, null);
  const order = await broker.placeOrder({ ticker: TICKER, action: 'buy', side: 'yes', count: 7, yes_price: 57, client_order_id: 'c1' });
  om.addPendingOrder(pendingFrom(order, 7));
  await om.poll();

  const risk = new RiskManager(); // defaults: 1 position per contract
  const verdict = risk._checkSignal({ ticker: TICKER, priceDecimal: 0.57, contracts: 8 }, state);
  assert.deepEqual(verdict, { approved: false, reason: 'per_contract_cap' });

  const other = risk._checkSignal({ ticker: 'KXBTC15M-26DEC231700-00', priceDecimal: 0.57, contracts: 1 }, state);
  assert.equal(other.approved, true);
});

test('a resting order with no fills creates no position until it fills', async () => {
  const fills = { n: 0, status: 'resting' };
  const client = { getOrder: async () => ({ fill_count: fills.n, status: fills.status }) };
  const state = makeState();
  const om = new OrderManager(client, state, null);
  om.addPendingOrder(pendingFrom({ order_id: 'o1', client_order_id: 'c1', fill_count: 0, status: 'resting' }, 5));
  assert.equal(state.openPositions.length, 0);

  fills.n = 5; fills.status = 'executed';
  await om.poll();
  assert.equal(state.openPositions.length, 1);
  assert.equal(state.openPositions[0].filledContracts, 5);
  assert.equal(state.pendingOrders.length, 0);
});
