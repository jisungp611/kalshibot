'use strict';

/**
 * Capture file writing and reading, plain (.jsonl) or gzip (.jsonl.gz).
 *
 * The gzip writer flushes on a timer (Z_SYNC_FLUSH), so if the process is
 * killed, everything up to the last flush is still readable. The reader uses
 * the same flush mode at end of input, so it tolerates such a truncated file
 * instead of throwing "unexpected end of file".
 */

const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');
const { EventEmitter } = require('events');

const isGzipPath = p => /\.gz$/i.test(String(p));

/**
 * Returns a writable-like object: write(chunk) -> boolean, 'drain' and
 * 'error' events, end(callback) that fires once the file is fully closed.
 */
function createCaptureWriter(filePath, { flushIntervalMs = 5000 } = {}) {
  const file = fs.createWriteStream(filePath, { flags: 'wx' });
  if (!isGzipPath(filePath)) {
    const plain = new EventEmitter();
    plain.write = chunk => file.write(chunk);
    plain.end = cb => { file.end(); file.once('close', () => cb && cb()); };
    file.on('drain', () => plain.emit('drain'));
    file.on('error', err => plain.emit('error', err));
    return plain;
  }

  const gzip = zlib.createGzip({ level: 6 });
  gzip.pipe(file);
  const writer = new EventEmitter();
  let timer = null;
  if (flushIntervalMs > 0) {
    timer = setInterval(() => gzip.flush(zlib.constants.Z_SYNC_FLUSH), flushIntervalMs);
    if (timer.unref) timer.unref();
  }
  writer.write = chunk => gzip.write(chunk);
  writer.end = cb => {
    if (timer) clearInterval(timer);
    gzip.end();
    file.once('close', () => cb && cb());
  };
  gzip.on('drain', () => writer.emit('drain'));
  gzip.on('error', err => writer.emit('error', err));
  file.on('error', err => writer.emit('error', err));
  return writer;
}

/** readline interface over a capture file, decompressing .gz transparently. */
function openCaptureLines(filePath) {
  const source = fs.createReadStream(filePath);
  let input = source;
  if (isGzipPath(filePath)) {
    const gunzip = zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH });
    source.on('error', err => gunzip.destroy(err));
    input = source.pipe(gunzip);
  } else {
    source.setEncoding('utf8');
  }
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  // Await finished(lines.captureInput) after reading so read errors surface.
  lines.captureInput = input;
  return lines;
}

/** Strips .jsonl or .jsonl.gz to build sibling output file names. */
function captureStem(filePath) {
  return String(filePath).replace(/\.jsonl(\.gz)?$/i, '');
}

module.exports = { createCaptureWriter, openCaptureLines, captureStem, isGzipPath };
