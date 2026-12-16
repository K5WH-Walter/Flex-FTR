'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ftr', {
  info: () => ipcRenderer.invoke('app:info'),
  openZoom: () => ipcRenderer.invoke('shell:openZoom'),
  state: () => ipcRenderer.invoke('state'),
  getLog: () => ipcRenderer.invoke('log:get'),
  connect: (host) => ipcRenderer.invoke('radio:connect', host),
  disconnect: () => ipcRenderer.invoke('radio:disconnect'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  saveEntry: (e) => ipcRenderer.invoke('entry:save', e),
  deleteEntry: (id) => ipcRenderer.invoke('entry:delete', id),
  enableEntry: (id, on) => ipcRenderer.invoke('entry:enable', id, on),
  startEntry: (id) => ipcRenderer.invoke('entry:start', id),
  stopEntry: (id) => ipcRenderer.invoke('entry:stop', id),
  stopAll: () => ipcRenderer.invoke('entry:stopAll'),
  pickFolder: (cur) => ipcRenderer.invoke('dialog:folder', cur),
  openFolder: (p) => ipcRenderer.invoke('shell:openFolder', p),
  showFile: (p) => ipcRenderer.invoke('shell:showFile', p),
  trSettings: (s) => ipcRenderer.invoke('tr:settings', s),
  trPreload: () => ipcRenderer.invoke('tr:preload'),
  trPickFiles: () => ipcRenderer.invoke('tr:pickFiles'),
  trCancel: (sid) => ipcRenderer.invoke('tr:cancel', sid),
  onTranscript: (fn) => ipcRenderer.on('transcript', (_e, g) => fn(g)),
  onTrStatus: (fn) => ipcRenderer.on('trStatus', (_e, s) => fn(s)),
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
  onLog: (fn) => ipcRenderer.on('log', (_e, l) => fn(l)),
});
