'use strict';
// A small heuristic that labels what is on screen from two grey thumbnails taken a
// second apart. It steers encoder priorities. It does not encode regions separately.
(function (root) {
  const WIDTH = 320, HEIGHT = 180;

  function measure(frame, previous, width = WIDTH) {
    let changed = 0, edges = 0;
    for (let i = 0; i < frame.length; i++) {
      if (previous && Math.abs(frame[i] - previous[i]) > 12) changed++;
      if (i % width && Math.abs(frame[i] - frame[i - 1]) > 30) edges++;
    }
    return {changed: previous ? changed / frame.length : null, edges: edges / frame.length};
  }

  function label({changed, edges}) {
    if (changed == null) return 'mixed';
    if (changed < 0.001) return 'static';
    if (changed > 0.15) return 'motion';
    return edges > 0.04 ? 'text' : 'mixed';
  }

  // Motion is adopted at once; calmer labels must repeat so typing does not flap.
  class Classifier {
    constructor() { this.previous = null; this.current = 'mixed'; this.candidate = null; this.count = 0; }
    update(frame) {
      const next = label(measure(frame, this.previous));
      this.previous = frame;
      this.count = next === this.candidate ? this.count + 1 : 1;
      this.candidate = next;
      if (next === 'motion' && this.count >= 2 || this.count >= 3) this.current = next;
      else if (this.current === 'static' && next !== 'static') this.current = 'mixed';
      return this.current;
    }
  }

  const api = {WIDTH, HEIGHT, measure, label, Classifier};
  if (typeof module !== 'undefined') module.exports = api;
  else root.MiraContent = api;
})(this);
