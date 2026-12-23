# Kalshi event-market history capture

This collector records real Kalshi event-market order-book snapshots and deltas, public trades, market metadata and outcomes, plus Binance BTC best-bid/ask observations for the existing `KXBTC15M` strategy. It is data-only: it has no order placement, amendment, or cancellation path.

## Configure credentials locally

Use a Kalshi API key and private key on the machine that will run the collector. Keep both in a local `.env` or an untracked secret store; never commit them or paste the private key into chat.

```dotenv
KALSHI_API_KEY=your-key-id
KALSHI_PRIVATE_KEY_PATH=./kalshi_private_key.pem
KALSHI_API_BASE=https://external-api.kalshi.com
```

The key must have permission to read market data and establish an authenticated WebSocket. The collector only calls market discovery and market-detail GET endpoints and subscribes to the `orderbook_delta` and `trade` channels. It does not call portfolio order endpoints.

## Run

```bash
node scripts/capture-kalshi-history.js
```

By default it captures `KXBTC15M` and BTC/USDT quotes continuously into gzip-compressed files named `data/captures/kalshi-KXBTC15M-<start time>.jsonl.gz`. Stop with Ctrl+C. Optional settings:

```dotenv
CAPTURE_SERIES_TICKER=KXBTC15M
CAPTURE_BINANCE_SYMBOL=btcusdt
CAPTURE_DISCOVERY_INTERVAL_MS=10000
CAPTURE_OUTPUT_DIR=./data/captures
CAPTURE_DURATION_MINUTES=0
CAPTURE_COMPRESS=true            # false writes plain .jsonl
CAPTURE_QUOTE_DEPTH=5            # book levels per side kept in derived_quote rows
CAPTURE_QUOTE_HEARTBEAT_MS=1000  # max one derived_quote/s when only sizes change
# CAPTURE_BINANCE_WS_BASE=wss://stream.binance.us:9443/ws   # pin one Binance endpoint
```

### Data volume and compression

Kalshi's BTC books are very active: market makers update quotes from about 100 to 900 times a second. Raw order-book messages are always captured in full, because replays rebuild the exact book from them. To keep files manageable:

- `derived_quote` rows are a convenience summary only: best bid/ask plus the top `CAPTURE_QUOTE_DEPTH` levels per side, written when any best price changes and otherwise at most once per `CAPTURE_QUOTE_HEARTBEAT_MS`. Writing the whole ladder after every delta, as earlier versions did, reached about 20 MB/s.
- Files are gzip-compressed and flushed every 5 seconds, so a killed process loses at most a few seconds. A test run measured 6.6 MB of data per 2 minutes, stored as about 0.36 MB (roughly 260 MB a day at that rate; expect more around market opens and closes).
- The replay (`npm run capture:replay`) and paper simulator (`npm run capture:simulate`) read `.jsonl` and `.jsonl.gz` files directly. To inspect one by hand: `node -e "require('zlib').gunzip(require('fs').readFileSync(process.argv[1]),(e,b)=>process.stdout.write(b))" file.jsonl.gz | more`.

### Binance in the US and other blocked regions

Binance's global stream refuses connections from some locations, including the United States, with HTTP 451. By default the collector tries global Binance first and, once it is blocked, switches to Binance.US for the rest of the run, logging an `endpoint_switched` connection event. Every `binance_book_ticker` row records its source in `payload.exchange` (`binance` or `binance_us`). Binance.US is a separate, thinner market whose BTC/USDT quotes track global Binance closely but not exactly; keep that in mind when comparing captures from different locations. Set `CAPTURE_BINANCE_WS_BASE` to pin a single endpoint.

### Each run has a size limit

A run stops cleanly after writing `CAPTURE_MAX_BYTES` of data, counted before compression (default 2 GiB when compressing, about 100–200 MB on disk; 128 MiB for plain files), or when free disk falls to `CAPTURE_DISK_RESERVE_BYTES`. For collection over days or weeks, restart it automatically: each restart writes a new file. On Railway, set the restart policy to **Always** (see the Railway guide). On Windows, use the included loop script. It checks `.env` and the key file first, starts a new run after each clean stop, retries after other failures, and stops on configuration errors:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\run-capture-loop.ps1
```

On macOS or Linux: `while true; do npm run capture:markets || sleep 55; sleep 5; done`

`CAPTURE_DURATION_MINUTES=0` means keep running until stopped. When running locally, keep the computer awake and process running for continuous coverage. For a cloud worker, follow [the Railway deployment guide](railway-market-capture.md). The collector reconnects to both WebSockets after disconnects and records connection errors and gaps.

## Event format

Each NDJSON row has a `schema_version`, event `type`, UTC millisecond timestamps, and a `payload`. Event types include:

- `market_metadata` and `market_settlement`
- `kalshi_ws` with the untouched Kalshi snapshot, delta, or trade message, including exchange sequence IDs and source timestamps when provided
- `derived_quote` with best YES/NO bid and ask plus the top levels per side, reconstructed from the latest valid order-book state (throttled; see above)
- `binance_book_ticker` with Binance best bid/ask and sizes
- `sequence_gap`, `connection`, and `capture_error` diagnostics

The collector marks sequence gaps and requests a fresh book snapshot. A replay must treat the book as invalid between a gap and its replacement snapshot; it must not fill orders from a stale reconstructed book. Binance observations are a BTC spot proxy, not Kalshi's settlement benchmark. Where a captured quote is within 2.5 seconds of a market's scheduled open, the metadata row records it as a candidate open reference; otherwise that reference remains null and the market must be excluded from strategies that require an opening price.

These files build a prospective high-resolution dataset from the time capture begins. They do not backfill historical order-book depth, queue position, or missed data during downtime. Preserve the files and share a sample before relying on them for a backtest. Historical Kalshi trade and settlement endpoints or a Lychee export can extend event/outcome analysis, but trades alone cannot reconstruct the order book.
