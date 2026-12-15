'use strict';
/*
 * Flex-FTR — FlexRadio SmartSDR API client
 *  - Radio discovery (UDP 4992 VITA-49 broadcasts)
 *  - TCP command/status channel (port 4992)
 *  - DAX RX audio over VITA-49 UDP (float32 stereo or int16 reduced-BW, 24 kHz)
 */
const net = require('net');
const dgram = require('dgram');
const EventEmitter = require('events');

const API_PORT = 4992;
const UDP_REGISTER_PORT = 4993;
const DAX_SAMPLE_RATE = 24000;

function hex(n) { return '0x' + (n >>> 0).toString(16).toUpperCase().padStart(8, '0'); }
function sameHandle(a, b) {
  if (a == null || b == null) return false;
  return (parseInt(String(a).replace(/^0x/i, ''), 16) >>> 0) === (parseInt(String(b).replace(/^0x/i, ''), 16) >>> 0);
}
function parseKV(tokens) {
  const o = {};
  for (const t of tokens) {
    const i = t.indexOf('=');
    if (i > 0) o[t.slice(0, i)] = t.slice(i + 1).replace(/\x7f/g, ' ');
  }
  return o;
}

/* ---------------------------------------------------------------- discovery */
class FlexDiscovery extends EventEmitter {
  constructor() { super(); this.radios = new Map(); this.sock = null; this.timer = null; }
  start() {
    if (this.sock) return;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', (err) => { this.emit('error', err); try { sock.close(); } catch (_) {} this.sock = null; });
    sock.on('message', (msg, rinfo) => {
      const txt = msg.toString('latin1');
      if (!/\bip=/.test(txt) && !/\bserial=/.test(txt)) return;
      const kv = parseKV(txt.replace(/\x00/g, ' ').split(/\s+/));
      const ip = kv.ip || rinfo.address;
      const key = kv.serial || ip;
      const isNew = !this.radios.has(key);
      this.radios.set(key, {
        ip, serial: kv.serial || '', model: kv.model || 'FlexRadio',
        nickname: kv.nickname || '', callsign: kv.callsign || '',
        version: kv.version || '', status: kv.status || '',
        guiClients: kv.gui_client_stations || '', lastSeen: Date.now(),
      });
      if (isNew) this.emit('change', this.list());
    });
    sock.bind(API_PORT, () => { try { sock.setBroadcast(true); } catch (_) {} });
    this.sock = sock;
    this.timer = setInterval(() => {
      let changed = false;
      for (const [k, r] of this.radios) if (Date.now() - r.lastSeen > 15000) { this.radios.delete(k); changed = true; }
      if (changed) this.emit('change', this.list());
    }, 5000);
  }
  list() { return [...this.radios.values()]; }
  stop() { clearInterval(this.timer); if (this.sock) try { this.sock.close(); } catch (_) {} this.sock = null; }
}

/* ---------------------------------------------------------------- radio API */
class FlexRadio extends EventEmitter {
  constructor() {
    super();
    this._reset();
  }
  _reset() {
    this.sock = null; this.udp = null; this.host = null;
    this.version = null; this.handle = null; this.seq = 1;
    this.pending = new Map(); this.buf = '';
    this.slices = new Map();     // index -> status kv
    this.clients = new Map();    // handle -> {handle, client_id, program, station, connected}
    this.radioInfo = {};
    this.boundClientId = null;   // GUI client we are bound to
    this.isGui = false;          // headless mode: we registered as GUI client
    this.panId = null;
    this.createdSlices = new Map(); // letter -> index created by Flex-FTR
    this.connected = false;
    this.udpRegTimer = null;
    this.pingTimer = null;
    this.txState = 'READY';       // interlock state
    this.transmitting = false;
    this.mic = null;              // shared DAX MIC stream {id, refs}
  }

