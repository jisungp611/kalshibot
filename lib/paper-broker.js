'use strict';

/**
 * PaperBroker — simulates Kalshi order handling locally for TRADING_MODE=paper.
 *
 * Orders are priced against the live top of book fetched through `fetchMarket`
 * (the same shape KalshiClient.fetchMarket returns). Deliberately conservative:
 *   - Limit orders are immediate-or-cancel. If the limit doesn't cross the
 *     current ask (buy) or bid (sell), the order is canceled with 0 fills.
 *     Nothing rests on a simulated book.
 *   - Fills happen at the current ask/bid, never at a better limit price.
 *   - The full quantity fills at top of book. Real depth is NOT checked, so
 *     paper results are optimistic for large orders. Keep sizes small.
 *   - Taker fees use the standard Kalshi schedule (lib/kalshi-economics).
 *   - Cash is credited at settlement, when settle() sees a yes/no result.
 *
 * Returned objects mirror the fields the engine reads from Kalshi orders
 * (order_id, status, fill_count, taker_fill_cost, taker_fees, all in cents).
 *
 * Optional persistence (both off unless a path is given):
 *   - statePath: the account (cash, positions, recent orders) is saved after
 *     every change and loaded on start, so a restart resumes the same account.
 *   - ledgerPath: every buy, sell, settlement and market result is appended as
 *     one JSON line. scripts/paper-report.js reads it.
 */

const fs = require('fs');
const path = require('path');
const { estimateTakerFeeDollars } = require('./kalshi-economics');

const ORDER_RETENTION_MS = 24 * 60 * 60 * 1000;

class PaperBroker {
  constructor({
    fetchMarket, startingBalanceDollars = 100, feeRate = 0.07,
    now = () => Date.now(), log = console.log, statePath = null, ledgerPath = null,
  } = {}) {
    if (typeof fetchMarket !== 'function') throw new Error('PaperBroker requires fetchMarket(ticker)');
    if (!Number.isFinite(startingBalanceDollars) || startingBalanceDollars < 0) {
      throw new Error(`Invalid paper starting balance: ${startingBalanceDollars}`);
    }
    this.fetchMarket = fetchMarket;
    this.feeRate = feeRate;
    this.now = now;
    this.log = log;
    this.statePath = statePath;
    this.ledgerPath = ledgerPath;
    this.startingBalanceCents = Math.round(startingBalanceDollars * 100);
    this.cashCents = this.startingBalanceCents;
    this.orders = new Map();
    this.positions = new Map(); // `${ticker}:${side}` -> { ticker, side, contracts }
    // Every ticker traded, until its result is known: ticker -> closeTime (ms or null).
    // Positions are paid from here, and the result is logged even after a full exit.
    this.watch = new Map();
    this.seq = 0;
    this._load();
  }

