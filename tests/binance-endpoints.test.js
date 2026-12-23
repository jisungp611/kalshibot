'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { binanceEndpoints, bookTickerUrl, handshakeStatus, isGeoBlocked } = require('../lib/binance-endpoints');

test('defaults to global Binance, then Binance.US', () => {
  const list = binanceEndpoints({});
  assert.deepEqual(list.map(e => e.exchange), ['binance', 'binance_us']);
  assert.equal(bookTickerUrl(list[1], 'BTCUSDT'), 'wss://stream.binance.us:9443/ws/btcusdt@bookTicker');
});

test('an override pins a single endpoint and labels known ones', () => {
  assert.deepEqual(binanceEndpoints({ CAPTURE_BINANCE_WS_BASE: 'wss://stream.binance.us:9443/ws/' }),
    [{ exchange: 'binance_us', base: 'wss://stream.binance.us:9443/ws' }]);
  assert.deepEqual(binanceEndpoints({ CAPTURE_BINANCE_WS_BASE: 'wss://example.test/ws' }),
    [{ exchange: 'custom', base: 'wss://example.test/ws' }]);
});

test('recognizes geo-block handshake failures only', () => {
  assert.equal(handshakeStatus(new Error('Unexpected server response: 451')), 451);
  assert.equal(isGeoBlocked(new Error('Unexpected server response: 451')), true);
  assert.equal(isGeoBlocked(new Error('Unexpected server response: 403')), true);
  assert.equal(isGeoBlocked(new Error('Unexpected server response: 502')), false);
  assert.equal(isGeoBlocked(new Error('getaddrinfo ENOTFOUND stream.binance.com')), false);
  assert.equal(isGeoBlocked(undefined), false);
});
