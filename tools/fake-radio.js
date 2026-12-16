#!/usr/bin/env node
'use strict';
/*
 * Flex-FTR fake radio — a tiny SmartSDR API simulator for testing without hardware.
 *   node tools/fake-radio.js [--host 127.0.0.1]
 * Speaks the TCP API on 4992, accepts udp_register on 4993, sends discovery
 * packets, and streams tones (float32 stereo VITA-49, 24 kHz) for DAX RX
 * (500 Hz + 250 Hz x channel) and DAX MIC (1800 Hz). It "transmits" for 3 s
 * every 10 s (interlock TRANSMITTING) so TX-audio capture can be tested.
 */
const net = require('net');
const dgram = require('dgram');

const arg = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : null);
const HOST = arg('--host') || '127.0.0.1';
// Optional speech instead of tones (16-bit PCM WAV files): --rx-wav a.wav --tx-wav b.wav [--noise 0.02]
function loadWav24k(file) {
  if (!file) return null;
  const b = require('fs').readFileSync(file);
  let p = 12, rate = 16000, ch = 1, data = null;
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4), len = b.readUInt32LE(p + 4);
    if (id === 'fmt ') { ch = b.readUInt16LE(p + 10); rate = b.readUInt32LE(p + 12); }
    if (id === 'data') { data = b.subarray(p + 8, p + 8 + len); break; }
    p += 8 + len + (len & 1);
  }
  const n = Math.floor(data.length / 2 / ch), src = new Float32Array(n);
  for (let i = 0; i < n; i++) src[i] = data.readInt16LE(i * 2 * ch) / 32768;
  const out = new Float32Array(Math.floor(n * 24000 / rate));
  for (let i = 0; i < out.length; i++) { const x = i * rate / 24000, k = Math.floor(x), f = x - k; out[i] = (src[k] || 0) * (1 - f) + (src[k + 1] || 0) * f; }
  // 1.5 s gap between repeats
  const gap = new Float32Array(36000), all = new Float32Array(out.length + gap.length); all.set(out); return all;
}
const RX_AUDIO = loadWav24k(arg('--rx-wav'));
const TX_AUDIO = loadWav24k(arg('--tx-wav'));
const NOISE = Number(arg('--noise') || 0);
const TX_EVERY = Number(arg('--tx-every') || 10000), TX_FOR = Number(arg('--tx-for') || 3000);
const GUI = { handle: 0x11111111, id: 'AAAAAAAA-1111-2222-3333-444444444444' };
const slices = { 0: { letter: 'A', freq: 14.074, mode: 'DIGU', dax: 0, tx: 1 }, 1: { letter: 'B', freq: 7.074, mode: 'DIGU', dax: 0 } };
const streams = new Map(); // id -> {ch}
let nextStream = 0x04000008, udpTarget = null, nextSlice = 2;

const udp = dgram.createSocket('udp4');
udp.on('message', (m, r) => {
  const t = m.toString();
  if (t.startsWith('client udp_register')) { udpTarget = { port: r.port, address: r.address }; console.log('udp_register from', r.address, r.port); }
});
udp.bind(4993, HOST);

function sliceStatus(i) {
  const s = slices[i];
  return `slice ${i} in_use=1 tx=${s.tx ? 1 : 0} RF_frequency=${s.freq.toFixed(6)} mode=${s.mode} dax=${s.dax} index_letter=${s.letter} client_handle=0x${(s.owner || GUI.handle).toString(16).toUpperCase()}`;
}

