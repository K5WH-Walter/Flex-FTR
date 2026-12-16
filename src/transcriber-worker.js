'use strict';
/*
 * Flex-FTR — speech-to-text worker thread (sherpa-onnx Whisper + Silero VAD).
 * Runs off the main thread so recording and the radio link never stall.
 *
 * in:  init{modelRoot,vadModel,model,language,threads} | open{sid,rate,label}
 *      audio{sid,samples,label} | close{sid} | file{sid,path} | cancel{sid}
 * out: status{state,pct,message} | segment{sid,start,end,label,text}
 *      progress{sid,pct} | done{sid,count,duration} | error{sid,message}
 */
const { parentPort } = require('worker_threads');
const fs = require('fs');
const path = require('path');
const { Resampler } = require('./resampler');
const models = require('./models');

const SR = 16000;
const WIN = 512;                 // Silero window at 16 kHz
let cfg = null;
let sherpa = null;
let recognizer = null;           // { key, rec }
let loading = null;
const streams = new Map();       // sid -> live/file stream state
const cancelled = new Set();

const post = (m) => parentPort.postMessage(m);
const status = (state, extra = {}) => post(Object.assign({ type: 'status', state }, extra));

// Whisper likes to "hear" these in noise; drop them
const JUNK = /^\s*(?:(?:thank you|thanks)(?: (?:very much|for watching|for listening))?[.!]*|you|bye[.!]*|\.+|-+|\[[^\]]*\]|\([^)]*\)|♪+.*)\s*$/i;

async function getRecognizer() {
  const key = `${cfg.model}|${cfg.language}|${cfg.threads}`;
  if (recognizer && recognizer.key === key) return recognizer.rec;
  if (loading && loading.key === key) return loading.p;
  const p = (async () => {
    if (!sherpa) sherpa = require('sherpa-onnx-node');
    if (!models.isInstalled(cfg.modelRoot, cfg.model)) {
      const info = models.modelInfo(cfg.model);
      status('downloading', { pct: 0, message: `Downloading Whisper ${info.id} model (~${info.mb} MB, one time)…` });
      await models.installModel(cfg.modelRoot, cfg.model, {
        onProgress: (pr) => status('downloading', { pct: pr.pct, message: `Downloading Whisper ${info.id} model: ${pr.mb}/${pr.totalMb} MB` }),
      });
    }
    status('loading', { message: `Loading Whisper ${cfg.model}…` });
    const f = models.modelFiles(cfg.modelRoot, cfg.model);
    const isEn = cfg.model.endsWith('.en');
    const rec = new sherpa.OfflineRecognizer({
      featConfig: { sampleRate: SR, featureDim: 80 },
      modelConfig: {
        whisper: { encoder: f.encoder, decoder: f.decoder, language: isEn ? 'en' : (cfg.language || ''), task: 'transcribe', tailPaddings: -1 },
        tokens: f.tokens, numThreads: cfg.threads, provider: 'cpu', debug: 0,
      },
    });
    recognizer = { key, rec };
    status('ready', { message: `Whisper ${cfg.model} ready` });
    return rec;
  })();
  loading = { key, p };
  try { return await p; } catch (e) { status('error', { message: e.message }); throw e; } finally { loading = null; }
}

function newVad(maxSec = 25) {
  return new sherpa.Vad({
    sileroVad: { model: cfg.vadModel, threshold: 0.45, minSilenceDuration: 0.6, minSpeechDuration: 0.3, windowSize: WIN, maxSpeechDuration: maxSec },
    sampleRate: SR, debug: false, numThreads: 1,
  }, 120);
}

