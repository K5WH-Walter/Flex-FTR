'use strict';
/* Flex-FTR — transcription service (main process side of the speech-to-text worker) */
const EventEmitter = require('events');
const { Worker } = require('worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MODELS, LANGUAGES, modelInfo, isInstalled } = require('./models');

const p2 = (n) => String(n).padStart(2, '0');
function clock(ms) { const d = new Date(ms); return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}Z`; }
function offset(sec) { const s = Math.max(0, Math.floor(sec)); return `${p2(Math.floor(s / 3600))}:${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}`; }
function srtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  return `${p2(Math.floor(ms / 3600000))}:${p2(Math.floor(ms / 60000) % 60)}:${p2(Math.floor(ms / 1000) % 60)},${String(ms % 1000).padStart(3, '0')}`;
}
const CREDIT = 'Flex-FTR by K5WH · questions: www.k5wh.net/zoom';

class TranscriptionService extends EventEmitter {
  constructor({ modelRoot, vadModel, settings }) {
    super();
    this.modelRoot = modelRoot; this.vadModel = vadModel; this.settings = settings;
    this.worker = null; this.sessions = new Map(); this.seq = 0;
    this.state = { state: 'idle', pct: 0, message: '' };
  }

  get models() { return MODELS.map((m) => Object.assign({ installed: isInstalled(this.modelRoot, m.id) }, m)); }
  get languages() { return LANGUAGES; }
  info() {
    return Object.assign({}, this.state, {
      model: this.settings.trModel, language: this.settings.trLanguage || '',
      models: this.models, languages: LANGUAGES,
      jobs: [...this.sessions.values()].filter((s) => s.kind === 'file').map((s) => ({ sid: s.sid, name: s.name, pct: s.pct || 0 })),
    });
  }

  _worker() {
    if (this.worker) return this.worker;
    const w = new Worker(path.join(__dirname, 'transcriber-worker.js'));
    w.on('message', (m) => this._onMessage(m));
    w.on('error', (e) => { this._setState({ state: 'error', message: `Transcriber crashed: ${e.message}` }); });
    w.on('exit', (code) => {
      this.worker = null;
      if (code !== 0 && !this.stopping) this.emit('log', `Transcriber stopped (code ${code}); it restarts on next use`);
      for (const s of this.sessions.values()) this._finish(s, 'transcriber stopped');
    });
    this.worker = w;
    this._postConfig();
    return w;
  }
  _postConfig() {
    if (!this.worker) return;
    const threads = Math.max(1, Math.min(4, os.cpus().length - 1));
    this.worker.postMessage({ type: 'init', modelRoot: this.modelRoot, vadModel: this.vadModel,
      model: this.settings.trModel || 'base.en', language: this.settings.trLanguage || '', threads });
  }
  configure() {
    this._postConfig();
    if (this.readyModel !== this.settings.trModel && this.state.state !== 'downloading' && this.state.state !== 'loading') this.state = { state: 'idle', pct: 0, message: '' };
    this.emit('status', this.info());
  }
  preload() { this._worker().postMessage({ type: 'preload' }); }

  _setState(s) {
    this.state = Object.assign({ pct: 0, message: '' }, s);
    if (s.state === 'ready') this.readyModel = (s.message.match(/Whisper (\S+) ready/) || [])[1] || this.settings.trModel;
    this.emit('status', this.info());
    if (s.state === 'ready' || s.state === 'error') this.emit('log', s.message);
  }

  /* ---------- live transcription of a running schedule ---------- */
  openLive(sid, { rate, label, name, txt, srt, startMs, live, freq, mode }) {
    const s = { sid, kind: 'live', name, startMs, live, count: 0, txtFd: null, srtFd: null, srtN: 0, txt, srt };
    try {
      if (txt) { s.txtFd = fs.openSync(txt, 'a'); fs.writeSync(s.txtFd, `Flex-FTR live transcript — ${name} — ${Number(freq).toFixed(4)} MHz ${mode} — started ${new Date(startMs).toISOString().slice(0, 16).replace('T', ' ')}Z\n${CREDIT}\n\n`); }
      if (srt) s.srtFd = fs.openSync(srt, 'a');
    } catch (e) { this.emit('log', `Could not open transcript file: ${e.message}`); }
    this.sessions.set(sid, s);
    this._worker().postMessage({ type: 'open', sid, rate, label });
  }
  feed(sid, samples, label) {
    if (!this.worker || !this.sessions.has(sid)) return;
    const copy = Float32Array.from(samples);
    this.worker.postMessage({ type: 'audio', sid, samples: copy, label }, [copy.buffer]);
  }
  closeLive(sid) {
    if (!this.sessions.has(sid)) return;
    if (this.worker) this.worker.postMessage({ type: 'close', sid }); else this._finish(this.sessions.get(sid));
  }

  /* ---------- previously recorded files ---------- */
  transcribeFile(file) {
    const sid = `file:${++this.seq}`;
    const base = file.replace(/\.[^.\\/]+$/, '');
    const s = { sid, kind: 'file', name: path.basename(file), file, live: true, count: 0, pct: 0, srtN: 0,
      txt: base + '.txt', srt: this.settings.trSrt ? base + '.srt' : null, txtFd: null, srtFd: null };
    s.txtFd = fs.openSync(s.txt, 'w');
    fs.writeSync(s.txtFd, `Flex-FTR transcript of ${s.name}\nTranscribed ${new Date().toISOString().slice(0, 16).replace('T', ' ')}Z with Whisper ${this.settings.trModel}\n${CREDIT}\n\n`);
    if (s.srt) s.srtFd = fs.openSync(s.srt, 'w');
    this.sessions.set(sid, s);
    this.emit('log', `✎ Transcribing ${s.name}…`);
    this._worker().postMessage({ type: 'file', sid, path: file });
    this.emit('status', this.info());
    return sid;
  }
  cancel(sid) { if (this.worker) this.worker.postMessage({ type: 'cancel', sid }); }

  /* ---------- worker messages ---------- */
  _onMessage(m) {
    if (m.type === 'status') { this._setState(m); return; }
    const s = this.sessions.get(m.sid);
    if (!s) return;
    if (m.type === 'segment') {
      s.count++;
      const when = s.kind === 'live' ? clock(s.startMs + m.start * 1000) : offset(m.start);
      const who = m.label ? `${m.label}: ` : '';
      if (s.txtFd) fs.writeSync(s.txtFd, `[${when}] ${who}${m.text}\n`);
      if (s.srtFd) fs.writeSync(s.srtFd, `${++s.srtN}\n${srtTime(m.start)} --> ${srtTime(m.end)}\n${who}${m.text}\n\n`);
      if (s.live) this.emit('segment', { sid: s.sid, kind: s.kind, name: s.name, when, label: m.label || '', text: m.text });
    } else if (m.type === 'progress') {
      s.pct = m.pct; this.emit('status', this.info());
    } else if (m.type === 'done') {
      this._finish(s, null, m);
    } else if (m.type === 'error') {
      s.errors = s.errors || new Set();
      if (!s.errors.has(m.message)) { s.errors.add(m.message); this.emit('log', `⚠ Transcription (${s.name}): ${m.message}`); }
      if (s.kind === 'file') this._finish(s, m.message);
    }
  }
  _finish(s, err, m = {}) {
    if (!this.sessions.has(s.sid)) return;
    this.sessions.delete(s.sid);
    for (const k of ['txtFd', 'srtFd']) if (s[k] != null) { try { fs.closeSync(s[k]); } catch (_) {} s[k] = null; }
    if (s.kind === 'file') {
      if (err) this.emit('log', `✎ ${s.name}: transcription stopped (${err})`);
      else this.emit('log', `✎ ${s.name}: ${s.count} line${s.count === 1 ? '' : 's'} from ${offset(m.duration || 0)} of audio → ${s.txt}${s.srt ? ' (+ .srt)' : ''}`);
      this.emit('fileDone', { sid: s.sid, txt: s.txt, error: err });
    } else if (s.txt) {
      this.emit('log', `✎ Transcript for "${s.name}": ${s.count} line${s.count === 1 ? '' : 's'} → ${s.txt}`);
    }
    this.emit('status', this.info());
  }

  async shutdown() {
    this.stopping = true;
    for (const s of [...this.sessions.values()]) if (s.kind === 'live') this.closeLive(s.sid);
    await new Promise((r) => setTimeout(r, 300));
    if (this.worker) await this.worker.terminate();
  }
}

module.exports = { TranscriptionService, modelInfo };
