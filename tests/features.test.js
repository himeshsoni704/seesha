'use strict';
const test = require('node:test');
const assert = require('node:assert');
const c = require('../web/content.js');
const p = require('../web/predictor.js');
const q = require('../web/quality.js');
const model = require('../web/model.js');
const vectors = require('./model_vectors.json');

const frame = paint => Uint8Array.from({length: c.WIDTH * c.HEIGHT}, (_, i) => paint(i % c.WIDTH, Math.floor(i / c.WIDTH), i));

test('labels static, typing and video frames', () => {
  const page = frame(x => x % 8 < 2 ? 0 : 255);
  const typed = page.slice().fill(128, 0, 200);
  const noise = seed => frame((x, y, i) => (i * 37 + seed * 91) % 251);
  const run = frames => { const k = new c.Classifier(); return frames.map(f => k.update(f)).pop(); };
  assert.equal(run([page, page, page, page]), 'static');
  assert.equal(run([page, typed, page, typed]), 'text');
  assert.equal(run([noise(1), noise(2), noise(3)]), 'motion');
});

test('JavaScript inference matches the trained model', () => {
  vectors.inputs.forEach((input, i) =>
    assert.ok(Math.abs(p.predict(model, input) - vectors.outputs[i]) < 1e-3, 'vector ' + i));
});

test('predictor waits for a full window and rates a collapsing link as worse', () => {
  const run = step => {
    const predictor = new p.Predictor(model);
    let out = null;
    for (let i = 0; i < p.WINDOW; i++) out = predictor.update(step(i), 3);
    return out;
  };
  const calm = run(() => ({availableMbps: 5, rttMs: 20, lossPct: 0}));
  const fading = run(i => ({availableMbps: 4.5 - i * 0.2, rttMs: 20 + i * 8, lossPct: 0}));
  assert.equal(new p.Predictor(model).update({}, 3), null);
  assert.ok(fading > calm + 0.3, `${fading} should exceed ${calm}`);
});

test('start bitrate is added to video codecs only', () => {
  const sdp = ['m=audio 9 X 111', 'a=rtpmap:111 opus/48000', 'm=video 9 X 96 102',
    'a=rtpmap:96 VP8/90000', 'a=rtpmap:102 H264/90000', 'a=fmtp:102 packetization-mode=1', ''].join('\r\n');
  const out = q.startBitrate(sdp, 3000);
  assert.ok(out.includes('a=fmtp:96 x-google-start-bitrate=3000'));
  assert.ok(out.includes('a=fmtp:102 packetization-mode=1;x-google-start-bitrate=3000'));
  assert.ok(!out.includes('fmtp:111'));
});

test('report names carry the configuration and untrusted stats are filtered', () => {
  assert.equal(q.reportName(new Date(2026, 11, 29, 16, 5, 9), '1080:30', 'H264', 'auto', 'rules', 1),
    '2026-12-29_16-05-09_1080p30_h264_auto_rules_device1.csv');
  assert.deepEqual(q.receiverColumns({width: 640, fps: 'x', evil: 1}), {rxWidth: 640});
});

test('a still screen with a low bandwidth estimate is not predicted as trouble', () => {
  const run = step => {
    const predictor = new p.Predictor(model);
    let out = null;
    for (let i = 0; i < p.WINDOW; i++) out = predictor.update(step(i), 6);
    return out;
  };
  // The estimate sinks while almost nothing is sent. Without the rule this scored above 0.9.
  const still = run(i => ({mbps: 0.05, availableMbps: 5 - i * 0.27, rttMs: 20, lossPct: 0}));
  // The same estimate with the sender filling it is a real shortage.
  const full = run(i => ({mbps: (5 - i * 0.27) * 0.9, availableMbps: 5 - i * 0.27, rttMs: 20, lossPct: 0}));
  assert.ok(still < 0.3, `still screen ${still}`);
  assert.ok(full > 0.7, `filled link ${full}`);
});
