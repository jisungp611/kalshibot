'use strict';

/**
 * Turns the paper ledger (data/paper/ledger.jsonl, written by PaperBroker)
 * into performance numbers. Pure functions: scripts/paper-report.js does I/O.
 *
 * A "trade" is everything the bot did on one market and side: its buys, any
 * sells (take-profit exits), and the settlement payout. It counts once the
 * market's result is known. P&L includes every fee.
 */

const GO_RULES = {
  minTrades: 300,
  maxCalibrationGapPts: 5,
  maxDrawdownPct: 25,
};

function groupTrades(events) {
  const trades = new Map();
  const results = new Map(); // ticker -> { result, ts }
  for (const e of events) {
    if (e.type === 'result') { results.set(e.ticker, { result: e.result, ts: e.ts }); continue; }
    if (!['buy', 'sell', 'settle'].includes(e.type)) continue;
    const key = `${e.ticker}:${e.side}`;
    if (!trades.has(key)) {
      trades.set(key, { ticker: e.ticker, side: e.side, buys: [], sells: [], settle: null, firstTs: e.ts });
    }
    const t = trades.get(key);
    if (e.type === 'buy') t.buys.push(e);
    else if (e.type === 'sell') t.sells.push(e);
    else t.settle = e;
  }

  const out = [];
  for (const t of trades.values()) {
    const r = results.get(t.ticker);
    const bought = t.buys.reduce((n, b) => n + b.count, 0);
    const buyCost = t.buys.reduce((n, b) => n + b.price_cents * b.count + (b.fee_cents || 0), 0);
    const sellNet = t.sells.reduce((n, s) => n + s.price_cents * s.count - (s.fee_cents || 0), 0);
    const payout = t.settle ? t.settle.payout_cents : 0;
    const fees = [...t.buys, ...t.sells].reduce((n, x) => n + (x.fee_cents || 0), 0);
    out.push({
      ticker: t.ticker,
      side: t.side,
      closed: Boolean(r),
      result: r ? r.result : null,
      closedAt: r ? r.ts : null,
      openedAt: t.firstTs,
      contracts: bought,
      avgEntryCents: bought ? t.buys.reduce((n, b) => n + b.price_cents * b.count, 0) / bought : null,
      exit: t.settle ? 'settled' : (t.sells.length ? 'sold' : 'open'),
      feesCents: fees,
      costCents: buyCost,
      pnlCents: r ? sellNet + payout - buyCost : null,
      buys: t.buys,
    });
  }
  return out.sort((a, b) => (a.closedAt ?? Infinity) - (b.closedAt ?? Infinity) || a.openedAt - b.openedAt);
}

function summarize(trades, startingBalanceCents) {
  const closed = trades.filter((t) => t.closed);
  const wins = closed.filter((t) => t.pnlCents > 0);
  const losses = closed.filter((t) => t.pnlCents <= 0);
  const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0);
  const grossWin = sum(wins, (t) => t.pnlCents);
  const grossLoss = -sum(losses, (t) => t.pnlCents);

  // Worst drop from a peak in account value, counting closed trades in order.
  let equity = startingBalanceCents;
  let peak = equity;
  let maxDdCents = 0;
  let maxDdPct = 0;
  for (const t of closed) {
    equity += t.pnlCents;
    peak = Math.max(peak, equity);
    const dd = peak - equity;
    if (dd > maxDdCents) maxDdCents = dd;
    if (peak > 0) maxDdPct = Math.max(maxDdPct, (dd / peak) * 100);
  }

  return {
    trades: closed.length,
    open: trades.length - closed.length,
    wins: wins.length,
    losses: losses.length,
    winRate: closed.length ? wins.length / closed.length : null,
    pnlCents: sum(closed, (t) => t.pnlCents),
    feesCents: sum(closed, (t) => t.feesCents),
    avgWinCents: wins.length ? grossWin / wins.length : null,
    avgLossCents: losses.length ? -grossLoss / losses.length : null,
    bestCents: closed.length ? Math.max(...closed.map((t) => t.pnlCents)) : null,
    worstCents: closed.length ? Math.min(...closed.map((t) => t.pnlCents)) : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : null),
    soldEarly: closed.filter((t) => t.exit === 'sold').length,
    maxDrawdownCents: maxDdCents,
    maxDrawdownPct: maxDdPct,
  };
}

