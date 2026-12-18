'use strict';
/* Flex-FTR — Flex Timer Recorder (Electron main process) */
const { app, BrowserWindow, ipcMain, dialog, shell, powerSaveBlocker } = require('electron');
const path = require('path');
const { FlexRadio, FlexDiscovery } = require('./src/flexradio');
const { Scheduler } = require('./src/scheduler');
const { Store } = require('./src/store');
const { TranscriptionService } = require('./src/transcription');

const ZOOM_URL = 'http://www.k5wh.net/zoom'; // the www is needed for the redirect
let win = null;
let store, radio, discovery, scheduler, transcriber, psbId = null;
const logLines = [];

/* macOS blocks local-network access until the user allows it (Privacy & Security > Local Network) */
const MAC_LAN_HINT = 'macOS may be blocking Flex-FTR from your local network. Open System Settings → Privacy & Security → Local Network, turn Flex-FTR ON, then quit and reopen Flex-FTR.';
function explainConnectError(e) {
  if (process.platform !== 'darwin') return e;
  const m = e.message || '';
  if (/Timed out|ETIMEDOUT/i.test(m)) {
    // no answer at all: almost always the network path or a wrong IP, not the macOS permission
    return new Error(`${m}. Check the radio's IP address and that this Mac is on the same network as the radio (not a guest Wi-Fi or a VPN that can't reach it). If the network is fine: ${MAC_LAN_HINT}`);
  }
  if (/EHOSTUNREACH|ENETUNREACH|EPERM|EACCES/i.test(m)) return new Error(`${m}. ${MAC_LAN_HINT}`);
  return e;
}

function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }
function log(msg) {
  const line = `${new Date().toISOString().slice(11, 19)}Z  ${msg}`;
  logLines.push(line); if (logLines.length > 500) logLines.shift();
  send('log', line);
}

function state() {
  return {
    connected: radio.connected,
    transmitting: radio.transmitting,
    host: radio.host,
    version: radio.version,
    radioName: radio.radioInfo.nickname || radio.radioInfo.model || '',
    station: radio.isGui ? 'headless' : radio.boundClientId,
    radios: discovery.list(),
    clients: radio.guiClients(),
    slices: radio.sliceList(),
    entries: scheduler.snapshot(),
    settings: store.settings,
    transcription: transcriber.info(),
    now: Date.now(),
  };
}
function pushState() { send('state', state()); }

