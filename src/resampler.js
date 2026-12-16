'use strict';
/* Flex-FTR — streaming resampler (any rate -> any rate), mono Float32.
 * Two cascaded Butterworth biquads band-limit before linear interpolation
 * when downsampling. Plenty for speech recognition. */

class Biquad {
  constructor(fs, fc) {
    const w = 2 * Math.PI * fc / fs, c = Math.cos(w), s = Math.sin(w), q = Math.SQRT1_2, a = s / (2 * q);
    const a0 = 1 + a;
    this.b0 = (1 - c) / 2 / a0; this.b1 = (1 - c) / a0; this.b2 = this.b0;
    this.a1 = -2 * c / a0; this.a2 = (1 - a) / a0;
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }
  run(buf) {
    for (let i = 0; i < buf.length; i++) {
      const x = buf[i];
      const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
      this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y; buf[i] = y;
    }
  }
}

class Resampler {
  constructor(inRate, outRate = 16000) {
    this.inRate = inRate; this.outRate = outRate;
    this.step = inRate / outRate;
    this.pos = 0;          // fractional read position relative to `prev`
    this.prev = 0;         // last sample of the previous block
    this.filters = inRate > outRate ? [new Biquad(inRate, 0.45 * outRate), new Biquad(inRate, 0.45 * outRate)] : [];
  }
  push(input) {
    if (this.inRate === this.outRate) return Float32Array.from(input);
    const x = Float32Array.from(input);
    for (const f of this.filters) f.run(x);
    // virtual signal: [prev, x0, x1, ...]; index 0 = prev
    const n = x.length;
    const outLen = Math.max(0, Math.floor((n - this.pos) / this.step) + 1);
    const out = new Float32Array(outLen);
    let k = 0, p = this.pos;
    while (p < n && k < outLen) {
      const i = Math.floor(p), f = p - i;
      const a = i === 0 ? this.prev : x[i - 1];
      const b = x[i];
      out[k++] = a + (b - a) * f;
      p += this.step;
    }
    this.pos = p - n;
    this.prev = n ? x[n - 1] : this.prev;
    return k === outLen ? out : out.subarray(0, k);
  }
}

module.exports = { Resampler };