/**
 * Calibration: for every buy with a known result, the model's probability that
 * the side bought wins vs. how often it did. The entry price is the market's
 * own probability, so the Brier scores show whether the model beats the price.
 * `probFor(clientOrderId)` returns the model probability or null.
 */
function calibrate(trades, probFor) {
  const rows = [];
  for (const t of trades) {
    if (!t.closed) continue;
    for (const b of t.buys) {
      const p = probFor(b.client_order_id);
      rows.push({ model: Number.isFinite(p) ? p : null, market: b.price_cents / 100, won: t.result === t.side ? 1 : 0 });
    }
  }
  const scored = rows.filter((r) => r.model !== null);
  const buckets = [];
  for (let lo = 0; lo < 1; lo += 0.1) {
    const hi = lo + 0.1;
    const inB = scored.filter((r) => r.model >= lo && (r.model < hi || (hi >= 1 && r.model <= 1)));
    if (!inB.length) continue;
    buckets.push({
      lo, hi, n: inB.length,
      predicted: inB.reduce((n, r) => n + r.model, 0) / inB.length,
      actual: inB.reduce((n, r) => n + r.won, 0) / inB.length,
      marketPrice: inB.reduce((n, r) => n + r.market, 0) / inB.length,
    });
  }
  const brier = (xs, f) => (xs.length ? xs.reduce((n, r) => n + (f(r) - r.won) ** 2, 0) / xs.length : null);
  const n = scored.length;
  const predicted = n ? scored.reduce((s, r) => s + r.model, 0) / n : null;
  const actual = n ? scored.reduce((s, r) => s + r.won, 0) / n : null;
  return {
    entries: rows.length,
    scored: n,
    predicted,
    actual,
    gapPts: n ? (predicted - actual) * 100 : null,
    brierModel: brier(scored, (r) => r.model),
    brierMarket: brier(scored, (r) => r.market),
    buckets,
  };
}

function goNoGo(summary, calibration) {
  const checks = [
    { name: `At least ${GO_RULES.minTrades} settled trades`, pass: summary.trades >= GO_RULES.minTrades, value: `${summary.trades}` },
    { name: 'Profitable after fees', pass: summary.pnlCents > 0, value: dollars(summary.pnlCents) },
    {
      name: `Model within ${GO_RULES.maxCalibrationGapPts} pts of reality`,
      pass: calibration.gapPts !== null && Math.abs(calibration.gapPts) <= GO_RULES.maxCalibrationGapPts,
      value: calibration.gapPts === null ? 'no data' : `${calibration.gapPts >= 0 ? '+' : ''}${calibration.gapPts.toFixed(1)} pts`,
    },
    {
      name: 'Model beats the market price (lower Brier)',
      pass: calibration.brierModel !== null && calibration.brierModel < calibration.brierMarket,
      value: calibration.brierModel === null ? 'no data' : `${calibration.brierModel.toFixed(3)} vs ${calibration.brierMarket.toFixed(3)}`,
    },
    { name: `Worst drop under ${GO_RULES.maxDrawdownPct}%`, pass: summary.maxDrawdownPct < GO_RULES.maxDrawdownPct, value: `${summary.maxDrawdownPct.toFixed(1)}%` },
  ];
  return { checks, go: checks.every((c) => c.pass) };
}

function dollars(cents) {
  if (cents === null || cents === undefined) return '-';
  const sign = cents < 0 ? '-' : '';
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

function localDay(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function byDay(trades) {
  const days = new Map();
  for (const t of trades) {
    if (!t.closed) continue;
    const k = localDay(t.closedAt);
    const d = days.get(k) || { day: k, trades: 0, wins: 0, pnlCents: 0 };
    d.trades += 1;
    if (t.pnlCents > 0) d.wins += 1;
    d.pnlCents += t.pnlCents;
    days.set(k, d);
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}

module.exports = { GO_RULES, groupTrades, summarize, calibrate, goNoGo, byDay, dollars, localDay };
