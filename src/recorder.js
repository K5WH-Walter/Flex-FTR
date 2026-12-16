'use strict';
/* Flex-FTR — audio file writers (MP3 via lamejs, 16-bit PCM WAV) */
const fs = require('fs');
const path = require('path');

let lamePromise = null;
function loadLame() {
  if (!lamePromise) lamePromise = import('@breezystack/lamejs');
  return lamePromise;
}

function toInt16(f32) {
  const out = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    let v = f32[i];
    if (v > 1) v = 1; else if (v < -1) v = -1;
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return out;
}

class WavWriter {
  constructor(file, sampleRate) {
    this.file = file; this.rate = sampleRate; this.dataBytes = 0;
    this.fd = fs.openSync(file, 'w');
    fs.writeSync(this.fd, this._header(0));
  }
  _header(dataLen) {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + dataLen, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(this.rate, 24); h.writeUInt32LE(this.rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
    h.write('data', 36); h.writeUInt32LE(dataLen, 40);
    return h;
  }
  write(f32) {
    const i16 = toInt16(f32);
    const buf = Buffer.from(i16.buffer, i16.byteOffset, i16.byteLength);
    fs.writeSync(this.fd, buf);
    this.dataBytes += buf.length;
  }
  get bytes() { return 44 + this.dataBytes; }
  async close() {
    fs.writeSync(this.fd, this._header(this.dataBytes), 0, 44, 0);
    fs.closeSync(this.fd);
  }
}

class Mp3Writer {
  constructor(file, sampleRate, kbps) {
    this.file = file; this.rate = sampleRate; this.kbps = kbps; this.written = 0;
    this.fd = fs.openSync(file, 'w');
    this.queue = []; this.enc = null;
    this.ready = loadLame().then((m) => {
      this.enc = new m.Mp3Encoder(1, sampleRate, kbps);
      for (const q of this.queue) this._encode(q);
      this.queue = [];
    });
  }
  _encode(i16) {
    const CH = 1152 * 4;
    for (let i = 0; i < i16.length; i += CH) {
      const out = this.enc.encodeBuffer(i16.subarray(i, i + CH));
      if (out.length) { fs.writeSync(this.fd, Buffer.from(out.buffer, out.byteOffset, out.length)); this.written += out.length; }
    }
  }
  write(f32) {
    const i16 = toInt16(f32);
    if (this.enc) this._encode(i16); else this.queue.push(i16);
  }
  get bytes() { return this.written; }
  async close() {
    await this.ready;
    const out = this.enc.flush();
    if (out.length) { fs.writeSync(this.fd, Buffer.from(out.buffer, out.byteOffset, out.length)); this.written += out.length; }
    fs.closeSync(this.fd);
  }
}

function safeName(s) { return String(s || '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60); }

function buildFileName(entry, when = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${when.getUTCFullYear()}${p(when.getUTCMonth() + 1)}${p(when.getUTCDate())}_${p(when.getUTCHours())}${p(when.getUTCMinutes())}${p(when.getUTCSeconds())}Z`;
  const freq = `${Number(entry.freq).toFixed(4)}MHz`;
  const name = safeName(entry.name);
  return `Flex-FTR_${name ? name + '_' : ''}${freq}_${entry.mode || ''}_${stamp}.${entry.format === 'wav' ? 'wav' : 'mp3'}`;
}

function createRecorder(entry, sampleRate, filePath = null) {
  fs.mkdirSync(entry.folder, { recursive: true });
  const file = filePath || path.join(entry.folder, buildFileName(entry));
  return entry.format === 'wav'
    ? new WavWriter(file, sampleRate)
    : new Mp3Writer(file, sampleRate, Number(entry.bitrate) || 64);
}

module.exports = { createRecorder, buildFileName, WavWriter, Mp3Writer };
