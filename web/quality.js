'use strict';
// Pure helpers shared by the page and the Node tests: statistics, quality presets,
// adaptive control and report files.
(function (root) {
  const round = (v, d = 1) => v == null || !isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d;

  // Turn one getStats() result into a flat sample. Rates and per-frame figures are
  // computed against the previous raw counters, so they are null on the first call.
  function sample(reports, receiving, prev) {
    const list = Array.from(reports.values());
    const video = list.find(r => r.kind === 'video' &&
      r.type === (receiving ? 'inbound-rtp' : 'outbound-rtp'));
    if (!video) return null;
    const remote = list.find(r => r.type === 'remote-inbound-rtp' && r.kind === 'video');
    const transport = list.find(r => r.type === 'transport');
    const pair = transport && reports.get(transport.selectedCandidatePairId);
    const raw = {
      id: video.id, time: video.timestamp,
      bytes: (receiving ? video.bytesReceived : video.bytesSent) || 0,
      frames: (receiving ? video.framesDecoded : video.framesEncoded) || 0,
      codecTime: (receiving ? video.totalDecodeTime : video.totalEncodeTime) || 0,
      buffered: video.jitterBufferDelay || 0, emitted: video.jitterBufferEmittedCount || 0,
      lost: video.packetsLost || 0, received: video.packetsReceived || 0,
      qp: video.qpSum || 0,
      gap: video.totalInterFrameDelay || 0, gapSquared: video.totalSquaredInterFrameDelay || 0
    };
    const p = prev && prev.id === raw.id && raw.time > prev.time && raw.bytes >= prev.bytes ? prev : null;
    const frames = p ? raw.frames - p.frames : 0;
    const packets = p ? (raw.lost - p.lost) + (raw.received - p.received) : 0;
    let lossPct = null;
    if (receiving) { if (packets > 0) lossPct = Math.max(0, raw.lost - p.lost) * 100 / packets; }
    else if (remote && remote.fractionLost != null) lossPct = remote.fractionLost * 100;
    const emitted = p ? raw.emitted - p.emitted : 0;
    let frameJitterMs = null;
    if (receiving && frames > 1 && raw.gap > p.gap) {
      const mean = (raw.gap - p.gap) / frames;
      frameJitterMs = round(Math.sqrt(Math.max(0, (raw.gapSquared - p.gapSquared) / frames - mean * mean)) * 1000);
    }
    const codec = reports.get(video.codecId);
    return {
      raw,
      values: {
        codec: codec ? codec.mimeType.split('/')[1] : null,
        width: video.frameWidth || null, height: video.frameHeight || null,
        fps: video.framesPerSecond == null ? null : video.framesPerSecond,
        mbps: p ? round((raw.bytes - p.bytes) * 0.008 / (raw.time - p.time), 2) : null,
        availableMbps: !receiving && pair && pair.availableOutgoingBitrate != null
          ? round(pair.availableOutgoingBitrate / 1e6, 2) : null,
        rttMs: pair && pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null,
        lossPct: round(lossPct),
        jitterMs: receiving && video.jitter != null ? round(video.jitter * 1000) : null,
        bufferMs: emitted > 0 ? round((raw.buffered - p.buffered) * 1000 / emitted) : null,
        encodeMs: !receiving && frames > 0 ? round((raw.codecTime - p.codecTime) * 1000 / frames) : null,
        decodeMs: receiving && frames > 0 ? round((raw.codecTime - p.codecTime) * 1000 / frames) : null,
        qp: frames > 0 && raw.qp > p.qp ? round((raw.qp - p.qp) / frames) : null,
        frameJitterMs,
        dropped: receiving && video.framesDropped != null ? video.framesDropped : null,
        freezes: receiving && video.freezeCount != null ? video.freezeCount : null,
        implementation: (receiving ? video.decoderImplementation : video.encoderImplementation) || null,
        limitation: video.qualityLimitationReason || null,
        relay: !!pair && [pair.localCandidateId, pair.remoteCandidateId].some(
          id => reports.get(id) && reports.get(id).candidateType === 'relay')
      }
    };
  }

  function describe(v) {
    const out = [v.codec];
    if (v.width) out.push(v.width + '×' + v.height);
    if (v.fps != null) out.push(v.fps + ' fps');
    if (v.mbps != null) out.push(v.mbps.toFixed(1) + ' Mbps');
    if (v.rttMs != null) out.push(v.rttMs + ' ms RTT');
    if (v.lossPct != null) out.push(v.lossPct + '% loss');
    if (v.encodeMs != null) out.push(v.encodeMs + ' ms encode');
    if (v.decodeMs != null) out.push(v.decodeMs + ' ms decode');
    if (v.bufferMs != null) out.push(v.bufferMs + ' ms buffer');
    if (v.dropped != null) out.push(v.dropped + ' dropped');
    if (v.implementation) out.push(v.implementation);
    if (v.relay) out.push('TURN');
    if (v.limitation && v.limitation !== 'none') out.push('Limited by ' + v.limitation);
    return out.filter(Boolean).join(' · ');
  }

  // What the receiver reports back over the data channel. Anything else is ignored.
  const fromReceiver = {width: 'rxWidth', height: 'rxHeight', fps: 'rxFps', decodeMs: 'decodeMs',
    bufferMs: 'bufferMs', jitterMs: 'jitterMs', frameJitterMs: 'frameJitterMs',
    dropped: 'dropped', freezes: 'freezes'};
  function receiverColumns(values) {
    const out = {};
    for (const [from, to] of Object.entries(fromReceiver))
      if (values && typeof values[from] === 'number' && isFinite(values[from])) out[to] = values[from];
    return out;
  }

  // A rough sum of the stages we can see. It omits capture and display time.
  function delayMs(row) {
    if (row.encodeMs == null || row.rttMs == null || row.bufferMs == null || row.decodeMs == null) return null;
    return round(row.encodeMs + row.rttMs / 2 + row.bufferMs + row.decodeMs);
  }

  const columns = ['seconds', 'device', 'profile', 'codecRequested', 'adaptive', 'optimise', 'content',
    'level', 'predicted', 'targetFps', 'targetHeight', 'targetMbps', 'codec', 'width', 'height', 'fps',
    'mbps', 'availableMbps', 'rttMs', 'lossPct', 'encodeMs', 'qp', 'implementation', 'limitation', 'relay',
    'rxWidth', 'rxHeight', 'rxFps', 'decodeMs', 'bufferMs', 'jitterMs', 'frameJitterMs', 'dropped',
    'freezes', 'delayMs'];
  function csv(rows) {
    const cell = v => v == null ? '' : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
    return [columns.join(','), ...rows.map(r => columns.map(c => cell(r[c])).join(','))].join('\n') + '\n';
  }

  // For example 2026-12-29_16-40-05_1080p30_h264_auto_rules_device1.csv
  function reportName(date, profile, codec, optimise, adaptive, device) {
    const two = n => String(n).padStart(2, '0');
    const day = [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('-');
    const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join('-');
    return [day, time, profile.replace(':', 'p'), codec.toLowerCase(), optimise, adaptive,
      'device' + device].join('_') + '.csv';
  }

  const profiles = {
    '540:30': 1500000, '720:30': 3000000, '1080:30': 6000000, '720:60': 4500000, '1080:60': 9000000
  };

  // Encoder priorities for a detected kind of content or a viewer's chosen mode.
  function preset(mode, fps) {
    const make = (hint, degradation, rate, bitrate = 1) => ({hint, degradation, fps: rate, bitrate});
    switch (mode) {
      case 'static': return make('detail', 'maintain-resolution', Math.min(fps, 10));
      case 'text': return make('detail', 'maintain-resolution', Math.min(fps, 30));
      case 'readable': return make('detail', 'maintain-resolution', Math.min(fps, 15));
      case 'motion': case 'smooth': return make('motion', 'maintain-framerate', fps);
      case 'latency': return make('motion', 'balanced', fps, 0.7);
      default: return fps > 30 ? make('motion', 'maintain-framerate', fps) : make('detail', 'maintain-resolution', fps);
    }
  }
  const jitterTarget = mode => ({readable: 60, smooth: 80, latency: 0})[mode] ?? 30;

  // Ask Chrome to begin near the target bitrate instead of ramping up from a few
  // hundred kbps, which shows as a tiny picture for the first seconds of a cast.
  function startBitrate(sdp, kbps) {
    const hint = 'x-google-start-bitrate=' + Math.round(kbps);
    const lines = sdp.split('\r\n');
    let video = false;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('m=')) video = lines[i].startsWith('m=video');
      const map = video && /^a=rtpmap:(\d+) (VP8|VP9|H264|AV1)\//.exec(lines[i]);
      if (!map) continue;
      const fmtp = lines.findIndex(l => l.startsWith('a=fmtp:' + map[1] + ' '));
      if (fmtp >= 0) lines[fmtp] += ';' + hint;
      else lines.splice(i + 1, 0, 'a=fmtp:' + map[1] + ' ' + hint);
    }
    return lines.join('\r\n');
  }

  // Each step trades a little more quality. Resolution is preserved first.
  const ladder = [
    {bitrate: 1, scale: 1, fps: 1},
    {bitrate: 0.7, scale: 1, fps: 1},
    {bitrate: 0.5, scale: 1.25, fps: 1},
    {bitrate: 0.35, scale: 1.5, fps: 1},
    {bitrate: 0.22, scale: 2, fps: 1},
    {bitrate: 0.15, scale: 2, fps: 0.5}
  ];

  // Deterministic controller: three bad samples step down, a sustained good run steps
  // up. A step up that fails soon afterwards doubles the next wait.
  class Controller {
    constructor(fps) { this.fps = fps; this.level = 0; this.bad = 0; this.good = 0; this.wait = 15; this.sinceUp = Infinity; this.sinceDown = Infinity; this.floor = null; }
    update(v) {
      this.sinceUp++;
      this.sinceDown++;
      if (v.rttMs != null) this.floor = this.floor == null ? v.rttMs : Math.min(this.floor, v.rttMs);
      const overloaded = v.limitation === 'cpu' ||
        (v.encodeMs != null && v.encodeMs > 800 / (this.fps * ladder[this.level].fps));
      const congested = (v.lossPct != null && v.lossPct > 5) ||
        (v.rttMs != null && v.rttMs > this.floor * 2 + 100);
      if (overloaded || congested) {
        this.good = 0;
        if (++this.bad >= 3) return this.down();
      } else {
        this.bad = 0;
        if (++this.good >= this.wait && this.level > 0) {
          this.level--; this.good = 0; this.sinceUp = 0;
          return true;
        }
      }
      return false;
    }
    down() {
      if (this.level >= ladder.length - 1) return false;
      if (this.sinceUp < 10) this.wait = Math.min(this.wait * 2, 120);
      this.level++; this.bad = 0; this.good = 0; this.sinceDown = 0;
      return true;
    }
    // A predicted problem may lower quality one step, at most every ten seconds.
    preempt() { return this.sinceDown >= 10 && this.level < 3 ? this.down() : false; }
    get step() { return ladder[this.level]; }
  }

  // Settings for "test all settings". "each" varies one thing at a time from a baseline;
  // "all" is every combination.
  function sweep(kind, codecs) {
    const choices = {
      profile: ['720:30', '540:30', '1080:30', '720:60', '1080:60'],
      codec: codecs,
      optimise: ['balanced', 'auto', 'readable', 'smooth', 'latency'],
      adaptive: ['off', 'rules', 'predict']
    };
    const base = Object.fromEntries(Object.entries(choices).map(([k, v]) => [k, v[0]]));
    if (kind === 'each') {
      return [base, ...Object.entries(choices)
        .flatMap(([key, values]) => values.slice(1).map(value => ({...base, [key]: value})))];
    }
    return Object.entries(choices).reduce(
      (plans, [key, values]) => plans.flatMap(plan => values.map(value => ({...plan, [key]: value}))), [{}]);
  }

  const api = {sweep, sample, describe, receiverColumns, delayMs, csv, columns, reportName, profiles, preset,
    jitterTarget, startBitrate, ladder, Controller};
  if (typeof module !== 'undefined') module.exports = api;
  else root.MiraQuality = api;
})(this);