function recognizeOnce(rec, samples) {
  const st = rec.createStream();
  st.acceptWaveform({ sampleRate: SR, samples });
  rec.decode(st);
  return (rec.getResult(st).text || '').trim();
}
const words = (t) => (t.match(/[A-Za-z0-9\u00C0-\uFFFF']+/g) || []).length;

/** Index of the quietest 100 ms between 30% and 70% of the buffer. */
function quietestSplit(x) {
  const win = SR / 10, from = Math.floor(x.length * 0.3), to = Math.floor(x.length * 0.7) - win;
  let best = Math.floor(x.length / 2), bestE = Infinity;
  for (let i = from; i <= to; i += win / 2) {
    let e = 0; for (let k = i; k < i + win; k++) e += x[k] * x[k];
    if (e < bestE) { bestE = e; best = i + win / 2; }
  }
  return best;
}

/*
 * Whisper sometimes returns only one voice from a chunk that switches speakers
 * with no pause (e.g. an abrupt TX/RX change). If a long chunk comes back with
 * too few words for its length, split it at its quietest point, transcribe the
 * halves, and keep whichever result has more words.
 */
function recognize(rec, samples, depth = 0) {
  const text = recognizeOnce(rec, samples);
  const secs = samples.length / SR;
  if (depth >= 2 || secs < 6 || words(text) >= secs * 1.6) return text;
  const cut = quietestSplit(samples);
  const a = recognize(rec, samples.subarray(0, cut), depth + 1);
  const b = recognize(rec, samples.subarray(cut), depth + 1);
  const both = [a, b].filter((t) => t && !JUNK.test(t)).join(' ');
  return words(both) > words(text) ? both : text;
}

/** Run VAD over buffered audio and decode any finished speech segments. */
function drain(s, rec, flush) {
  while (s.pending.length - s.pendingOff >= WIN) {
    s.vad.acceptWaveform(s.pending.subarray(s.pendingOff, s.pendingOff + WIN));
    s.pendingOff += WIN;
  }
  if (s.pendingOff > 0) { s.pending = s.pending.slice(s.pendingOff); s.pendingOff = 0; }
  if (flush) s.vad.flush();
  while (!s.vad.isEmpty()) {
    const seg = s.vad.front(false); s.vad.pop();   // false: Electron forbids external buffers
    if (seg.samples.length < SR * 0.3) continue;
    const text = recognize(rec, seg.samples);
    if (!text || JUNK.test(text)) continue;
    const start = seg.start / SR;
    post({ type: 'segment', sid: s.sid, start, end: start + seg.samples.length / SR, label: s.label, text });
    s.count++;
  }
}

function append(s, samples16) {
  if (!samples16.length) return;
  const merged = new Float32Array(s.pending.length + samples16.length);
  merged.set(s.pending); merged.set(samples16, s.pending.length);
  s.pending = merged;
}

async function openStream(sid, rate, label, maxSec) {
  const rec = await getRecognizer();
  const s = { sid, rs: new Resampler(rate, SR), vad: newVad(maxSec), pending: new Float32Array(0), pendingOff: 0, label: label || '', count: 0, rec };
  streams.set(sid, s);
  return s;
}

/* ---------------- live streams ---------------- */
async function onOpen(m) {
  try { await openStream(m.sid, m.rate, m.label, 15); }   // live: show long overs in <= 15 s pieces
  catch (e) { post({ type: 'error', sid: m.sid, message: e.message }); }
}
function onAudio(m) {
  const s = streams.get(m.sid); if (!s) return;
  if (m.label !== undefined && m.label !== s.label) {      // TX <-> RX: close the current utterance
    drain(s, s.rec, true);
    s.label = m.label;
  }
  append(s, s.rs.push(m.samples));
  drain(s, s.rec, false);
}
function onClose(m) {
  const s = streams.get(m.sid);
  if (s) { append(s, new Float32Array(WIN)); drain(s, s.rec, true); streams.delete(m.sid); }
  post({ type: 'done', sid: m.sid, count: s ? s.count : 0 });
}

/* ---------------- previously recorded files ---------------- */
function parseWavHeader(fd) {
  const h = Buffer.alloc(4096); const n = fs.readSync(fd, h, 0, 4096, 0);
  if (h.toString('ascii', 0, 4) !== 'RIFF' || h.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Not a WAV file');
  let p = 12, fmt = null;
  while (p + 8 <= n) {
    const id = h.toString('ascii', p, p + 4), len = h.readUInt32LE(p + 4);
    if (id === 'fmt ') fmt = { format: h.readUInt16LE(p + 8), ch: h.readUInt16LE(p + 10), rate: h.readUInt32LE(p + 12), bits: h.readUInt16LE(p + 22) };
    if (id === 'data') return Object.assign(fmt || {}, { dataStart: p + 8, dataLen: len });
    p += 8 + len + (len & 1);
  }
  throw new Error('WAV data chunk not found');
}

async function* wavChunks(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const w = parseWavHeader(fd);
    const bps = w.bits / 8, frame = bps * w.ch;
    const isFloat = w.format === 3 || (w.format === 0xfffe && w.bits === 32);
    const total = Math.min(w.dataLen || Infinity, fs.fstatSync(fd).size - w.dataStart);
    const chunk = frame * w.rate * 2;                      // ~2 s per read
    let off = 0;
    while (off < total) {
      const len = Math.min(chunk, total - off) - (Math.min(chunk, total - off) % frame);
      if (len <= 0) break;
      const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, w.dataStart + off); off += len;
      const nf = len / frame, out = new Float32Array(nf);
      for (let i = 0; i < nf; i++) {
        let acc = 0;
        for (let c = 0; c < w.ch; c++) {
          const q = i * frame + c * bps;
          acc += isFloat ? b.readFloatLE(q) : bps === 2 ? b.readInt16LE(q) / 32768 : bps === 3 ? b.readIntLE(q, 3) / 8388608 : bps === 4 ? b.readInt32LE(q) / 2147483648 : (b[q] - 128) / 128;
        }
        out[i] = acc / w.ch;
      }
      yield { rate: w.rate, samples: out, pct: Math.round((off / total) * 100) };
    }
  } finally { fs.closeSync(fd); }
}

async function* mp3Chunks(file) {
  const { MPEGDecoder } = await import('mpg123-decoder');
  const dec = new MPEGDecoder(); await dec.ready;
  const fd = fs.openSync(file, 'r');
  const size = fs.fstatSync(fd).size;
  try {
    let off = 0; const buf = Buffer.alloc(64 * 1024);
    while (off < size) {
      const n = fs.readSync(fd, buf, 0, buf.length, off); off += n;
      if (!n) break;
      const r = dec.decode(buf.subarray(0, n));
      if (!r.samplesDecoded) continue;
      const ch = r.channelData, out = new Float32Array(r.samplesDecoded);
      for (let i = 0; i < out.length; i++) { let a = 0; for (const c of ch) a += c[i]; out[i] = a / ch.length; }
      yield { rate: r.sampleRate, samples: out, pct: Math.round((off / size) * 100) };
    }
  } finally { fs.closeSync(fd); dec.free(); }
}

async function onFile(m) {
  const ext = path.extname(m.path).toLowerCase();
  try {
    const gen = ext === '.wav' ? wavChunks(m.path) : ext === '.mp3' ? mp3Chunks(m.path) : null;
    if (!gen) throw new Error('Only MP3 and WAV files can be transcribed');
    let s = null, lastPct = -1, samplesIn = 0, rate = 0;
    for await (const c of gen) {
      if (cancelled.has(m.sid)) throw new Error('Cancelled');
      if (!s) { s = await openStream(m.sid, c.rate, '', 25); rate = c.rate; }
      samplesIn += c.samples.length;
      append(s, s.rs.push(c.samples));
      drain(s, s.rec, false);
      if (c.pct !== lastPct) { lastPct = c.pct; post({ type: 'progress', sid: m.sid, pct: c.pct }); }
      await new Promise((r) => setImmediate(r));          // let live audio interleave
    }
    if (s) { append(s, new Float32Array(WIN)); drain(s, s.rec, true); }
    streams.delete(m.sid);
    post({ type: 'done', sid: m.sid, count: s ? s.count : 0, duration: rate ? samplesIn / rate : 0 });
  } catch (e) {
    streams.delete(m.sid);
    post({ type: 'error', sid: m.sid, message: e.message });
  } finally { cancelled.delete(m.sid); }
}

/* ---------------- dispatcher ---------------- */
// Live messages are handled strictly in order (audio waits for its stream to open,
// including a first-time model download). File jobs run alongside and yield between chunks.
let chain = Promise.resolve();
parentPort.on('message', (m) => {
  if (m.type === 'cancel') { cancelled.add(m.sid); return; }
  if (m.type === 'file') { onFile(m); return; }
  chain = chain.then(async () => {
    if (m.type === 'audio') onAudio(m);
    else if (m.type === 'open') await onOpen(m);
    else if (m.type === 'close') onClose(m);
    else if (m.type === 'init') { cfg = m; if (!sherpa) sherpa = require('sherpa-onnx-node'); }
    else if (m.type === 'preload') await getRecognizer().catch(() => {});
  }).catch((e) => post({ type: 'error', sid: m.sid, message: e.message }));
});
