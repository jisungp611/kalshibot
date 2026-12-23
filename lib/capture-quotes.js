'use strict';

/**
 * Keeps capture `derived_quote` rows small.
 *
 * Kalshi's BTC books can change hundreds of times a second, mostly size
 * churn away from the best price. Writing the whole ladder after every delta
 * produced ~20 KB rows at ~900/s. Raw snapshots and deltas are always
 * captured in full (replays rebuild the exact book from them), so the derived
 * rows only need to be a convenient summary:
 *   - best bid/ask for YES and NO plus the top `depth` levels per side, and
 *   - one row whenever any best price changes, or at most one per
 *     `heartbeatMs` when only sizes changed.
 */

function compactQuotes(quotes, depth = 5) {
  if (!quotes) return null;
  const top = levels => (Array.isArray(levels) ? levels.slice(0, depth) : []);
  return {
    yesBid: quotes.yesBid || null,
    yesAsk: quotes.yesAsk || null,
    noBid: quotes.noBid || null,
    noAsk: quotes.noAsk || null,
    depth: {
      yesBids: top(quotes.depth && quotes.depth.yesBids),
      yesAsks: top(quotes.depth && quotes.depth.yesAsks),
      noBids: top(quotes.depth && quotes.depth.noBids),
      noAsks: top(quotes.depth && quotes.depth.noAsks),
    },
  };
}

const bestLevels = q => [q.yesBid, q.yesAsk, q.noBid, q.noAsk];
const priceKey = q => bestLevels(q).map(l => (l ? l.price : '-')).join('|');
const sizeKey = q => JSON.stringify(q.depth);

function createQuoteThrottle({ heartbeatMs = 1000 } = {}) {
  const last = new Map(); // ticker -> { price, size, at }
  return {
    /** True when this quote should be written; records it as written. */
    shouldEmit(ticker, quotes, atMs) {
      if (!quotes) return false;
      const price = priceKey(quotes);
      const size = sizeKey(quotes);
      const prev = last.get(ticker);
      const emit = !prev
        || prev.price !== price
        || (prev.size !== size && atMs - prev.at >= heartbeatMs);
      if (emit) last.set(ticker, { price, size, at: atMs });
      return emit;
    },
    /** Call when a ticker's book is discarded so its next quote is written. */
    forget(ticker) {
      last.delete(ticker);
    },
  };
}

module.exports = { compactQuotes, createQuoteThrottle };
