'use strict';

/**
 * Binance WebSocket endpoints for BTC reference quotes.
 *
 * Binance's global exchange refuses connections from some locations,
 * including the United States, with HTTP 451. Binance.US serves the same
 * stream format. Without an explicit override, the capture tries the global
 * endpoint first and permanently switches to Binance.US once it is blocked.
 *
 * Note: Binance.US is a separate, thinner market. Its BTC/USDT quotes track
 * global Binance closely but are not identical, so every captured quote
 * records which exchange it came from.
 */

const BINANCE_WS_ENDPOINTS = [
  { exchange: 'binance', base: 'wss://stream.binance.com:9443/ws' },
  { exchange: 'binance_us', base: 'wss://stream.binance.us:9443/ws' },
];

// 451: unavailable for legal reasons (geo-block). 403: also seen for blocked regions.
const BLOCKED_STATUS = new Set([403, 451]);

function binanceEndpoints(env = process.env) {
  const override = env.CAPTURE_BINANCE_WS_BASE ? String(env.CAPTURE_BINANCE_WS_BASE).trim().replace(/\/+$/, '') : '';
  if (override) {
    const known = BINANCE_WS_ENDPOINTS.find(e => e.base === override);
    return [{ exchange: known ? known.exchange : 'custom', base: override }];
  }
  return BINANCE_WS_ENDPOINTS.map(e => ({ ...e }));
}

function bookTickerUrl(endpoint, symbol) {
  return `${endpoint.base}/${String(symbol).toLowerCase()}@bookTicker`;
}

/** Status code from a ws handshake error such as "Unexpected server response: 451". */
function handshakeStatus(error) {
  const match = /Unexpected server response: (\d{3})/.exec(error && error.message ? error.message : '');
  return match ? Number(match[1]) : null;
}

function isGeoBlocked(error) {
  return BLOCKED_STATUS.has(handshakeStatus(error));
}

module.exports = { BINANCE_WS_ENDPOINTS, binanceEndpoints, bookTickerUrl, handshakeStatus, isGeoBlocked };
