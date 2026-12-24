#!/usr/bin/env node
'use strict';

/**
 * Daily paper-trading report.
 *
 *   npm run report            (or: node scripts/paper-report.js)
 *   node scripts/paper-report.js --json
 *
 * Reads the paper ledger and account (data/paper/) and, for calibration, the
 * model probabilities the bot logged in data/analytics.db. Read-only.
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const R = require('../lib/paper-report');

const root = path.join(__dirname, '..');
const ledgerPath = process.env.PAPER_LEDGER_PATH || path.join(root, 'data', 'paper', 'ledger.jsonl');
const accountPath = process.env.PAPER_STATE_PATH || path.join(root, 'data', 'paper', 'account.json');
const dbPath = path.join(root, 'data', 'analytics.db');
const asJson = process.argv.includes('--json');

function readLedger() {
  if (!fs.existsSync(ledgerPath)) {
    console.error(`No paper ledger yet at ${ledgerPath}. Start the paper bot and let it trade first.`);
    process.exit(1);
  }
  const events = [];
  for (const line of fs.readFileSync(ledgerPath, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { /* a line cut off by a crash */ }
  }
  return events;
}

function loadModelProbs() {
  const map = new Map();
  if (!fs.existsSync(dbPath)) return map;
  try {
    const Database = require('better-sqlite3');
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const rows = db.prepare(`
      SELECT o.client_order_id AS id, s.model_prob AS p
      FROM orders o JOIN signals s ON s.id = o.signal_id
      WHERE o.client_order_id IS NOT NULL`).all();
    for (const r of rows) map.set(r.id, r.p);
    db.close();
  } catch (err) {
    console.error(`(Calibration skipped: could not read ${dbPath}: ${err.message})`);
  }
  return map;
}

const events = readLedger();
const account = fs.existsSync(accountPath) ? JSON.parse(fs.readFileSync(accountPath, 'utf8')) : null;
const startEvent = events.find((e) => e.type === 'start');
const startingBalanceCents = account?.startingBalanceCents ?? startEvent?.cash_cents ?? 10000;
const probs = loadModelProbs();

const trades = R.groupTrades(events);
const all = R.summarize(trades, startingBalanceCents);
const today = R.localDay(Date.now());
const todays = R.summarize(trades.filter((t) => t.closed && R.localDay(t.closedAt) === today), startingBalanceCents);
const cal = R.calibrate(trades, (id) => (probs.has(id) ? probs.get(id) : null));
const verdict = R.goNoGo(all, cal);
const days = R.byDay(trades);

if (asJson) {
  console.log(JSON.stringify({ startingBalanceCents, cashCents: account?.cashCents ?? null, all, today: todays, calibration: cal, goNoGo: verdict, days }, null, 2));
  process.exit(0);
}

const $ = R.dollars;
const pct = (x) => (x === null ? '-' : `${(x * 100).toFixed(1)}%`);
const startedAt = startEvent ? new Date(startEvent.ts) : null;
const restarts = events.filter((e) => e.type === 'resume').length;

console.log('\nPAPER TRADING REPORT');
console.log('='.repeat(60));
console.log(`Account started ${startedAt ? startedAt.toLocaleString() : '?'} with ${$(startingBalanceCents)}` +
  (account ? ` | cash now ${$(account.cashCents)}` : '') + ` | restarts: ${restarts}`);
console.log(`Open now: ${all.open} trade(s) waiting for their market to settle`);

function block(title, s) {
  console.log(`\n${title}`);
  console.log('-'.repeat(60));
  if (!s.trades) { console.log('  No settled trades yet.'); return; }
  console.log(`  Trades: ${s.trades}  (${s.wins} won, ${s.losses} lost, ${s.soldEarly} sold before settlement)`);
  console.log(`  Win rate: ${pct(s.winRate)}`);
  console.log(`  Profit after fees: ${$(s.pnlCents)}   (fees paid: ${$(s.feesCents)})`);
  console.log(`  Average win: ${$(s.avgWinCents)}   Average loss: ${$(s.avgLossCents)}`);
  console.log(`  Best: ${$(s.bestCents)}   Worst: ${$(s.worstCents)}   Profit factor: ${s.profitFactor === null ? '-' : s.profitFactor === Infinity ? 'no losses' : s.profitFactor.toFixed(2)}`);
  console.log(`  Worst drop from a peak: ${$(s.maxDrawdownCents)} (${s.maxDrawdownPct.toFixed(1)}%)`);
}
block(`TODAY (${today})`, todays);
block('ALL TIME', all);

if (days.length > 1) {
  console.log('\nBY DAY');
  console.log('-'.repeat(60));
  for (const d of days) console.log(`  ${d.day}  ${String(d.trades).padStart(4)} trades  ${pct(d.wins / d.trades).padStart(6)} won  ${$(d.pnlCents).padStart(9)}`);
}

console.log('\nCALIBRATION (does the model\'s probability come true?)');
console.log('-'.repeat(60));
if (!cal.scored) {
  console.log(`  No settled entries with a logged model probability yet (${cal.entries} entries total).`);
} else {
  console.log(`  ${cal.scored} entries. Model said the side bought would win ${pct(cal.predicted)} of the time; it won ${pct(cal.actual)}.`);
  console.log('  Model range   entries   model said   actually won   market price');
  for (const b of cal.buckets) {
    console.log(`  ${Math.round(b.lo * 100)}-${Math.round(b.hi * 100)}%`.padEnd(15) + String(b.n).padStart(6) +
      pct(b.predicted).padStart(13) + pct(b.actual).padStart(15) + pct(b.marketPrice).padStart(15));
  }
  console.log(`  Brier score (lower is better): model ${cal.brierModel.toFixed(3)}, market price ${cal.brierMarket.toFixed(3)}`);
  if (cal.scored < 100) console.log('  Fewer than 100 entries: these numbers are still mostly noise.');
}

console.log('\nGO / NO-GO FOR REAL MONEY');
console.log('-'.repeat(60));
for (const c of verdict.checks) console.log(`  [${c.pass ? 'PASS' : 'FAIL'}] ${c.name}: ${c.value}`);
console.log(`\n  Verdict: ${verdict.go ? 'GO for small live trades (after the demo-exchange order check)' : 'NO-GO: keep paper trading'}\n`);
