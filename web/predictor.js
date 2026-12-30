'use strict';
// Inference for the small transformer trained by ml/train.py. It estimates the chance
// of network trouble in the next three seconds from the last sixteen.
(function (root) {
  const WINDOW = 16;

  // A still screen sends very little, so the bandwidth estimate has nothing to measure
  // and can drift low. While neither the target nor the estimate is being used, a low
  // estimate is not evidence of trouble. Delay and loss still count.
  // Idea from Selkies' application-limited ticks; ml/train.py applies the same rule.
  function appLimited(sentMbps, availableMbps, targetMbps) {
    return sentMbps != null && sentMbps < 0.5 * targetMbps && sentMbps < 0.7 * availableMbps;
  }

  function features(v, targetMbps, previousRtt) {
    const rtt = v.rttMs == null ? 0 : v.rttMs;
    const available = v.availableMbps == null || appLimited(v.mbps, v.availableMbps, targetMbps)
      ? 1.5 : v.availableMbps / targetMbps;
    return [Math.min(available, 2), Math.min(rtt, 1000) / 200, Math.min(v.lossPct || 0, 50) / 10,
      Math.max(-2, Math.min(2, (rtt - (previousRtt == null ? rtt : previousRtt)) / 50))];
  }

  const dot = (a, w, b) => a.map(row => w[0].map((_, j) =>
    row.reduce((sum, x, k) => sum + x * w[k][j], b ? b[j] : 0)));
  const norm = rows => rows.map(row => {
    const mean = row.reduce((a, b) => a + b, 0) / row.length;
    const variance = row.reduce((a, x) => a + (x - mean) ** 2, 0) / row.length;
    return row.map(x => (x - mean) / Math.sqrt(variance + 1e-5));
  });
  const add = (a, b) => a.map((row, i) => row.map((x, j) => x + b[i][j]));

  function predict(m, window) {
    let h = add(dot(window, m.w_in, m.b_in), m.pos);
    const n = norm(h), q = dot(n, m.w_q), k = dot(n, m.w_k), v = dot(n, m.w_v);
    const size = q[0].length / m.heads;
    const mixed = q.map((query, i) => {
      const out = [];
      for (let head = 0; head < m.heads; head++) {
        const from = head * size;
        const scores = k.map(key => {
          let s = 0;
          for (let d = from; d < from + size; d++) s += query[d] * key[d];
          return s / Math.sqrt(size);
        });
        const top = Math.max(...scores);
        const weights = scores.map(s => Math.exp(s - top));
        const total = weights.reduce((a, b) => a + b, 0);
        for (let d = from; d < from + size; d++)
          out[d] = weights.reduce((a, w, t) => a + w * v[t][d], 0) / total;
      }
      return out;
    });
    h = add(h, dot(mixed, m.w_o));
    const hidden = dot(norm(h), m.w_1, m.b_1).map(row => row.map(x => Math.max(0, x)));
    h = add(h, dot(hidden, m.w_2, m.b_2));
    const last = norm(h)[window.length - 1];
    const logit = last.reduce((a, x, i) => a + x * m.w_out[i][0], m.b_out[0]);
    return 1 / (1 + Math.exp(-logit));
  }

  class Predictor {
    constructor(model) { this.model = model; this.window = []; this.rtt = null; }
    update(values, targetMbps) {
      this.window.push(features(values, targetMbps, this.rtt));
      this.rtt = values.rttMs;
      if (this.window.length > WINDOW) this.window.shift();
      return this.window.length === WINDOW ? predict(this.model, this.window) : null;
    }
  }

  const api = {WINDOW, appLimited, features, predict, Predictor};
  if (typeof module !== 'undefined') module.exports = api;
  else root.MiraPredictor = api;
})(this);
