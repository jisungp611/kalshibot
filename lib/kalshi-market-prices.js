'use strict';

/**
 * Reads prices from a Kalshi market object.
 *
 * Kalshi's API now returns prices as dollar strings (`yes_ask_dollars:
 * "0.7900"`) and has dropped the old whole-cent integers (`yes_ask: 79`).
 * KXBTC15M also uses sub-cent ticks below $0.10 and above $0.90
 * (price_level_structure "tapered_deci_cent"). This reads the new fields and
 * falls back to the old ones, so either response shape works.
 *
 * Decimal prices (yesAsk etc.) are exact. The *Cents fields are integers for
 * code that still works in cents (orders, the paper broker), rounded in the
 * conservative direction: asks (what we pay) up, bids (what we receive) down.
 */

function dollars(market, field) {
  const modern = market[`${field}_dollars`];
  if (modern !== undefined && modern !== null && modern !== '') {
    const value = Number(modern);
    return Number.isFinite(value) ? value : null;
  }
  const legacy = market[field];
  return typeof legacy === 'number' && Number.isFinite(legacy) ? legacy / 100 : null;
}

function size(market, field) {
  const value = Number(market[`${field}_size_fp`] ?? market[`${field}_size`]);
  return Number.isFinite(value) ? value : null;
}

const EPS = 1e-9;
const askCents = p => (p == null ? null : Math.ceil(p * 100 - EPS));
const bidCents = p => (p == null ? null : Math.floor(p * 100 + EPS));

function parseMarketPrices(market) {
  const yesBid = dollars(market, 'yes_bid');
  const yesAsk = dollars(market, 'yes_ask');
  const noBid = dollars(market, 'no_bid');
  const noAsk = dollars(market, 'no_ask');
  return {
    yesBid,
    yesAsk,
    noBid,
    noAsk,
    lastPrice: dollars(market, 'last_price'),
    yesBidCents: bidCents(yesBid),
    yesAskCents: askCents(yesAsk),
    noBidCents: bidCents(noBid),
    noAskCents: askCents(noAsk),
    yesBidSize: size(market, 'yes_bid'),
    yesAskSize: size(market, 'yes_ask'),
  };
}

module.exports = { parseMarketPrices };
