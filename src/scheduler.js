'use strict';
/* Flex-FTR — schedule engine: watches the clock, sets up the radio, runs recordings */
const EventEmitter = require('events');
const crypto = require('crypto');
const path = require('path');
const { createRecorder, buildFileName } = require('./recorder');
const { DAX_SAMPLE_RATE } = require('./flexradio');

const DAY = 86400000;

function parseHM(hm) { const [h, m] = String(hm || '0:0').split(':').map(Number); return [h || 0, m || 0]; }
function at(dateStr, hm, utc) {
  const [y, mo, d] = String(dateStr).split('-').map(Number);
  const [h, m] = parseHM(hm);
  return utc ? Date.UTC(y, mo - 1, d, h, m, 0) : new Date(y, mo - 1, d, h, m, 0).getTime();
}
function dateStrOf(ms, utc) {
  const d = new Date(ms); const p = (n) => String(n).padStart(2, '0');
  return utc ? `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`
    : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Returns the window that contains `now`, or else the next upcoming one, or null. */
function windowFor(e, now, utc) {
  const mk = (ds) => {
    const s = at(ds, e.start, utc); let t = at(ds, e.stop, utc);
    if (t <= s) t += DAY;                       // crosses midnight
    return { start: s, stop: t, key: `${ds}T${e.start}` };
  };
  if (e.repeat === 'daily') {
    const today = dateStrOf(now, utc);
    const yesterday = dateStrOf(now - DAY, utc);
    const tomorrow = dateStrOf(now + DAY, utc);
    const firstDay = e.date ? at(e.date, '00:00', utc) : 0;
    for (const ds of [yesterday, today, tomorrow]) {
      const w = mk(ds);
      if (w.start < firstDay) continue;
      if (now < w.stop) return w;
    }
    return e.date && now < firstDay ? mk(e.date) : null;
  }
  if (!e.date) return null;
  const w = mk(e.date);
  return now < w.stop ? w : Object.assign(w, { past: true });
}

class Scheduler extends EventEmitter {
  constructor({ radio, store, transcriber = null }) {
    super();
    this.radio = radio; this.store = store; this.tr = transcriber;
    this.runs = new Map();            // entryId -> run state
    this.retryAt = new Map();
    this.timer = null;
    radio.on('audio', (streamId, samples) => {
      const micId = this.radio.micStreamId;
      for (const r of this.runs.values()) {
        if (!r.rec && !r.trSid) continue;
        const txNow = r.txCapture && this.radio.transmitting && this.radio.isTxSlice(r.sliceIdx);
        let out = null;
        if (streamId === r.streamId && !txNow) {          // receive audio
          out = samples;
        } else if (txNow && streamId === micId) {         // my transmit audio
          out = samples;
          if (r.txGain !== 1) { out = new Float32Array(samples.length); for (let i = 0; i < samples.length; i++) out[i] = samples[i] * r.txGain; }
          r.txSamples += samples.length;
        }
        if (!out) continue;
        r.samples += out.length;
        if (r.rec) r.rec.write(out);
        if (r.trSid && this.tr) this.tr.feed(r.trSid, out, txNow ? 'TX' : 'RX');
      }
    });
    radio.on('tx', (on) => {
      const caps = [...this.runs.values()].filter((r) => (r.rec || r.trSid) && r.txCapture);
      if (caps.length) this.log(on ? '⇧ TX — capturing your transmit audio' : '⇩ RX — back to receive audio');
      this.emit('update');
    });
    radio.on('disconnected', () => {
      for (const [id, r] of this.runs) if (r.rec) this.log(`Radio link lost during "${this.label(id)}" — recording paused`);
    });
  }

  get settings() { return this.store.settings; }
  get entries() { return this.store.entries; }
  label(id) { const e = this.entries.find((x) => x.id === id); return e ? (e.name || `${e.freq} MHz`) : id; }
  log(msg) { this.emit('log', msg); }

  start() { if (!this.timer) this.timer = setInterval(() => this.tick().catch((e) => this.log(`Scheduler: ${e.message}`)), 1000); }
  stopTimer() { clearInterval(this.timer); this.timer = null; }

  /* ---- entry CRUD ---- */
  upsert(entry) {
    const e = Object.assign({}, entry);
    if (!e.id) e.id = crypto.randomUUID();
    e.freq = Number(e.freq);
    e.dax = Number(e.dax) || (e.slice ? e.slice.charCodeAt(0) - 64 : 1);
    if (e.enabled === undefined) e.enabled = true;
    const i = this.entries.findIndex((x) => x.id === e.id);
    if (i >= 0) {
      const prev = this.entries[i];
      // editing the time re-arms the entry
      if (prev.date !== e.date || prev.start !== e.start || prev.repeat !== e.repeat) e.lastRunKey = null;
      else e.lastRunKey = prev.lastRunKey;
      this.entries[i] = e;
    } else this.entries.push(e);
    this.store.save();
    return e;
  }
  remove(id) {
    if (this.runs.has(id)) this.stopEntry(id, 'deleted');
    this.store.entries = this.entries.filter((x) => x.id !== id);
    this.store.save();
  }
  setEnabled(id, on) {
    const e = this.entries.find((x) => x.id === id); if (!e) return;
    e.enabled = !!on; this.store.save();
  }

  /* ---- clock ---- */
  async tick() {
    const now = Date.now();
    const utc = this.settings.timeBase === 'utc';
    for (const e of this.entries) {
      const run = this.runs.get(e.id);
      if (run) {
        if (run.until && now >= run.until) await this.stopEntry(e.id, 'scheduled stop');
        continue;
      }
      if (!e.enabled) continue;
      const w = windowFor(e, now, utc);
      if (!w || w.past || now < w.start || e.lastRunKey === w.key) continue;
      if ((this.retryAt.get(e.id) || 0) > now) continue;
      try {
        await this.startEntry(e.id, { until: w.stop, auto: true });
        e.lastRunKey = w.key; this.store.save();
        this.retryAt.delete(e.id);
      } catch (err) {
        this.retryAt.set(e.id, now + 15000);
        this.log(`Start of "${this.label(e.id)}" failed (${err.message}); retrying in 15 s`);
      }
    }
    this.emit('update');
  }

  async ensureRadio() {
    const r = this.radio;
    if (!r.connected) {
      if (!this.settings.radioHost) throw new Error('No radio selected');
      await r.connect(this.settings.radioHost);
    }
    await r.applyStation(this.settings.station || 'auto');
  }

  /* ---- run control ---- */
  async startEntry(id, { until = null, auto = false } = {}) {
    if (this.runs.has(id)) return;
    const e = this.entries.find((x) => x.id === id);
    if (!e) throw new Error('Unknown schedule entry');
    const wantAudio = !!(e.record || e.transcribe);
    const run = { id, auto, until, startedAt: Date.now(), samples: 0, txSamples: 0, rec: null, streamId: null, file: null, sliceIdx: null, error: null,
      txCapture: !!(wantAudio && e.txAudio), txGain: Math.pow(10, (Number(e.txGainDb) || 0) / 20), micHeld: false, trSid: null, transcript: null };
    this.runs.set(id, run);
    this.emit('update');
    try {
      await this.ensureRadio();
      const idx = await this.radio.getOrCreateSlice(e.slice || 'A', e.freq, e.mode, this.settings.createSlice !== false);
      run.sliceIdx = idx;
      await this.radio.tuneSlice(idx, e.freq, e.mode, wantAudio ? e.dax : null);
      this.log(`▶ "${this.label(id)}": slice ${e.slice} → ${Number(e.freq).toFixed(6)} MHz ${e.mode}${auto ? '' : ' (manual)'}`);
      if (wantAudio) {
        require('fs').mkdirSync(e.folder, { recursive: true });
        const base = path.join(e.folder, buildFileName(e, new Date(run.startedAt)).replace(/\.[a-z0-9]+$/i, ''));
        if (e.record) { run.rec = createRecorder(e, DAX_SAMPLE_RATE, base + (e.format === 'wav' ? '.wav' : '.mp3')); run.file = run.rec.file; }
        run.streamId = await this.radio.createDaxStream(e.dax);
        if (run.txCapture) {
          try { await this.radio.acquireMic(); run.micHeld = true; }
          catch (err) { run.txCapture = false; this.log(`⚠ Transmit audio not available (${err.message}) — receive audio only`); }
        }
        if (e.transcribe && this.tr) {
          run.trSid = `${id}@${run.startedAt}`;
          const saveTxt = e.trFile !== false;
          run.transcript = saveTxt ? base + '.txt' : null;
          this.tr.openLive(run.trSid, { rate: DAX_SAMPLE_RATE, label: 'RX', name: e.name || `${e.freq} MHz`, startMs: run.startedAt,
            live: e.trLive !== false, txt: run.transcript, srt: saveTxt && this.settings.trSrt ? base + '.srt' : null, freq: e.freq, mode: e.mode });
        }
        const what = [e.record ? `recording → ${run.file}` : null, e.transcribe ? `transcribing${run.transcript ? ' → ' + run.transcript : ' (live view)'}` : null].filter(Boolean).join(', ');
        this.log(`● DAX ${e.dax}${run.txCapture ? ' + my TX audio (DAX MIC)' : ''}: ${what}`);
      }
    } catch (err) {
      if (run.rec) { try { await run.rec.close(); } catch (_) {} }
      if (run.streamId) await this.radio.removeStream(run.streamId).catch(() => {});
      if (run.micHeld) await this.radio.releaseMic().catch(() => {});
      if (run.trSid && this.tr) this.tr.closeLive(run.trSid);
      this.runs.delete(id);
      this.emit('update');
      throw err;
    }
    this.emit('update');
  }

  async stopEntry(id, why = 'manual stop') {
    const run = this.runs.get(id);
    if (!run) return;
    this.runs.delete(id);
    // a stop inside the scheduled window counts as this window's run (no auto-restart)
    const e = this.entries.find((x) => x.id === id);
    if (e) {
      const now = Date.now();
      const w = windowFor(e, now, this.settings.timeBase === 'utc');
      if (w && !w.past && now >= w.start && now < w.stop && e.lastRunKey !== w.key) { e.lastRunKey = w.key; this.store.save(); }
    }
    if (run.streamId) await this.radio.removeStream(run.streamId);
    if (run.micHeld) await this.radio.releaseMic();
    if (run.trSid && this.tr) this.tr.closeLive(run.trSid);
    if (run.rec) {
      try { await run.rec.close(); } catch (e) { this.log(`Closing file failed: ${e.message}`); }
      const secs = Math.round(run.samples / DAX_SAMPLE_RATE);
      const txs = Math.round(run.txSamples / DAX_SAMPLE_RATE);
      this.log(`■ "${this.label(id)}" stopped (${why}) — ${secs}s of audio${run.txCapture ? ` (${txs}s of it your TX)` : ''} saved to ${run.file}`);
      if (run.samples === 0) this.log('⚠ No audio arrived. Check DAX is enabled for the station and that UDP from the radio is not blocked by a firewall.');
    } else this.log(`■ "${this.label(id)}" stopped (${why})`);
    this.emit('update');
  }

  async stopAll(why) { for (const id of [...this.runs.keys()]) await this.stopEntry(id, why); }

  /* ---- view model for the UI ---- */
  snapshot() {
    const now = Date.now();
    const utc = this.settings.timeBase === 'utc';
    return this.entries.map((e) => {
      const run = this.runs.get(e.id);
      let status = 'Idle', next = null;
      if (run) {
        const txNow = run.txCapture && this.radio.transmitting && this.radio.isTxSlice(run.sliceIdx);
        status = run.rec ? (txNow ? 'Recording TX' : 'Recording') : run.trSid ? (txNow ? 'Transcribing TX' : 'Transcribing') : 'On air';
        return Object.assign({}, e, {
          status, running: true, file: run.file,
          elapsed: Math.round((now - run.startedAt) / 1000),
          audioSecs: Math.round(run.samples / DAX_SAMPLE_RATE),
          bytes: run.rec ? run.rec.bytes : 0, until: run.until, txSecs: Math.round(run.txSamples / DAX_SAMPLE_RATE),
        });
      }
      const w = windowFor(e, now, utc);
      if (!e.enabled) status = 'Disabled';
      else if (!w || w.past) status = e.lastRunKey ? 'Done' : 'Expired';
      else if (e.lastRunKey === w.key) status = 'Done';
      else if (now < w.start) { status = 'Scheduled'; next = w.start; }
      else status = 'Starting…';
      return Object.assign({}, e, { status, running: false, next });
    });
  }
}

module.exports = { Scheduler, windowFor };