const txSubs = new Set();
let transmitting = false;
const server = net.createServer((sock) => {
  const handle = (0x20000000 + Math.floor(Math.random() * 0xffff)).toString(16).toUpperCase();
  const S = (msg) => sock.write(`S${handle}|${msg}\n`);
  sock.write('V1.4.0.0\n');
  sock.write(`H${handle}\n`);
  let buf = '';
  sock.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      const m = /^C(\d+)\|(.*)$/.exec(line); if (!m) continue;
      const [, seq, cmd] = m;
      let code = 0, msg = '';
      const a = cmd.split(' ');
      console.log('<-', cmd);
      if (cmd === 'sub client all') S(`client 0x${GUI.handle.toString(16).toUpperCase()} connected local_ptt=1 client_id=${GUI.id} program=SmartSDR-Win station=K5WH\x7fShack`);
      else if (cmd === 'sub slice all') for (const k of Object.keys(slices)) S(sliceStatus(k));
      else if (cmd === 'sub tx all') { txSubs.add(S); S(`interlock state=${transmitting ? 'TRANSMITTING' : 'READY'}`); }
      else if (cmd === 'stream create type=dax_mic') { const id = nextStream++; streams.set(id, { mic: true, phase: 0 }); msg = '0x' + id.toString(16).toUpperCase(); }
      else if (a[0] === 'client' && a[1] === 'udpport') udpTarget = udpTarget || { port: Number(a[2]), address: sock.remoteAddress.replace('::ffff:', '') };
      else if (cmd === 'client gui') msg = 'BBBBBBBB-0000-0000-0000-000000000000';
      else if (cmd.startsWith('display panafall create')) msg = '0x40000000';
      else if (a[0] === 'slice' && a[1] === 'create') {
        const kv = Object.fromEntries(a.slice(2).map((t) => t.split('=')));
        const idx = nextSlice++;
        slices[idx] = { letter: String.fromCharCode(65 + idx), freq: Number(kv.freq), mode: kv.mode, dax: 0, owner: parseInt(handle, 16) };
        msg = String(idx); S(sliceStatus(idx));
      } else if (a[0] === 'slice' && a[1] === 'tune') {
        if (!slices[a[2]]) code = 0x50000016; else { slices[a[2]].freq = Number(a[3]); S(sliceStatus(a[2])); }
      } else if (a[0] === 'slice' && a[1] === 'set') {
        const s = slices[a[2]]; if (!s) code = 0x50000016;
        else { for (const t of a.slice(3)) { const [k, v] = t.split('='); if (k === 'mode') s.mode = v; if (k === 'dax') s.dax = Number(v); } S(sliceStatus(a[2])); }
      } else if (cmd.startsWith('stream create type=dax_rx')) {
        const ch = Number(/dax_channel=(\d+)/.exec(cmd)[1]);
        const id = nextStream++; streams.set(id, { ch, phase: 0 });
        msg = '0x' + id.toString(16).toUpperCase();
      } else if (a[0] === 'stream' && a[1] === 'remove') streams.delete(parseInt(a[2], 16));
      sock.write(`R${seq}|${code.toString(16).toUpperCase().padStart(8, '0')}|${msg}\n`);
    }
  });
  sock.on('error', () => {});
  sock.on('close', () => { streams.clear(); txSubs.delete(S); });
});
server.listen(4992, HOST, () => console.log(`Fake FlexRadio on ${HOST}:4992`));

// DAX: 128 stereo float32 frames every ~5.33 ms (24 kHz) -> send 4 packets every 21.33 ms
const FRAMES = 128;
let pktCount = 0;
setInterval(() => {
  if (!udpTarget) return;
  for (const [id, st] of streams) for (let p = 0; p < 4; p++) {
    const words = 7 + FRAMES * 2;
    const b = Buffer.alloc(words * 4);
    b.writeUInt32BE((0x1 << 28) | (1 << 27) | (3 << 22) | (1 << 20) | ((pktCount++ & 0xf) << 16) | words, 0);
    b.writeUInt32BE(id, 4); b.writeUInt32BE(0x00001C2D, 8); b.writeUInt32BE(0x534C03E3, 12);
    for (let i = 0; i < FRAMES; i++) {
      const live = st.mic ? transmitting : !transmitting;     // real radios mute RX during TX
      const wav = st.mic ? TX_AUDIO : RX_AUDIO;
      st.idx = st.idx || 0;
      let v = 0;
      if (live) {
        if (wav) { v = wav[st.idx % wav.length] * 0.8; st.idx++; } else v = 0.3 * Math.sin(st.phase);
        if (NOISE && !st.mic) v += (Math.random() * 2 - 1) * NOISE;
      }
      st.phase += 2 * Math.PI * (st.mic ? 1800 : 500 + 250 * st.ch) / 24000;
      b.writeFloatBE(v, 28 + i * 8); b.writeFloatBE(v, 32 + i * 8);
    }
    udp.send(b, udpTarget.port, udpTarget.address);
  }
}, (4 * FRAMES / 24000) * 1000);

// discovery broadcast
const disc = dgram.createSocket('udp4');
disc.bind(() => {
  try { disc.setBroadcast(true); } catch (_) {}
  setInterval(() => {
    const txt = `discovery_protocol_version=3.0.0.2 model=FLEX-8600 serial=0000-0000-0000-0001 version=4.1.3.39644 nickname=FakeFlex callsign=K5WH ip=${HOST} port=4992 status=Available`;
    const hdr = Buffer.alloc(28); hdr.writeUInt32BE(0x38500000 | Math.ceil((28 + txt.length) / 4), 0); hdr.writeUInt32BE(0x800, 4);
    disc.send(Buffer.concat([hdr, Buffer.from(txt)]), 4992, HOST === '127.0.0.1' ? '127.0.0.1' : '255.255.255.255');
  }, 1000);
});

// simulated PTT: transmit 3 s out of every 10 s
setInterval(() => {
  const now = TX_FOR > 0 && Date.now() % TX_EVERY < TX_FOR;
  if (now === transmitting) return;
  transmitting = now;
  for (const S of txSubs) S(`interlock state=${now ? 'TRANSMITTING' : 'READY'} tx_client_handle=0x11111111`);
}, 100);
