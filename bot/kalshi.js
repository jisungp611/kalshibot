const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const { resolveTradingMode } = require('../lib/trading-mode');
const PaperBroker = require('../lib/paper-broker');
const { parseMarketPrices } = require('../lib/kalshi-market-prices');

class KalshiClient {
  constructor(config, state) {
    this.config = config;
    this.state = state;
    this.privateKeyPem = null;
    // Config values win over the environment so callers (e.g. the read-only
    // capture script) can pin a mode. Throws on an invalid or unconfirmed mode.
    this.tradingMode = resolveTradingMode({
      TRADING_MODE: config.TRADING_MODE ?? process.env.TRADING_MODE,
      LIVE_TRADING_CONFIRM: config.LIVE_TRADING_CONFIRM ?? process.env.LIVE_TRADING_CONFIRM,
      KALSHI_API_BASE: config.KALSHI_API_BASE,
    });
    this.baseUrl = this.tradingMode.apiBase;
    this.paper = null;
    if (this.tradingMode.mode === 'paper') {
      const startingBalance = Number(config.PAPER_STARTING_BALANCE ?? process.env.PAPER_STARTING_BALANCE ?? 100);
      this.paper = new PaperBroker({
        fetchMarket: (ticker) => this.fetchMarket(ticker),
        startingBalanceDollars: startingBalance,
        feeRate: Number(config.KALSHI_TAKER_FEE_RATE ?? process.env.KALSHI_TAKER_FEE_RATE ?? 0.07),
        // Only the trading server sets these; other callers (capture, tests)
        // get a throwaway in-memory account and never touch the saved one.
        statePath: config.PAPER_STATE_PATH || null,
        ledgerPath: config.PAPER_LEDGER_PATH || null,
      });
    }
  }

  get isPaper() {
    return this.paper !== null;
  }

  loadPrivateKey() {
    if (!this.privateKeyPem) {
      // Support base64-encoded key from env var (for Vercel/serverless)
      if (process.env.KALSHI_PRIVATE_KEY_BASE64) {
        this.privateKeyPem = Buffer.from(process.env.KALSHI_PRIVATE_KEY_BASE64, 'base64').toString('utf8');
      } else {
        const keyPath = this.config.KALSHI_PRIVATE_KEY_PATH || './kalshi_private_key.pem';
        if (!fs.existsSync(keyPath)) {
          throw new Error(`Private key not found: ${keyPath}. Set KALSHI_PRIVATE_KEY_BASE64 env var for serverless deployments.`);
        }
        this.privateKeyPem = fs.readFileSync(keyPath, 'utf8');
      }
    }
    return this.privateKeyPem;
  }

  generateAuth(method, apiPath) {
    const pem = this.loadPrivateKey();
    const timestampMs = Date.now().toString();
    const pathWithoutQuery = apiPath.split('?')[0];
    const message = timestampMs + method + pathWithoutQuery;

    const sign = crypto.createSign('RSA-SHA256');
    sign.update(message);
    sign.end();

    const signature = sign.sign({
      key: pem,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
    }, 'base64');

    return {
      headers: {
        'Content-Type': 'application/json',
        'KALSHI-ACCESS-KEY': this.config.KALSHI_API_KEY,
        'KALSHI-ACCESS-SIGNATURE': signature,
        'KALSHI-ACCESS-TIMESTAMP': timestampMs,
      },
    };
  }

  async get(apiPath) {
    const auth = this.generateAuth('GET', apiPath);
    return axios.get(`${this.baseUrl}${apiPath}`, { ...auth, timeout: 8000 });
  }

  _assertCanSend(method, apiPath) {
    // Defense in depth: paper mode must never write to the exchange, even if
    // some caller bypasses placeOrder()/cancelOrder().
    if (this.isPaper && apiPath.includes('/portfolio/')) {
      throw new Error(`Refusing ${method} ${apiPath}: TRADING_MODE=paper never sends orders to Kalshi`);
    }
  }

  async post(apiPath, body) {
    this._assertCanSend('POST', apiPath);
    const auth = this.generateAuth('POST', apiPath);
    return axios.post(`${this.baseUrl}${apiPath}`, body, { ...auth, timeout: 8000 });
  }

  async delete(apiPath) {
    this._assertCanSend('DELETE', apiPath);
    const auth = this.generateAuth('DELETE', apiPath);
    return axios.delete(`${this.baseUrl}${apiPath}`, { ...auth, timeout: 8000 });
  }

  async fetchBalance() {
    try {
      const resp = this.isPaper
        ? { data: await this.paper.getBalance() }
        : await this.get('/trade-api/v2/portfolio/balance');
      const totalCents = resp.data.balance;
      const reservedCents = resp.data.payout || 0;

      const balance = {
        total: totalCents / 100,
        available: (totalCents - reservedCents) / 100,
        reserved: reservedCents / 100,
      };

      this.state.updateBalance(balance);
      this.state.updateKalshiConnection(true);
      return balance;
    } catch (error) {
      this.state.updateKalshiConnection(false);
      throw error;
    }
  }

  async discoverMarkets(seriesTicker) {
    const apiPath = `/trade-api/v2/markets?series_ticker=${seriesTicker}&limit=20&status=open`;
    const resp = await this.get(apiPath);
    return resp.data.markets || [];
  }

  async fetchMarket(ticker) {
    try {
      const resp = await this.get(`/trade-api/v2/markets/${ticker}`);
      const m = resp.data.market;
      return {
        ticker: m.ticker,
        status: m.status,
        result: m.result,
        ...parseMarketPrices(m),
        openTime: new Date(m.open_time).getTime(),
        closeTime: new Date(m.close_time).getTime(),
      };
    } catch (error) {
      if (error.response?.status === 404) return null;
      throw error;
    }
  }

  async placeOrder(orderData) {
    if (this.isPaper) return this.paper.placeOrder(orderData);
    const resp = await this.post('/trade-api/v2/portfolio/orders', orderData);
    return resp.data.order;
  }

  async getOrder(orderId) {
    if (this.isPaper) return this.paper.getOrder(orderId);
    const resp = await this.get(`/trade-api/v2/portfolio/orders/${orderId}`);
    return resp.data.order;
  }

  async cancelOrder(orderId) {
    if (this.isPaper) return this.paper.cancelOrder(orderId);
    const resp = await this.delete(`/trade-api/v2/portfolio/orders/${orderId}`);
    return resp.data;
  }

  // Fetch actual positions from Kalshi (for reconciliation on startup)
  async fetchPositions(seriesTicker) {
    if (this.isPaper) return this.paper.getPositions(seriesTicker);
    try {
      // Fetch ALL unsettled positions (ticker filter requires exact market ticker, not series)
      const apiPath = `/trade-api/v2/portfolio/positions?settlement_status=unsettled&limit=200`;
      const resp = await this.get(apiPath);
      const all = resp.data.market_positions || [];
      // Filter client-side to our series only
      return all.filter(p => p.ticker && p.ticker.startsWith(seriesTicker));
    } catch (error) {
      console.error('[Kalshi] Failed to fetch positions:', error.message);
      return [];
    }
  }

  // Sell existing position (for take-profit before settlement)
  async sellPosition(ticker, side, count, priceCents) {
    const orderData = {
      ticker,
      action: 'sell',
      side,
      count,
      type: 'limit',
      client_order_id: `sell-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
    };

    if (side === 'yes') orderData.yes_price = priceCents;
    else orderData.no_price = priceCents;

    return this.placeOrder(orderData);
  }
}

module.exports = KalshiClient;