  connect(host, port = API_PORT, timeoutMs = 6000) {
    if (this.connected) return Promise.resolve();
    this.host = host;
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ host, port });
      this.sock = sock;
      sock.setNoDelay(true);
      sock.setKeepAlive(true, 10000);
      let done = false;
      const t = setTimeout(() => { if (!done) { done = true; sock.destroy(); reject(new Error(`Timed out connecting to ${host}:${port}`)); } }, timeoutMs);
      this.once('_handle', async () => {
        if (done) return; done = true; clearTimeout(t);
        this.connected = true;
        try {
          await this.send('client program Flex-FTR');
          await this.send('sub radio all');
          await this.send('sub client all');
          await this.send('sub slice all');
          await this.send('sub tx all').catch(() => {});
          await this._openUdp();
          this.pingTimer = setInterval(() => this.send('ping').catch(() => {}), 10000);
          this.emit('connected', { host, version: this.version, handle: this.handle });
          resolve();
        } catch (e) { reject(e); }
      });
      sock.on('data', (d) => this._onData(d));
      sock.on('error', (err) => {
        if (!done) { done = true; clearTimeout(t); reject(err); }
        this.emit('log', `TCP error: ${err.message}`);
      });
      sock.on('close', () => {
        const was = this.connected;
        this._teardown();
        if (was) this.emit('disconnected');
      });
    });
  }

  disconnect() {
    if (this.sock) { try { this.sock.end(); this.sock.destroy(); } catch (_) {} }
    this._teardown();
    this.emit('disconnected');
  }

  _teardown() {
    clearInterval(this.udpRegTimer); clearInterval(this.pingTimer);
    for (const [, p] of this.pending) p.reject(new Error('Disconnected'));
    if (this.udp) try { this.udp.close(); } catch (_) {}
    const host = this.host;
    this._reset();
    this.host = host;
  }

  _onData(d) {
    this.buf += d.toString('utf8');
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      if (line) this._onLine(line);
    }
  }

  _onLine(line) {
    const c = line[0];
    if (c === 'V') { this.version = line.slice(1); return; }
    if (c === 'H') { this.handle = line.slice(1); this.emit('_handle'); return; }
    if (c === 'R') {
      const [seqStr, codeStr, ...rest] = line.slice(1).split('|');
      const p = this.pending.get(Number(seqStr));
      if (p) { this.pending.delete(Number(seqStr)); p.resolve({ code: parseInt(codeStr, 16) >>> 0, msg: rest.join('|') }); }
      return;
    }
    if (c === 'S') { const bar = line.indexOf('|'); this._onStatus(line.slice(bar + 1)); return; }
    if (c === 'M') { const bar = line.indexOf('|'); this.emit('log', `Radio: ${line.slice(bar + 1)}`); }
  }

  _onStatus(s) {
    const tok = s.split(' ');
    const kind = tok[0];
    if (kind === 'slice') {
      const idx = Number(tok[1]);
      const kv = parseKV(tok.slice(2));
      if (kv.in_use === '0') this.slices.delete(idx);
      else this.slices.set(idx, Object.assign(this.slices.get(idx) || { index: idx }, kv));
      this.emit('slices', this.sliceList());
    } else if (kind === 'client') {
      const h = tok[1];
      if (tok[2] === 'disconnected') this.clients.delete(parseInt(h, 16) >>> 0);
      else if (tok[2] === 'connected') {
        const kv = parseKV(tok.slice(3));
        const key = parseInt(h, 16) >>> 0;
        this.clients.set(key, Object.assign(this.clients.get(key) || {}, { handle: hex(key) }, kv));
      }
      this.emit('clients', this.guiClients());
    } else if (kind === 'interlock') {
      const kv = parseKV(tok.slice(1));
      if (kv.state) {
        this.txState = kv.state;
        const tx = kv.state === 'TRANSMITTING' || kv.state === 'UNKEY_REQUESTED';
        if (tx !== this.transmitting) { this.transmitting = tx; this.emit('tx', tx); }
      }
    } else if (kind === 'radio') {
      Object.assign(this.radioInfo, parseKV(tok.slice(1)));
    }
  }

  send(cmd, timeoutMs = 5000) {
    if (!this.sock || this.sock.destroyed) return Promise.reject(new Error('Not connected to radio'));
    const seq = this.seq++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(seq); reject(new Error(`No response to "${cmd}"`)); }, timeoutMs);
      this.pending.set(seq, {
        resolve: (r) => { clearTimeout(t); resolve(r); },
        reject: (e) => { clearTimeout(t); reject(e); },
      });
      this.sock.write(`C${seq}|${cmd}\n`);
    });
  }

  async sendOk(cmd) {
    const r = await this.send(cmd);
    if (r.code !== 0) throw new Error(`Radio rejected "${cmd}" (0x${r.code.toString(16).toUpperCase()}${r.msg ? ': ' + r.msg : ''})`);
    return r;
  }

  /* ---- clients / binding ---- */
  guiClients() {
    return [...this.clients.values()].filter((c) => c.client_id && !sameHandle(c.handle, this.handle))
      .map((c) => ({ handle: c.handle, client_id: c.client_id, program: c.program || '', station: c.station || '' }));
  }
  boundHandle() {
    if (this.isGui) return this.handle;
    if (!this.boundClientId) return null;
    const c = [...this.clients.values()].find((x) => x.client_id === this.boundClientId);
    return c ? c.handle : null;
  }

  /** mode: 'auto' | 'headless' | <client_id> */
  async applyStation(mode) {
    if (mode === 'headless') {
      if (!this.isGui) {
        await this.sendOk('client gui');
        this.isGui = true; this.boundClientId = null;
        this.emit('log', 'Running headless: Flex-FTR registered as a GUI client');
      }
      return;
    }
    let target = mode;
    if (!target || target === 'auto') {
      const g = this.guiClients();
      if (!g.length) return; // nothing to bind to yet
      target = (g.find((c) => /smartsdr|maestro/i.test(c.program)) || g[0]).client_id;
    }
    if (target && target !== this.boundClientId) {
      await this.sendOk(`client bind client_id=${target}`);
      this.boundClientId = target;
      const c = this.guiClients().find((x) => x.client_id === target);
      this.emit('log', `Bound to station ${c ? (c.station || c.program) : target}`);
    }
  }

  /* ---- slices ---- */
  sliceList() {
    return [...this.slices.values()].map((s) => ({
      index: s.index, letter: s.index_letter || String.fromCharCode(65 + s.index),
      freq: s.RF_frequency ? Number(s.RF_frequency) : null, mode: s.mode || '',
      dax: s.dax || '0', owner: s.client_handle || '', tx: s.tx === '1',
      mine: !!this.boundHandle() && sameHandle(s.client_handle, this.boundHandle()),
    }));
  }

  findSlice(letter) {
    const owner = this.boundHandle();
    const all = this.sliceList();
    let s = all.find((x) => x.letter === letter && (!owner || sameHandle(x.owner, owner)));
    if (!s && !owner) s = all.find((x) => x.letter === letter);
    return s ? s.index : null;
  }

  async ensurePanadapter() {
    if (this.panId) return this.panId;
    const r = await this.sendOk('display panafall create x=100 y=100');
    this.panId = r.msg.trim().split(/[\s,]/)[0];
    return this.panId;
  }

  async getOrCreateSlice(letter, freqMHz, mode, create) {
    let idx = this.findSlice(letter);
    if (idx == null && this.createdSlices.has(letter) && this.slices.has(this.createdSlices.get(letter))) idx = this.createdSlices.get(letter);
    if (idx != null) return idx;
    if (!create) throw new Error(`Slice ${letter} is not open on the radio for this station`);
    const f = Number(freqMHz).toFixed(6);
    let cmd = `slice create freq=${f} mode=${mode}`;
    if (this.isGui) cmd = `slice create pan=${await this.ensurePanadapter()} freq=${f} mode=${mode}`;
    const r = await this.sendOk(cmd);
    idx = parseInt(r.msg, 10);
    if (Number.isNaN(idx)) throw new Error(`Unexpected slice create reply: ${r.msg}`);
    this.createdSlices.set(letter, idx);
    this.emit('log', `Created slice index ${idx} for ${letter}`);
    return idx;
  }

  async tuneSlice(idx, freqMHz, mode, daxCh) {
    await this.sendOk(`slice tune ${idx} ${Number(freqMHz).toFixed(6)}`);
    if (mode) await this.sendOk(`slice set ${idx} mode=${mode}`);
    if (daxCh != null) await this.sendOk(`slice set ${idx} dax=${daxCh}`);
  }

  /** true if this slice is the transmit slice (or the radio does not report it) */
  isTxSlice(idx) {
    const all = [...this.slices.values()];
    if (!all.some((s) => s.tx !== undefined)) return true;
    const s = this.slices.get(idx);
    return !!s && s.tx === '1';
  }

  /* ---- DAX MIC (transmit audio), shared by all recordings ---- */
  get micStreamId() { return this.mic ? this.mic.id : null; }
  async acquireMic() {
    if (this.mic) { this.mic.refs++; return this.mic.id; }
    this._udpRegister();
    const r = await this.sendOk('stream create type=dax_mic');
    const id = parseInt(r.msg.trim(), 16) >>> 0;
    if (!id) throw new Error(`Unexpected DAX MIC stream reply: ${r.msg}`);
    this.mic = { id, refs: 1 };
    return id;
  }
  async releaseMic() {
    if (!this.mic) return;
    if (--this.mic.refs > 0) return;
    const id = this.mic.id; this.mic = null;
    await this.removeStream(id);
  }

  /* ---- DAX audio ---- */
  _openUdp() {
    return new Promise((resolve, reject) => {
      const u = dgram.createSocket('udp4');
      u.on('message', (m) => this._onVita(m));
      u.on('error', (e) => this.emit('log', `UDP error: ${e.message}`));
      u.bind(0, async () => {
        this.udp = u;
        const port = u.address().port;
        // SmartSDR v1/v2 style
        this.send(`client udpport ${port}`).catch(() => {});
        // SmartSDR v3+ style: register our UDP socket with the radio
        this._udpRegister();
        resolve();
      });
      u.once('error', reject);
    });
  }
  _udpRegister() {
    if (!this.udp || !this.handle) return;
    const msg = Buffer.from(`client udp_register handle=0x${this.handle}`);
    let n = 0;
    clearInterval(this.udpRegTimer);
    const fire = () => { try { this.udp.send(msg, UDP_REGISTER_PORT, this.host); } catch (_) {} };
    fire();
    this.udpRegTimer = setInterval(() => { fire(); if (++n >= 5) clearInterval(this.udpRegTimer); }, 250);
  }

  async createDaxStream(ch) {
    this._udpRegister();
    const r = await this.sendOk(`stream create type=dax_rx dax_channel=${ch}`);
    const id = parseInt(r.msg.trim(), 16) >>> 0;
    if (!id) throw new Error(`Unexpected stream create reply: ${r.msg}`);
    return id;
  }
  async removeStream(id) {
    try { await this.send(`stream remove ${hex(id)}`); } catch (_) {}
  }

  _onVita(b) {
    if (b.length < 28) return;
    const w0 = b.readUInt32BE(0);
    const type = w0 >>> 28;
    if (type !== 1 && type !== 3) return;               // IF data with stream id
    const hasClass = (w0 >>> 27) & 1;
    const hasTrailer = (w0 >>> 26) & 1;
    const tsi = (w0 >>> 22) & 3, tsf = (w0 >>> 20) & 3;
    const sizeBytes = (w0 & 0xffff) * 4;
    const streamId = b.readUInt32BE(4);
    let off = 8, pktClass = 0;
    if (hasClass) { pktClass = b.readUInt32BE(12) & 0xffff; off += 8; }
    if (tsi) off += 4;
    if (tsf) off += 8;
    const end = Math.min(b.length, sizeBytes || b.length) - (hasTrailer ? 4 : 0);
    if (end <= off) return;
    if (!this.listenerCount('audio')) return;
    let mono;
    if (pktClass === 0x0123) {                          // int16 mono (reduced bandwidth)
      const n = (end - off) >> 1;
      mono = new Float32Array(n);
      for (let i = 0; i < n; i++) mono[i] = b.readInt16BE(off + i * 2) / 32768;
    } else {                                            // float32 stereo (0x03E3, default)
      const n = (end - off) >> 3;
      mono = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const p = off + i * 8;
        mono[i] = (b.readFloatBE(p) + b.readFloatBE(p + 4)) * 0.5;
      }
    }
    this.emit('audio', streamId, mono);
  }
}

module.exports = { FlexRadio, FlexDiscovery, DAX_SAMPLE_RATE, hex, sameHandle };
