'use strict';
const test = require('node:test');
const assert = require('node:assert');
const q = require('../web/quality.js');

const good = {lossPct: 0, rttMs: 10, encodeMs: 5, limitation: 'none'};
const lossy = {...good, lossPct: 12};
const feed = (c, v, n) => { for (let i = 0; i < n; i++) c.update(v); };

test('steps down only after three consecutive bad samples', () => {
  const c = new q.Controller(30);
  feed(c, lossy, 2); c.update(good); feed(c, lossy, 2);
  assert.equal(c.level, 0);
  c.update(lossy);
  assert.equal(c.level, 1);
});

test('recovers, then backs off when the step up fails', () => {
  const c = new q.Controller(30);
  feed(c, lossy, 3); feed(c, good, 15);
  assert.equal(c.level, 0);
  feed(c, lossy, 3);
  assert.equal(c.level, 1);
  feed(c, good, 29);
  assert.equal(c.level, 1);
  c.update(good);
  assert.equal(c.level, 0);
});

test('slow encoding and rising RTT count as bad; ladder is bounded', () => {
  const c = new q.Controller(60);
  feed(c, {...good, encodeMs: 15}, 3);
  assert.equal(c.level, 1);
  c.update(good);
  feed(c, {...good, rttMs: 400}, 100);
  assert.equal(c.level, q.ladder.length - 1);
});

const reports = (time, bytes, frames, decode) => new Map([
  ['v', {id: 'v', type: 'inbound-rtp', kind: 'video', codecId: 'c', timestamp: time,
    bytesReceived: bytes, framesDecoded: frames, totalDecodeTime: decode,
    packetsReceived: frames * 10, packetsLost: 0, framesDropped: 1}],
  ['c', {id: 'c', type: 'codec', mimeType: 'video/H264'}]
]);

test('rates and per-frame times come from counter deltas', () => {
  const first = q.sample(reports(1000, 0, 0, 0), true);
  assert.equal(first.values.mbps, null);
  const v = q.sample(reports(2000, 250000, 30, 0.15), true, first.raw).values;
  assert.deepEqual([v.codec, v.mbps, v.decodeMs, v.lossPct, v.dropped], ['H264', 2, 5, 0, 1]);
  assert.match(q.describe(v), /5 ms decode/);
});

test('CSV quotes commas', () => {
  const line = q.csv([{seconds: 1, implementation: 'a, "b"'}]).split('\n')[1];
  assert.ok(line.includes('"a, ""b"""'));
});

test('a settings sweep changes one thing at a time or tries every combination', () => {
  const each = q.sweep('each', ['H264', 'VP8']);
  assert.equal(each.length, 1 + 4 + 1 + 4 + 2); // two codecs here
  for (const plan of each.slice(1))
    assert.equal(Object.keys(plan).filter(key => plan[key] !== each[0][key]).length, 1);
  const all = q.sweep('all', ['H264', 'VP8']);
  assert.equal(all.length, 5 * 2 * 5 * 3);
  assert.equal(new Set(all.map(p => JSON.stringify(p))).size, all.length);
});
