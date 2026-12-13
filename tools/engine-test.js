#!/usr/bin/env node
'use strict';
/* Headless engine test against tools/fake-radio.js: scheduled MP3 + manual WAV + discovery */
const os = require('os'); const path = require('path'); const fs = require('fs');
const { FlexRadio, FlexDiscovery } = require('../src/flexradio');
const { Scheduler } = require('../src/scheduler');
const { Store } = require('../src/store');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ftr-'));
const store = new Store(dir, { radioHost: process.argv[2] || '127.0.0.1', station: 'auto', timeBase: 'local', createSlice: true });
const radio = new FlexRadio();
const sch = new Scheduler({ radio, store });
sch.on('log', (m) => console.log('[log]', m));
radio.on('log', (m) => console.log('[radio]', m));
const disc = new FlexDiscovery(); disc.on('change', (l) => console.log('[discovery]', l.map((r) => `${r.model} ${r.nickname} ${r.ip}`)));
disc.start();

const p = (n) => String(n).padStart(2, '0');
const t0 = new Date(Date.now() + 61000 - (Date.now() % 60000)); // next minute boundary (+1s)
const t1 = new Date(t0.getTime() + 60000);
const ds = `${t0.getFullYear()}-${p(t0.getMonth() + 1)}-${p(t0.getDate())}`;
const sched = sch.upsert({ name: 'FT8 20m', freq: 14.074, mode: 'DIGU', slice: 'A', date: ds,
  start: `${p(t0.getHours())}:${p(t0.getMinutes())}`, stop: `${p(t1.getHours())}:${p(t1.getMinutes())}`,
  repeat: 'once', record: true, format: 'mp3', folder: dir });
const manual = sch.upsert({ name: 'WWV', freq: 10.0, mode: 'AM', slice: 'C', date: ds, start: '00:00', stop: '00:01',
  repeat: 'once', record: true, format: 'wav', folder: dir, enabled: false });
sch.start();
console.log('scheduled start', t0.toLocaleTimeString(), '— waiting…');

(async () => {
  await sch.startEntry(manual.id);                 // ad-hoc start, slice C does not exist -> created
  await new Promise((r) => setTimeout(r, 3000));
  await sch.stopEntry(manual.id);
  const until = t0.getTime() + 4000 - Date.now();
  await new Promise((r) => setTimeout(r, until));
  console.log('snapshot:', sch.snapshot().map((e) => `${e.name}:${e.status}`).join(', '));
  await sch.stopEntry(sched.id, 'test end');
  console.log('snapshot:', sch.snapshot().map((e) => `${e.name}:${e.status}`).join(', '));
  console.log('slices:', JSON.stringify(radio.sliceList()));
  for (const f of fs.readdirSync(dir)) console.log('FILE', path.join(dir, f), fs.statSync(path.join(dir, f)).size);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
