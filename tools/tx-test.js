#!/usr/bin/env node
/* TX-audio capture test against tools/fake-radio.js (fake radio transmits 3 s of every 10 s) */
const os=require('os'),path=require('path'),fs=require('fs');
const {FlexRadio}=require('../src/flexradio');const {Scheduler}=require('../src/scheduler');const {Store}=require('../src/store');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ftrtx-'));
const store=new Store(dir,{radioHost:'127.0.0.1',station:'auto',timeBase:'local',createSlice:true});
const radio=new FlexRadio();const s=new Scheduler({radio,store});s.on('log',m=>console.log('[log]',m));
const a=s.upsert({name:'QSO A',freq:14.074,mode:'USB',slice:'A',date:'2026-01-01',start:'00:00',stop:'00:01',record:true,format:'wav',folder:dir,txAudio:true,txGainDb:0,enabled:false});
const b=s.upsert({name:'Listen B',freq:7.074,mode:'LSB',slice:'B',dax:2,date:'2026-01-01',start:'00:00',stop:'00:01',record:true,format:'mp3',folder:dir,txAudio:false,enabled:false});
(async()=>{await s.startEntry(a.id);await s.startEntry(b.id);await new Promise(r=>setTimeout(r,12000));
console.log(s.snapshot().map(e=>e.name+':'+e.status+' tx='+e.txSecs).join(' | '));
await s.stopEntry(a.id);await s.stopEntry(b.id);console.log('mic after stop:',radio.micStreamId);console.log('DIR',dir);process.exit(0)})().catch(e=>{console.error(e);process.exit(1)});
