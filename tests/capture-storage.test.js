'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createCaptureWriter, openCaptureLines, captureStem } = require('../lib/capture-file');
const { compactQuotes, createQuoteThrottle } = require('../lib/capture-quotes');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'capture-storage-'));

async function readAll(file) {
  const lines = openCaptureLines(file);
  const out = [];
  for await (const line of lines) out.push(line);
  return out;
}

function writeAll(file, lines, options) {
  return new Promise((resolve, reject) => {
    const writer = createCaptureWriter(file, options);
    writer.on('error', reject);
    for (const line of lines) writer.write(`${line}\n`);
    writer.end(resolve);
  });
}

test('gzip capture round-trips and is much smaller than the data', async () => {
  const file = path.join(tmp(), 'run.jsonl.gz');
  const lines = Array.from({ length: 2000 }, (_, i) => JSON.stringify({ type: 'kalshi_ws', seq: i, msg: { price_dollars: '0.4200', delta_fp: '1.00', side: 'yes' } }));
  await writeAll(file, lines);
  assert.deepEqual(await readAll(file), lines);
  const raw = lines.join('\n').length;
  assert.ok(fs.statSync(file).size < raw / 5, `compressed ${fs.statSync(file).size} vs raw ${raw}`);
});

test('plain .jsonl capture still works', async () => {
  const file = path.join(tmp(), 'run.jsonl');
  await writeAll(file, ['{"a":1}', '{"b":2}']);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":1}\n{"b":2}\n');
  assert.deepEqual(await readAll(file), ['{"a":1}', '{"b":2}']);
});

test('a gzip capture cut off after a flush (process killed) is still readable', async () => {
  const file = path.join(tmp(), 'killed.jsonl.gz');
  const gzip = zlib.createGzip();
  const chunks = [];
  gzip.on('data', c => chunks.push(c));
  gzip.write('{"seq":1}\n{"seq":2}\n');
  await new Promise(resolve => gzip.flush(zlib.constants.Z_SYNC_FLUSH, resolve));
  fs.writeFileSync(file, Buffer.concat(chunks)); // no gzip trailer, like a killed process
  assert.deepEqual(await readAll(file), ['{"seq":1}', '{"seq":2}']);
});

test('refuses to overwrite an existing capture file', async () => {
  const file = path.join(tmp(), 'exists.jsonl.gz');
  fs.writeFileSync(file, 'x');
  await assert.rejects(writeAll(file, ['{}']), /EEXIST/);
});

test('capture stem strips .jsonl and .jsonl.gz', () => {
  assert.equal(captureStem('/d/run.jsonl'), '/d/run');
  assert.equal(captureStem('/d/run.jsonl.gz'), '/d/run');
  assert.equal(captureStem('/d/run.JSONL.GZ'), '/d/run');
});

const ladder = n => Array.from({ length: n }, (_, i) => ({ price: 0.5 - i / 100, quantity: 10 + i }));
const quotes = (yesBidPrice = 0.42, yesBidQty = 10) => ({
  yesBid: { price: yesBidPrice, quantity: yesBidQty },
  yesAsk: { price: 0.45, quantity: 5 },
  noBid: { price: 0.55, quantity: 5 },
  noAsk: { price: 0.58, quantity: yesBidQty },
  depth: { yesBids: [{ price: yesBidPrice, quantity: yesBidQty }, ...ladder(30)], yesAsks: ladder(30), noBids: ladder(30), noAsks: ladder(30) },
});

test('compact quotes keep the best prices and only the top levels', () => {
  const q = compactQuotes(quotes(), 5);
  assert.deepEqual(q.yesBid, { price: 0.42, quantity: 10 });
  for (const side of ['yesBids', 'yesAsks', 'noBids', 'noAsks']) assert.equal(q.depth[side].length, 5);
  assert.ok(JSON.stringify(q).length < JSON.stringify(quotes()).length / 4);
  assert.equal(compactQuotes(null), null);
});

test('quote throttle writes on best-price changes and rate-limits size-only changes', () => {
  const throttle = createQuoteThrottle({ heartbeatMs: 1000 });
  const c = q => compactQuotes(q, 5);
  assert.equal(throttle.shouldEmit('T', c(quotes()), 0), true);           // first quote
  assert.equal(throttle.shouldEmit('T', c(quotes()), 10), false);         // unchanged
  assert.equal(throttle.shouldEmit('T', c(quotes(0.42, 11)), 20), false); // size only, too soon
  assert.equal(throttle.shouldEmit('T', c(quotes(0.43, 11)), 30), true);  // best price moved
  assert.equal(throttle.shouldEmit('T', c(quotes(0.43, 12)), 500), false);
  assert.equal(throttle.shouldEmit('T', c(quotes(0.43, 12)), 1031), true); // heartbeat elapsed
  assert.equal(throttle.shouldEmit('U', c(quotes()), 1032), true);        // other tickers independent
  throttle.forget('T');
  assert.equal(throttle.shouldEmit('T', c(quotes(0.43, 12)), 1033), true); // fresh book
});