function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 860, minWidth: 980, minHeight: 640,
    title: `Flex-FTR v${app.getVersion()} — Flex Timer Recorder by K5WH`,
    backgroundColor: '#0e1116',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.setMenuBarVisibility(false);
  // any link opens in the user's browser, never inside the app window
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (ev, url) => { if (/^https?:/.test(url)) { ev.preventDefault(); shell.openExternal(url); } });
  win.on('page-title-updated', (ev) => ev.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('close', (ev) => {
    if (scheduler.runs.size === 0) return;
    const r = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['Stop recordings and quit', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Recordings are in progress.', detail: 'Quitting will stop them and close the files.',
    });
    if (r === 1) ev.preventDefault();
  });
}

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'), {
    radioHost: '', station: 'auto', timeBase: 'local', createSlice: true,
    defaultFolder: path.join(app.getPath('music'), 'Flex-FTR'), defaultFormat: 'mp3', bitrate: 64,
    trModel: 'base.en', trLanguage: '', trSrt: false,
  });
  radio = new FlexRadio();
  discovery = new FlexDiscovery();
  transcriber = new TranscriptionService({
    modelRoot: path.join(app.getPath('userData'), 'models'),
    vadModel: path.join(__dirname, 'assets', 'silero_vad.onnx'),
    settings: store.settings,
  });
  scheduler = new Scheduler({ radio, store, transcriber });
  transcriber.on('log', log);
  transcriber.on('status', (s) => send('trStatus', s));
  transcriber.on('segment', (g) => send('transcript', g));

  radio.on('log', log);
  scheduler.on('log', log);
  radio.on('connected', (i) => { log(`Connected to radio ${i.host} (API ${i.version})`); pushState(); });
  radio.on('disconnected', () => { log('Disconnected from radio'); pushState(); });
  radio.on('slices', pushState);
  radio.on('clients', async () => {
    pushState();
    // late-arriving SmartSDR client: bind automatically
    if (radio.connected && (store.settings.station || 'auto') === 'auto' && !radio.boundClientId && !radio.isGui) {
      try { await radio.applyStation('auto'); } catch (e) { log(e.message); }
    }
  });
  scheduler.on('update', () => {
    const recording = scheduler.runs.size > 0;
    if (recording && psbId === null) psbId = powerSaveBlocker.start('prevent-app-suspension');
    if (!recording && psbId !== null) { powerSaveBlocker.stop(psbId); psbId = null; }
  });
  discovery.on('change', pushState);
  discovery.on('error', (e) => log(`Discovery: ${e.message} (enter the radio IP manually)${process.platform === 'darwin' ? ' — ' + MAC_LAN_HINT : ''}`));
  discovery.start();
  scheduler.start();
  setInterval(pushState, 1000);

  // reconnect watchdog: keep the link up when schedules are pending
  setInterval(async () => {
    if (radio.connected || !store.settings.radioHost || !store.settings.autoConnect) return;
    try { await radio.connect(store.settings.radioHost); await radio.applyStation(store.settings.station); } catch (_) {}
  }, 20000);

  /* ---------------- IPC ---------------- */
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), callsign: 'K5WH', zoom: ZOOM_URL }));
  ipcMain.handle('shell:openZoom', () => shell.openExternal(ZOOM_URL));
  ipcMain.handle('state', () => state());
  ipcMain.handle('log:get', () => logLines);
  ipcMain.handle('radio:connect', async (_e, host) => {
    store.settings.radioHost = host; store.settings.autoConnect = true; store.save();
    try { await radio.connect(host); }
    catch (e) { const x = explainConnectError(e); log(`Connect to ${host} failed: ${x.message}`); throw x; }
    await radio.applyStation(store.settings.station || 'auto');
    return state();
  });
  ipcMain.handle('radio:disconnect', async () => {
    await scheduler.stopAll('disconnect');
    store.settings.autoConnect = false; store.save();
    radio.disconnect();
    return state();
  });
  ipcMain.handle('settings:save', async (_e, s) => {
    const prevStation = store.settings.station;
    Object.assign(store.settings, s); store.save();
    if (radio.connected && s.station && s.station !== prevStation) {
      if (prevStation === 'headless' || radio.isGui) log('Station change takes effect after reconnecting.');
      else { try { await radio.applyStation(s.station); } catch (e) { log(e.message); } }
    }
    return state();
  });
  ipcMain.handle('tr:settings', (_e, s) => {
    Object.assign(store.settings, s); store.save();
    transcriber.configure();
    return transcriber.info();
  });
  ipcMain.handle('tr:preload', () => { transcriber.preload(); return true; });
  ipcMain.handle('tr:pickFiles', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Transcribe recordings', defaultPath: store.settings.defaultFolder,
      properties: ['openFile', 'multiSelections'], filters: [{ name: 'Audio', extensions: ['mp3', 'wav'] }],
    });
    if (r.canceled) return [];
    return r.filePaths.map((f) => transcriber.transcribeFile(f));
  });
  ipcMain.handle('tr:cancel', (_e, sid) => { transcriber.cancel(sid); return true; });
  ipcMain.handle('entry:save', (_e, entry) => { const e = scheduler.upsert(entry); log(`Saved schedule "${e.name || e.freq + ' MHz'}"`); return e; });
  ipcMain.handle('entry:delete', (_e, id) => { scheduler.remove(id); return true; });
  ipcMain.handle('entry:enable', (_e, id, on) => { scheduler.setEnabled(id, on); return true; });
  ipcMain.handle('entry:start', async (_e, id) => { await scheduler.startEntry(id, { auto: false }); return true; });
  ipcMain.handle('entry:stop', async (_e, id) => { await scheduler.stopEntry(id, 'manual stop'); return true; });
  ipcMain.handle('entry:stopAll', async () => { await scheduler.stopAll('stop all'); return true; });
  ipcMain.handle('dialog:folder', async (_e, current) => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose recording folder', defaultPath: current || store.settings.defaultFolder, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('shell:openFolder', (_e, p) => shell.openPath(p || store.settings.defaultFolder));
  ipcMain.handle('shell:showFile', (_e, p) => shell.showItemInFolder(p));

  createWindow();
  if (store.settings.radioHost && store.settings.autoConnect) {
    radio.connect(store.settings.radioHost).then(() => radio.applyStation(store.settings.station)).catch((e) => log(`Auto-connect failed: ${explainConnectError(e).message}`));
  }
  log(`Flex-FTR v${app.getVersion()} by K5WH started — questions: www.k5wh.net/zoom`);
});

let quitting = false;
app.on('before-quit', async (ev) => {
  if (quitting || !scheduler || scheduler.runs.size === 0) return;
  ev.preventDefault(); quitting = true;
  await scheduler.stopAll('application exit');
  await transcriber.shutdown().catch(() => {});
  app.quit();
});
app.on('window-all-closed', () => app.quit());
