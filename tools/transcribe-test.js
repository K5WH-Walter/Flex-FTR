#!/usr/bin/env node
'use strict';
/* Live + file transcription test against tools/fake-radio.js started with speech, e.g.
 *   node tools/fake-radio.js --rx-wav a.wav --tx-wav b.wav --tx-every 20000 --tx-for 7000 --noise 0.02
 *   node tools/transcribe-test.js <modelRoot> [seconds]                                         */
const os = require('os'); const path = require('path'); const fs = require('fs');
const { FlexRadio } = require('../src/flexradio');
const { Scheduler } = require('../src/scheduler');
const { Store } = require('../src/store');
const { TranscriptionService } = require('../src/transcription');

const modelRoot = process.argv[2] || path.join(os.tmpdir(), 'flex-ftr-models');
const secs = Number(process.argv[3] || 30);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ftr-tr-'));
const store = new Store(dir, { radioHost: '127.0.0.1', station: 'auto', timeBase: 'local', createSlice: true, trModel: process.env.MODEL || 'tiny.en', trLanguage: '', trSrt: true });
const tr = new TranscriptionService({ modelRoot, vadModel: path.join(__dirname, '..', 'assets', 'silero_vad.onnx'), settings: store.settings });
const radio = new FlexRadio();
const sch = new Scheduler({ radio, store, transcriber: tr });
const t0 = Date.now(); const ts = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(5) + 's';
sch.on('log', (m) => console.log(ts(), '[log]', m));
tr.on('log', (m) => console.log(ts(), '[tr]', m));
tr.on('status', (s) => { if (s.state !== 'downloading' || s.pct % 25 === 0) console.log(ts(), '[tr-status]', s.state, s.message); });
tr.on('segment', (g) => console.log(ts(), '[LIVE]', `[${g.when}]`, g.label, '|', g.text));

const e = sch.upsert({ name: 'QSO test', freq: 14.236, mode: 'USB', slice: 'A', dax: 1, date: '2026-01-01', start: '00:00', stop: '00:01',
  record: true, format: 'mp3', folder: dir, txAudio: true, transcribe: true, trLive: true, trFile: true, enabled: false });

(async () => {
  await sch.startEntry(e.id);
  await new Promise((r) => setTimeout(r, secs * 1000));
  await sch.stopEntry(e.id, 'test end');
  await new Promise((r) => setTimeout(r, 4000));
  for (const f of fs.readdirSync(dir)) console.log('FILE', path.join(dir, f), fs.statSync(path.join(dir, f)).size);
  const mp3 = fs.readdirSync(dir).find((f) => f.endsWith('.mp3'));
  if (mp3) {
    const copy = path.join(dir, 'converted-' + mp3); fs.copyFileSync(path.join(dir, mp3), copy);
    console.log(ts(), '--- converting a previously recorded file:', path.basename(copy));
    tr.transcribeFile(copy);
    await new Promise((r) => tr.once('fileDone', r));
  }
  for (const f of fs.readdirSync(dir).filter((f) => /\.(txt|srt)$/.test(f))) console.log(`\n===== ${f}\n` + fs.readFileSync(path.join(dir, f), 'utf8'));
  await tr.shutdown(); process.exit(0);
})().catch((err) => { console.error('FAIL', err); process.exit(1); });
