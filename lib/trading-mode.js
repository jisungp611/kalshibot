'use strict';

/**
 * Trading mode resolution.
 *
 *   paper (default) — real production market data, orders are simulated
 *                     locally by PaperBroker. No order ever reaches Kalshi.
 *   demo            — Kalshi's demo exchange (fake money). Real API calls,
 *                     requires demo API credentials.
 *   live            — Kalshi production with real money. Requires BOTH
 *                     TRADING_MODE=live and LIVE_TRADING_CONFIRM set to
 *                     LIVE_CONFIRM_PHRASE, so a typo or a copied .env can't
 *                     turn real trading on.
 */

const PRODUCTION_API_BASE = 'https://api.elections.kalshi.com';
const DEMO_API_BASE = 'https://demo-api.kalshi.co';
const LIVE_CONFIRM_PHRASE = 'I-ACCEPT-REAL-MONEY-RISK';
const MODES = ['paper', 'demo', 'live'];

function resolveTradingMode(env = process.env) {
  const raw = env.TRADING_MODE == null || String(env.TRADING_MODE).trim() === ''
    ? 'paper'
    : String(env.TRADING_MODE).trim().toLowerCase();

  if (!MODES.includes(raw)) {
    throw new Error(`Invalid TRADING_MODE "${env.TRADING_MODE}". Use one of: ${MODES.join(', ')}.`);
  }

  const override = env.KALSHI_API_BASE ? String(env.KALSHI_API_BASE).trim() : '';

  if (raw === 'demo') {
    if (override && override !== DEMO_API_BASE) {
      throw new Error(`TRADING_MODE=demo cannot be combined with KALSHI_API_BASE=${override}. Remove KALSHI_API_BASE to use ${DEMO_API_BASE}.`);
    }
    return { mode: 'demo', apiBase: DEMO_API_BASE, sendsRealOrders: true, realMoney: false };
  }

  if (raw === 'live') {
    if (env.LIVE_TRADING_CONFIRM !== LIVE_CONFIRM_PHRASE) {
      throw new Error(`TRADING_MODE=live requires LIVE_TRADING_CONFIRM=${LIVE_CONFIRM_PHRASE}. Real money is at risk; refusing to start.`);
    }
    if (override === DEMO_API_BASE) {
      throw new Error('TRADING_MODE=live points at the demo API. Use TRADING_MODE=demo instead.');
    }
    return { mode: 'live', apiBase: override || PRODUCTION_API_BASE, sendsRealOrders: true, realMoney: true };
  }

  return { mode: 'paper', apiBase: override || PRODUCTION_API_BASE, sendsRealOrders: false, realMoney: false };
}

function describeTradingMode(tm) {
  if (tm.mode === 'paper') return 'PAPER (simulated orders, real market data)';
  if (tm.mode === 'demo') return `DEMO (Kalshi demo exchange, ${tm.apiBase})`;
  return `LIVE — REAL MONEY (${tm.apiBase})`;
}

module.exports = {
  resolveTradingMode,
  describeTradingMode,
  PRODUCTION_API_BASE,
  DEMO_API_BASE,
  LIVE_CONFIRM_PHRASE,
  MODES,
};
