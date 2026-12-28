'use strict';
// Pure helpers shared by the page and the Node tests: stats parsing and adaptive quality.
(function (root) {
  const round = (v, d = 1) => v == null || !isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d;

  // Turn one getStats() result into a flat sample. Rates and per-frame times are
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
      lost: video.packetsLost || 0, received: video.packetsReceived || 0
    };
    const p = prev && prev.id === raw.id && raw.time > prev.time && raw.bytes >= prev.bytes ? prev : null;
    const frames = p ? raw.frames - p.frames : 0;
    const packets = p ? (raw.lost - p.lost) + (raw.received - p.received) : 0;
    let lossPct = null;
    if (receiving) { if (packets > 0) lossPct = Math.max(0, raw.lost - p.lost) * 100 / packets; }
    else if (remote && remote.fractionLost != null) lossPct = remote.fractionLost * 100;
    const emitted = p ? raw.emitted - p.emitted : 0;
    const codec = reports.get(video.codecId);
    return {
      raw,
      values: {
        codec: codec ? codec.mimeType.split('/')[1] : null,
        width: video.frameWidth || null, height: video.frameHeight || null,
        fps: video.framesPerSecond == null ? null : video.framesPerSecond,
        mbps: p ? round((raw.bytes - p.bytes) * 0.008 / (raw.time - p.time), 2) : null,
        rttMs: pair && pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null,
        lossPct: round(lossPct),
        jitterMs: receiving && video.jitter != null ? round(video.jitter * 1000) : null,
        bufferMs: emitted > 0 ? round((raw.buffered - p.buffered) * 1000 / emitted) : null,
        encodeMs: !receiving && frames > 0 ? round((raw.codecTime - p.codecTime) * 1000 / frames) : null,
        decodeMs: receiving && frames > 0 ? round((raw.codecTime - p.codecTime) * 1000 / frames) : null,
        dropped: receiving && video.framesDropped != null ? video.framesDropped : null,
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

  const columns = ['seconds', 'codec', 'width', 'height', 'fps', 'mbps', 'rttMs', 'lossPct',
    'jitterMs', 'bufferMs', 'encodeMs', 'decodeMs', 'dropped', 'implementation', 'limitation', 'relay', 'level'];
  function csv(rows) {
    const cell = v => v == null ? '' : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
    return [columns.join(','), ...rows.map(r => columns.map(c => cell(r[c])).join(','))].join('\n') + '\n';
  }

  const profiles = {
    '540:30': 1500000, '720:30': 3000000, '1080:30': 6000000, '720:60': 4500000, '1080:60': 9000000
  };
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
    constructor(fps) { this.fps = fps; this.level = 0; this.bad = 0; this.good = 0; this.wait = 15; this.sinceUp = Infinity; this.floor = null; }
    update(v) {
      this.sinceUp++;
      if (v.rttMs != null) this.floor = this.floor == null ? v.rttMs : Math.min(this.floor, v.rttMs);
      const overloaded = v.limitation === 'cpu' ||
        (v.encodeMs != null && v.encodeMs > 800 / (this.fps * ladder[this.level].fps));
      const congested = (v.lossPct != null && v.lossPct > 5) ||
        (v.rttMs != null && v.rttMs > this.floor * 2 + 100);
      if (overloaded || congested) {
        this.good = 0;
        if (++this.bad >= 3 && this.level < ladder.length - 1) {
          if (this.sinceUp < 10) this.wait = Math.min(this.wait * 2, 120);
          this.level++; this.bad = 0;
          return true;
        }
      } else {
        this.bad = 0;
        if (++this.good >= this.wait && this.level > 0) {
          this.level--; this.good = 0; this.sinceUp = 0;
          return true;
        }
      }
      return false;
    }
    get step() { return ladder[this.level]; }
  }

  const api = {sample, describe, csv, columns, profiles, ladder, Controller};
  if (typeof module !== 'undefined') module.exports = api;
  else root.MiraQuality = api;
})(this);