  _load() {
    if (!this.statePath) return;
    let saved = null;
    try {
      saved = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // A corrupt account file must not silently become a fresh $100 account.
        throw new Error(`Paper account file ${this.statePath} is unreadable: ${err.message}`);
      }
    }
    if (!saved) {
      this._ledger({ type: 'start', cash_cents: this.cashCents });
      this._save();
      return;
    }
    this.startingBalanceCents = saved.startingBalanceCents ?? this.startingBalanceCents;
    this.cashCents = saved.cashCents;
    this.seq = saved.seq || 0;
    for (const p of saved.positions || []) this.positions.set(`${p.ticker}:${p.side}`, p);
    for (const o of saved.orders || []) this.orders.set(o.order_id, o);
    for (const [ticker, closeTime] of saved.watch || []) this.watch.set(ticker, closeTime);
    for (const p of this.positions.values()) if (!this.watch.has(p.ticker)) this.watch.set(p.ticker, null);
    this._ledger({ type: 'resume', cash_cents: this.cashCents });
    this.log(`[PAPER] Resumed account: cash ${this.cashCents}c, ${this.positions.size} open position(s)`);
  }

  _save() {
    if (!this.statePath) return;
    const cutoff = this.now() - ORDER_RETENTION_MS;
    for (const [id, o] of this.orders) if (Date.parse(o.created_time) < cutoff) this.orders.delete(id);
    const data = {
      version: 1,
      savedAt: new Date(this.now()).toISOString(),
      startingBalanceCents: this.startingBalanceCents,
      cashCents: this.cashCents,
      seq: this.seq,
      positions: [...this.positions.values()],
      orders: [...this.orders.values()],
      watch: [...this.watch.entries()],
    };
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    const tmp = `${this.statePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, this.statePath); // atomic: a crash never leaves half a file
  }

  _ledger(event) {
    if (!this.ledgerPath) return;
    fs.mkdirSync(path.dirname(this.ledgerPath), { recursive: true });
    fs.appendFileSync(this.ledgerPath, JSON.stringify({ ts: this.now(), ...event }) + '\n');
  }

  _feeCents(priceCents, count) {
    return Math.round(estimateTakerFeeDollars(priceCents / 100, count, this.feeRate) * 100);
  }

  _record(orderData, fields) {
    this.seq += 1;
    const order = {
      order_id: `paper-${this.now()}-${this.seq}`,
      client_order_id: orderData.client_order_id,
      ticker: orderData.ticker,
      action: orderData.action,
      side: orderData.side,
      type: orderData.type || 'limit',
      count: orderData.count,
      yes_price: orderData.yes_price,
      no_price: orderData.no_price,
      fill_count: 0,
      remaining_count: 0,
      taker_fill_cost: 0,
      taker_fees: 0,
      created_time: new Date(this.now()).toISOString(),
      paper: true,
      ...fields,
    };
    this.orders.set(order.order_id, order);
    if (order.status === 'executed' && order.fill_count > 0) {
      this._ledger({
        type: order.action, order_id: order.order_id, client_order_id: order.client_order_id,
        ticker: order.ticker, side: order.side, count: order.fill_count,
        price_cents: order.fill_price, fee_cents: order.taker_fees,
        cash_cents: this.cashCents, close_time: this.watch.get(order.ticker) ?? null,
      });
    }
    this._save();
    return { ...order };
  }

  async placeOrder(orderData) {
    const { ticker, action, side, count } = orderData || {};
    if (!ticker || !['buy', 'sell'].includes(action) || !['yes', 'no'].includes(side)) {
      throw new Error('Paper order rejected: ticker, action (buy|sell) and side (yes|no) are required');
    }
    if (!Number.isInteger(count) || count <= 0) {
      throw new Error(`Paper order rejected: invalid count ${count}`);
    }
    const limit = side === 'yes' ? orderData.yes_price : orderData.no_price;
    if (!Number.isInteger(limit) || limit < 1 || limit > 99) {
      throw new Error(`Paper order rejected: ${side}_price must be an integer 1-99 cents, got ${limit}`);
    }

    const market = await this.fetchMarket(ticker);
    if (!market || (market.status && !['open', 'active'].includes(market.status))) {
      return this._record(orderData, { status: 'canceled', reason: 'market_not_open' });
    }

    if (action === 'buy') {
      const ask = side === 'yes' ? market.yesAskCents : market.noAskCents;
      if (!Number.isInteger(ask) || ask < 1 || ask > 99 || limit < ask) {
        return this._record(orderData, { status: 'canceled', reason: 'limit_not_marketable' });
      }
      const costCents = ask * count;
      const feeCents = this._feeCents(ask, count);
      if (costCents + feeCents > this.cashCents) {
        throw new Error(`Paper order rejected: insufficient balance (need ${costCents + feeCents}c, have ${this.cashCents}c)`);
      }
      this.cashCents -= costCents + feeCents;
      const key = `${ticker}:${side}`;
      const pos = this.positions.get(key) || { ticker, side, contracts: 0 };
      pos.contracts += count;
      this.positions.set(key, pos);
      if (!this.watch.get(ticker)) this.watch.set(ticker, Number.isFinite(market.closeTime) ? market.closeTime : null);
      this.log(`[PAPER] BUY ${side.toUpperCase()} ${ticker} x${count} @ ${ask}c (fee ${feeCents}c) | cash ${this.cashCents}c`);
      return this._record(orderData, { status: 'executed', fill_count: count, taker_fill_cost: costCents, taker_fees: feeCents, fill_price: ask });
    }

    // sell
    const key = `${ticker}:${side}`;
    const pos = this.positions.get(key);
    if (!pos || pos.contracts < count) {
      throw new Error(`Paper order rejected: cannot sell ${count} ${side} of ${ticker}, holding ${pos ? pos.contracts : 0}`);
    }
    const bid = side === 'yes' ? market.yesBidCents : market.noBidCents;
    if (!Number.isInteger(bid) || bid < 1 || bid > 99 || limit > bid) {
      return this._record(orderData, { status: 'canceled', reason: 'limit_not_marketable' });
    }
    const proceedsCents = bid * count;
    const feeCents = this._feeCents(bid, count);
    this.cashCents += proceedsCents - feeCents;
    pos.contracts -= count;
    if (pos.contracts === 0) this.positions.delete(key);
    this.log(`[PAPER] SELL ${side.toUpperCase()} ${ticker} x${count} @ ${bid}c (fee ${feeCents}c) | cash ${this.cashCents}c`);
    return this._record(orderData, { status: 'executed', fill_count: count, taker_fill_cost: proceedsCents, taker_fees: feeCents, fill_price: bid });
  }

  async getOrder(orderId) {
    const order = this.orders.get(orderId);
    if (!order) throw new Error(`Paper order not found: ${orderId}`);
    return { ...order };
  }

  async cancelOrder(orderId) {
    const order = this.orders.get(orderId);
    if (!order) throw new Error(`Paper order not found: ${orderId}`);
    // Paper orders never rest, so there is nothing left to cancel.
    return { order: { ...order } };
  }

  /**
   * Pay out positions whose markets have a yes/no result, and log the result
   * of every traded market (also ones already sold) for the report.
   * Markets are only asked about once their close time has passed.
   */
  async settle() {
    for (const p of this.positions.values()) if (!this.watch.has(p.ticker)) this.watch.set(p.ticker, null);
    let changed = false;
    for (const [ticker, closeTime] of [...this.watch]) {
      if (Number.isFinite(closeTime) && this.now() < closeTime) continue;
      let market;
      try {
        market = await this.fetchMarket(ticker);
      } catch (err) {
        continue; // try again next time
      }
      if (!market || (market.result !== 'yes' && market.result !== 'no')) continue;
      for (const side of ['yes', 'no']) {
        const key = `${ticker}:${side}`;
        const pos = this.positions.get(key);
        if (!pos) continue;
        const payout = market.result === side ? 100 * pos.contracts : 0;
        this.cashCents += payout;
        this.positions.delete(key);
        this._ledger({ type: 'settle', ticker, side, contracts: pos.contracts, result: market.result, payout_cents: payout, cash_cents: this.cashCents });
        this.log(`[PAPER] SETTLED ${ticker} ${side.toUpperCase()} x${pos.contracts} -> ${market.result.toUpperCase()} | payout ${payout}c | cash ${this.cashCents}c`);
      }
      this._ledger({ type: 'result', ticker, result: market.result });
      this.watch.delete(ticker);
      changed = true;
    }
    if (changed) this._save();
  }

  /** Same shape as Kalshi's GET /portfolio/balance response body. */
  async getBalance() {
    await this.settle();
    return { balance: this.cashCents, payout: 0 };
  }

  /** Same shape as Kalshi's market_positions entries that the engine reads. */
  getPositions(seriesTicker = '') {
    const byTicker = new Map();
    for (const pos of this.positions.values()) {
      if (seriesTicker && !pos.ticker.startsWith(seriesTicker)) continue;
      const entry = byTicker.get(pos.ticker) || { ticker: pos.ticker, yes_sub_total: 0, no_sub_total: 0, paper: true };
      entry[`${pos.side}_sub_total`] += pos.contracts;
      byTicker.set(pos.ticker, entry);
    }
    return [...byTicker.values()];
  }
}

module.exports = PaperBroker;
