# Paper trading run

Paper mode trades against real Kalshi prices with a simulated account. Nothing
is sent to Kalshi.

## Start it (Windows)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\run-paper-bot.ps1
```

Or `npm run paper`. The script:

- restarts the server if it crashes or exits (60 s pause after a crash on
  startup, 10 s otherwise). Ctrl+C stops it.
- refuses to run unless `TRADING_MODE=paper`. Demo and live are always started
  by hand.

Set these in `.env`:

| Setting | Effect |
|---|---|
| `PAPER_AUTOSTART=true` | Start trading when the server starts, without the dashboard toggle. Ignored in demo and live. |
| `DASHBOARD_TOKEN=<16+ chars>` | A fixed dashboard token, so the link `http://localhost:3333/#token=<token>` keeps working after restarts. |
| `PAPER_STARTING_BALANCE` | Cash for a **new** paper account only. |

## What survives a restart

- `data/paper/account.json`: paper cash, open positions and the last 24 hours of
  orders. Written after every change. Delete it to start a new account.
- `data/paper/ledger.jsonl`: one line per buy, sell, settlement and market
  result. Never rewritten; the report reads it.
- `data/state.json`: the bot's own view (positions, dashboard stats). On start,
  settlement checks are re-armed for every restored position.

## Daily report

```powershell
npm run report
```

The report shows these figures for today and for all time:

- trades, win rate, and profit **after all fees** (the dashboard's P&L leaves fees out)
- average win vs. average loss
- worst drop from a peak

It also shows:

- **Calibration:** when the model said the side it bought had an X% chance,
  how often that side actually won. The Brier score compares the model with
  the market's own price. If the model doesn't score lower than the price, it
  isn't adding information.
- **Go / no-go** for small live trades: 300+ settled trades, profitable after
  fees, model within 5 points of reality, model beats the market price, worst
  drop under 25%.

Paper fills are optimistic: every order fills in full at the best price, with
no delay and no other traders competing. Treat a GO as "worth trying with
tiny real stakes", not as proof.
