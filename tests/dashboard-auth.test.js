'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { Server } = require('socket.io');
const {
  resolveDashboardAuth,
  tokenMatches,
  extractToken,
  isAllowedOrigin,
  requireDashboardAuth,
  socketAllowRequest,
  socketRequireToken,
  checkServerlessAuth,
} = require('../lib/dashboard-auth');

const TOKEN = 'test-token-0123456789abcdef';

test('defaults to loopback with a generated token', () => {
  const auth = resolveDashboardAuth({}, () => Buffer.alloc(24, 7));
  assert.equal(auth.host, '127.0.0.1');
  assert.equal(auth.generated, true);
  assert.equal(auth.token, '07'.repeat(24));
});

test('uses DASHBOARD_TOKEN and rejects short ones', () => {
  assert.deepEqual(resolveDashboardAuth({ DASHBOARD_TOKEN: TOKEN }), { host: '127.0.0.1', token: TOKEN, generated: false });
  assert.throws(() => resolveDashboardAuth({ DASHBOARD_TOKEN: 'short' }), /at least 16/);
});

test('refuses a non-loopback HOST without DASHBOARD_TOKEN', () => {
  assert.throws(() => resolveDashboardAuth({ HOST: '0.0.0.0' }), /Set DASHBOARD_TOKEN/);
  assert.equal(resolveDashboardAuth({ HOST: '0.0.0.0', DASHBOARD_TOKEN: TOKEN }).host, '0.0.0.0');
  assert.equal(resolveDashboardAuth({ HOST: 'localhost' }).generated, true);
});

test('token comparison and extraction', () => {
  assert.equal(tokenMatches(TOKEN, TOKEN), true);
  assert.equal(tokenMatches(TOKEN, TOKEN + 'x'), false);
  assert.equal(tokenMatches(TOKEN, ''), false);
  assert.equal(tokenMatches('', ''), false);
  assert.equal(extractToken({ authorization: `Bearer ${TOKEN}` }), TOKEN);
  assert.equal(extractToken({ 'x-dashboard-token': TOKEN }), TOKEN);
  assert.equal(extractToken({ authorization: `Basic ${TOKEN}` }), '');
});

test('origin check allows same origin and no origin, blocks others', () => {
  assert.equal(isAllowedOrigin(undefined, 'localhost:3333'), true);
  assert.equal(isAllowedOrigin('http://localhost:3333', 'localhost:3333'), true);
  assert.equal(isAllowedOrigin('https://bot.example.com', 'bot.example.com'), true);
  assert.equal(isAllowedOrigin('https://evil.example', 'localhost:3333'), false);
  assert.equal(isAllowedOrigin('http://localhost:4444', 'localhost:3333'), false);
  assert.equal(isAllowedOrigin('null', 'localhost:3333'), false);
});

test('socket middleware requires the token', () => {
  const mw = socketRequireToken(TOKEN);
  let result;
  mw({ handshake: { auth: { token: TOKEN } } }, (err) => { result = err; });
  assert.equal(result, undefined);
  mw({ handshake: { auth: { token: 'nope' } } }, (err) => { result = err; });
  assert.equal(result.message, 'unauthorized');
  mw({ handshake: {} }, (err) => { result = err; });
  assert.equal(result.message, 'unauthorized');
});

test('serverless check fails closed without a configured token', () => {
  const res = { code: 0, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  assert.equal(checkServerlessAuth({ headers: { authorization: `Bearer ${TOKEN}` } }, res, {}), false);
  assert.equal(res.code, 503);
  assert.equal(checkServerlessAuth({ headers: {} }, res, { DASHBOARD_TOKEN: TOKEN }), false);
  assert.equal(res.code, 401);
  assert.equal(checkServerlessAuth({ headers: { authorization: `Bearer ${TOKEN}` } }, res, { DASHBOARD_TOKEN: TOKEN }), true);
});

// End-to-end against a real Express + Socket.io server wired like server.js
test('HTTP server enforces token and origin on /api and socket handshakes', async (t) => {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { allowRequest: socketAllowRequest });
  io.use(socketRequireToken(TOKEN));
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
  app.use('/api', requireDashboardAuth(TOKEN));
  let started = 0;
  app.post('/api/bot/start', (req, res) => { started++; res.json({ status: 'starting' }); });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { io.close(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;

  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  assert.equal((await fetch(`${base}/api/bot/start`, { method: 'POST' })).status, 401);
  assert.equal((await fetch(`${base}/api/bot/start`, { method: 'POST', headers: { Authorization: 'Bearer wrong-token-000000' } })).status, 401);
  assert.equal((await fetch(`${base}/api/bot/start`, {
    method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, Origin: 'https://evil.example' },
  })).status, 403);
  assert.equal(started, 0);

  const ok = await fetch(`${base}/api/bot/start`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(ok.status, 200);
  assert.equal(started, 1);

  // Socket.io handshake from another website is refused before any auth
  const crossSite = await fetch(`${base}/socket.io/?EIO=4&transport=polling`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(crossSite.status, 403);
  await crossSite.text();
  // No CORS header is granted to other origins
  const sameSite = await fetch(`${base}/socket.io/?EIO=4&transport=polling`);
  assert.equal(sameSite.status, 200);
  assert.equal(sameSite.headers.get('access-control-allow-origin'), null);
  await sameSite.text();
});
