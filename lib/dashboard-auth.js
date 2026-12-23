'use strict';

/**
 * Dashboard access control.
 *
 * - The server listens on 127.0.0.1 unless HOST says otherwise, so by default
 *   only this computer can reach it.
 * - Every /api route except /api/health, and every Socket.io connection, must
 *   present the dashboard token (Authorization: Bearer <token>, the
 *   X-Dashboard-Token header, or Socket.io auth.token).
 * - Browser requests from other websites are refused by Origin check. The
 *   token travels in a header, never a cookie, so a page on another site
 *   can't make the browser send it.
 *
 * DASHBOARD_TOKEN sets the token. If it is unset and the server only listens
 * on loopback, a random token is generated at each start and printed in the
 * dashboard link. Listening on any other address requires DASHBOARD_TOKEN.
 */

const crypto = require('crypto');

const MIN_TOKEN_LENGTH = 16;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.has(String(host || '').trim().toLowerCase());
}

function resolveDashboardAuth(env = process.env, randomBytes = crypto.randomBytes) {
  const host = env.HOST && String(env.HOST).trim() ? String(env.HOST).trim() : '127.0.0.1';
  const configured = env.DASHBOARD_TOKEN == null ? '' : String(env.DASHBOARD_TOKEN).trim();

  if (configured) {
    if (configured.length < MIN_TOKEN_LENGTH) {
      throw new Error(`DASHBOARD_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters.`);
    }
    return { host, token: configured, generated: false };
  }
  if (!isLoopbackHost(host)) {
    throw new Error(`HOST=${host} exposes the dashboard beyond this computer. Set DASHBOARD_TOKEN (at least ${MIN_TOKEN_LENGTH} characters) first.`);
  }
  return { host, token: randomBytes(24).toString('hex'), generated: true };
}

function tokenMatches(expected, provided) {
  if (typeof expected !== 'string' || typeof provided !== 'string' || !expected || !provided) return false;
  const a = crypto.createHash('sha256').update(expected).digest();
  const b = crypto.createHash('sha256').update(provided).digest();
  return crypto.timingSafeEqual(a, b);
}

function extractToken(headers = {}) {
  const auth = headers.authorization || headers.Authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const custom = headers['x-dashboard-token'];
  return typeof custom === 'string' ? custom.trim() : '';
}

/**
 * A browser always sends Origin on cross-site requests and WebSocket
 * handshakes. Requests without Origin (curl, scripts) are allowed here and
 * still need the token.
 */
function isAllowedOrigin(origin, hostHeader) {
  if (!origin) return true;
  if (!hostHeader) return false;
  try {
    const url = new URL(origin);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.host === String(hostHeader).toLowerCase();
  } catch {
    return false;
  }
}

/** Express middleware for protected routes. */
function requireDashboardAuth(token) {
  return (req, res, next) => {
    if (!isAllowedOrigin(req.headers.origin, req.headers.host)) {
      return res.status(403).json({ error: 'forbidden_origin' });
    }
    if (!tokenMatches(token, extractToken(req.headers))) {
      return res.status(401).json({ error: 'unauthorized' });
    }
    return next();
  };
}

/** Socket.io `allowRequest` hook: rejects cross-site handshakes. */
function socketAllowRequest(req, callback) {
  callback(null, isAllowedOrigin(req.headers.origin, req.headers.host));
}

/** Socket.io `io.use` middleware: requires the token in handshake auth. */
function socketRequireToken(token) {
  return (socket, next) => {
    const provided = socket.handshake?.auth?.token;
    if (tokenMatches(token, typeof provided === 'string' ? provided : '')) return next();
    return next(new Error('unauthorized'));
  };
}

/**
 * For Vercel serverless routes, which have no shared server process. Fails
 * closed: without a configured DASHBOARD_TOKEN, every request is refused.
 * Returns true when the request may proceed; otherwise it has already replied.
 */
function checkServerlessAuth(req, res, env = process.env) {
  const token = env.DASHBOARD_TOKEN ? String(env.DASHBOARD_TOKEN).trim() : '';
  if (token.length < MIN_TOKEN_LENGTH) {
    res.status(503).json({ error: 'dashboard_token_not_configured' });
    return false;
  }
  if (!isAllowedOrigin(req.headers.origin, req.headers.host)) {
    res.status(403).json({ error: 'forbidden_origin' });
    return false;
  }
  if (!tokenMatches(token, extractToken(req.headers))) {
    res.status(401).json({ error: 'unauthorized' });
    return false;
  }
  return true;
}

module.exports = {
  checkServerlessAuth,
  MIN_TOKEN_LENGTH,
  isLoopbackHost,
  resolveDashboardAuth,
  tokenMatches,
  extractToken,
  isAllowedOrigin,
  requireDashboardAuth,
  socketAllowRequest,
  socketRequireToken,
};
