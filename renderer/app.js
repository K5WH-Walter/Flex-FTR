'use strict';
/* Flex-FTR renderer */
const $ = (id) => document.getElementById(id);
const api = window.ftr;
let S = null;            // last state from main
let editingId = null;
let recOn = false;
let trOn = false;
let settingsLoaded = false;

const pad = (n) => String(n).padStart(2, '0');
const utc = () => S && S.settings.timeBase === 'utc';
function dateStr(d, u) { return u ? `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function timeStr(d, u) { return u ? `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function hms(s) { s = Math.max(0, s | 0); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; }
function size(b) { return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : (b / 1024).toFixed(0) + ' kB'; }
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function msg(text, kind = '') { const m = $('formMsg'); m.textContent = text; m.className = 'msg ' + kind; if (text) setTimeout(() => { if (m.textContent === text) m.textContent = ''; }, 6000); }

/* ---------------- presets ---------------- */
function buildPresets() {
  const sel = $('fPreset');
  sel.innerHTML = '<option value="">Custom frequency…</option>';
  for (const g of window.FTR_PRESETS) {
    const og = document.createElement('optgroup'); og.label = g.group;
    for (const [label, f, mode] of g.items) {
      const o = document.createElement('option'); o.value = `${f}|${mode}`; o.textContent = `${label}  —  ${f.toFixed(4)}`; og.appendChild(o);
    }
    sel.appendChild(og);
  }
  sel.addEventListener('change', () => {
    if (!sel.value) return;
    const [f, mode] = sel.value.split('|');
    $('fFreq').value = Number(f).toFixed(4); $('fMode').value = mode;
    if (!$('fName').value || $('fName').dataset.auto === '1') { $('fName').value = sel.selectedOptions[0].textContent.split('  —')[0]; $('fName').dataset.auto = '1'; }
  });
  $('fFreq').addEventListener('input', syncPreset);
  $('fName').addEventListener('input', () => { $('fName').dataset.auto = '0'; });
}
function syncPreset() {
  const f = Number($('fFreq').value);
  const sel = $('fPreset');
  const opt = [...sel.querySelectorAll('option')].find((o) => o.value && Math.abs(Number(o.value.split('|')[0]) - f) < 1e-6);
  sel.value = opt ? opt.value : '';
}

/* ---------------- record toggle ---------------- */
function setRec(on) {
  recOn = !!on;
  $('recToggle').classList.toggle('on', recOn);
  $('recToggle').setAttribute('aria-pressed', recOn);
  $('recLabel').textContent = recOn ? 'Record audio ON' : 'Record audio OFF';
  syncFormat();
}
function setTr(on) {
  trOn = !!on;
  $('trToggle').classList.toggle('on', trOn);
  $('trToggle').setAttribute('aria-pressed', trOn);
  $('trLabel').textContent = trOn ? 'Transcribe ON' : 'Transcribe OFF';
  syncFormat();
}
function syncFormat() {
  $('brWrap').style.display = $('fFormat').value === 'mp3' ? '' : 'none';
  $('txGainWrap').style.display = $('fTx').checked ? '' : 'none';
  $('recOpts').classList.toggle('hidden', !recOn);
  $('trOpts').classList.toggle('hidden', !trOn);
  $('srcOpts').classList.toggle('disabled', !(recOn || trOn));
}

/* ---------------- form ---------------- */
function defaults() {
  const u = utc();
  const t = new Date(Date.now() + 5 * 60000); t.setSeconds(0, 0);
  const t2 = new Date(t.getTime() + 30 * 60000);
  return {
    id: null, name: '', freq: 14.074, mode: 'DIGU', slice: 'A', dax: 1,
    date: dateStr(t, u), start: timeStr(t, u), stop: timeStr(t2, u), repeat: 'once',
    record: true, format: (S && S.settings.defaultFormat) || 'mp3', bitrate: (S && S.settings.bitrate) || 64,
    folder: (S && S.settings.defaultFolder) || '', txAudio: false, txGainDb: 0,
    transcribe: false, trLive: true, trFile: true,
  };
}
function fillForm(e) {
  editingId = e.id || null;
  $('fName').value = e.name || ''; $('fName').dataset.auto = e.name ? '0' : '1';
  $('fFreq').value = Number(e.freq).toFixed(4); syncPreset();
  $('fMode').value = e.mode; $('fSlice').value = e.slice; $('fDax').value = String(e.dax || 1);
  $('fDate').value = e.date; $('fStart').value = e.start; $('fStop').value = e.stop; $('fRepeat').value = e.repeat || 'once';
  setRec(e.record); $('fFormat').value = e.format || 'mp3'; $('fBitrate').value = String(e.bitrate || 64); $('fFolder').value = e.folder || '';
  $('fTx').checked = !!e.txAudio; $('fTxGain').value = String(e.txGainDb || 0);
  setTr(!!e.transcribe); $('fTrLive').checked = e.trLive !== false; $('fTrFile').checked = e.trFile !== false;
  syncFormat();
  $('saveBtn').textContent = editingId ? 'Save changes' : 'Add schedule';
  $('editorTitle').textContent = editingId ? (e.name || 'Schedule') : 'New schedule';
  $('editingTag').classList.toggle('hidden', !editingId);
  highlightRow();
}
function readForm() {
  const e = {
    id: editingId, name: $('fName').value.trim(), freq: Number($('fFreq').value), mode: $('fMode').value,
    slice: $('fSlice').value, dax: Number($('fDax').value), date: $('fDate').value, start: $('fStart').value,
    stop: $('fStop').value, repeat: $('fRepeat').value, record: recOn, format: $('fFormat').value,
    bitrate: Number($('fBitrate').value), folder: $('fFolder').value.trim(),
    txAudio: $('fTx').checked, txGainDb: Number($('fTxGain').value),
    transcribe: trOn, trLive: $('fTrLive').checked, trFile: $('fTrFile').checked,
  };
  if (editingId && S) { const cur = S.entries.find((x) => x.id === editingId); if (cur) e.enabled = cur.enabled; }
  return e;
}
function validate(e) {
  if (!(e.freq > 0.03 && e.freq < 2000)) return 'Enter a valid frequency in MHz.';
  if (!e.date) return 'Pick a date.';
  if (!e.start || !e.stop) return 'Set both start and stop times.';
  if (e.start === e.stop) return 'Start and stop times are the same.';
  if ((e.record || (e.transcribe && e.trFile)) && !e.folder) return 'Choose a folder for the recordings and transcripts.';
  if (e.transcribe && !e.trLive && !e.trFile) return 'Transcribe is on: choose Show live and/or Save transcript file.';
  return null;
}
async function save() {
  const e = readForm(); const err = validate(e);
  if (err) { msg(err, 'err'); return null; }
  const saved = await api.saveEntry(e);
  editingId = saved.id;
  $('saveBtn').textContent = 'Save changes'; $('editingTag').classList.remove('hidden');
  $('editorTitle').textContent = saved.name || 'Schedule';
  msg('Schedule saved.', 'ok');
  await refresh();
  return saved;
}

/* ---------------- table ---------------- */
function statusCell(e) {
  const cls = { Recording: 'rec', 'Recording TX': 'rectx', Transcribing: 'trs', 'Transcribing TX': 'rectx', 'On air': 'air', Scheduled: 'sch', Done: 'done', Expired: 'exp', Disabled: 'dis', 'Starting…': 'air' }[e.status] || '';
  let extra = '';
  if (e.running) {
    extra = `<div class="sub">${hms(e.elapsed)}${e.record ? ' · ' + size(e.bytes) : ''}${e.txAudio && e.txSecs ? ' · TX ' + hms(e.txSecs).replace(/^00:/, '') : ''}${e.until ? ' · ends ' + timeStr(new Date(e.until), utc()) : ' · manual'}</div>`;
  } else if (e.next) {
    const s = Math.round((e.next - S.now) / 1000);
    extra = `<div class="sub">in ${s > 86400 ? Math.floor(s / 86400) + 'd ' : ''}${hms(s % 86400)}</div>`;
  }
  return `<span class="st ${cls}">${e.status.startsWith('Recording') ? '● ' : ''}${e.status}</span>${extra}`;
}
function captureCell(e) {
  if (!e.record && !e.transcribe) return '<span class="muted">tune only</span>';
  const b = [];
  if (e.record) b.push(`<span class="fmt">${e.format.toUpperCase()}</span>`);
  if (e.transcribe) b.push(`<span class="trb" title="Transcribe${e.trLive !== false ? ' · live' : ''}${e.trFile !== false ? ' · .txt file' : ''}">✎ ${e.trFile !== false ? 'TXT' : 'LIVE'}</span>`);
  if (e.txAudio) b.push('<span class="txb" title="Includes my transmit audio">+TX</span>');
  return b.join(' ') + ` <span class="muted">DAX ${e.dax}</span>`;
}
function renderTable() {
  const tb = $('tbody');
  const rows = S.entries.slice().sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  $('empty').style.display = rows.length ? 'none' : '';
  const html = rows.map((e) => `
    <tr data-id="${e.id}" class="${e.running ? 'running' : ''} ${e.id === editingId ? 'sel' : ''}">
      <td><input type="checkbox" class="en" ${e.enabled ? 'checked' : ''} title="Enabled"></td>
      <td class="nm">${esc(e.name) || '<span class="muted">—</span>'}</td>
      <td class="mono">${Number(e.freq).toFixed(4)}</td>
      <td>${esc(e.mode)}</td>
      <td class="mono">${esc(e.slice)}</td>
      <td class="mono when">${e.repeat === 'daily' ? '<span class="rpt">DAILY</span>' : esc(e.date)}<div>${esc(e.start)}–${esc(e.stop)}</div></td>
      <td>${captureCell(e)}</td>
      <td class="stc">${statusCell(e)}</td>
      <td class="acts">
        ${e.running ? '<button class="ib stop" data-a="stop" title="Stop">■</button>' : '<button class="ib go" data-a="start" title="Start now">▶</button>'}
        ${e.file ? '<button class="ib" data-a="show" title="Show file">📂</button>' : ''}
        <button class="ib" data-a="edit" title="Edit">✎</button>
        <button class="ib del" data-a="del" title="Delete">🗑</button>
      </td>
    </tr>`).join('');
  if (tb.dataset.html !== html) { tb.dataset.html = html; tb.innerHTML = html; }
}
function highlightRow() { document.querySelectorAll('#tbody tr').forEach((tr) => tr.classList.toggle('sel', tr.dataset.id === editingId)); }

$('tbody').addEventListener('click', async (ev) => {
  const tr = ev.target.closest('tr'); if (!tr) return;
  const id = tr.dataset.id; const e = S.entries.find((x) => x.id === id);
  if (ev.target.classList.contains('en')) { await api.enableEntry(id, ev.target.checked); return refresh(); }
  const a = ev.target.dataset.a;
  try {
    if (a === 'start') { await api.startEntry(id); }
    else if (a === 'stop') { await api.stopEntry(id); }
    else if (a === 'show') { api.showFile(e.file); }
    else if (a === 'del') {
      if (confirm(`Delete schedule "${e.name || e.freq + ' MHz'}"?`)) { await api.deleteEntry(id); if (editingId === id) fillForm(defaults()); }
    } else if (a === 'edit' || !a) { if (!ev.target.closest('button,input')) fillForm(e); else if (a === 'edit') fillForm(e); }
  } catch (err) { msg(cleanErr(err), 'err'); }
  refresh();
});
function cleanErr(e) { return String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }

/* ---------------- header / radio ---------------- */
function setOptions(sel, html) {
  if (sel.dataset.html === html) return false;
  sel.dataset.html = html; sel.innerHTML = html; return true;
}
function renderHeader() {
  const sel = $('radioSelect');
  const cur = sel.value;
  const n = S.radios.length;
  setOptions(sel, `<option value="">${n ? `— ${n} radio${n > 1 ? 's' : ''} found —` : '— searching for radios… —'}</option>` + S.radios.map((r) =>
    `<option value="${esc(r.ip)}">${esc(r.nickname || r.model)} · ${esc(r.model)} · ${esc(r.ip)}</option>`).join(''));
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  const ipBox = $('radioIp');
  if (document.activeElement !== ipBox && !ipBox.value) ipBox.value = S.settings.radioHost || '';
  if (!sel.value && n) {
    const match = S.radios.find((r) => r.ip === ipBox.value) || (!ipBox.value && S.radios[0]);
    if (match) { sel.value = match.ip; if (!ipBox.value) ipBox.value = match.ip; }
  }

  const pill = $('connPill');
  pill.className = 'pill ' + (S.connected ? 'on' : 'off');
  pill.textContent = S.connected ? `${S.radioName || 'Radio'} · ${S.host}` : 'Offline';
  $('connectBtn').textContent = S.connected ? 'Disconnect' : 'Connect';
  $('txPill').classList.toggle('hidden', !(S.connected && S.transmitting));

  const st = $('stationSelect');
  const want = S.settings.station || 'auto';
  const changed = setOptions(st, '<option value="auto">Auto (bind to SmartSDR)</option><option value="headless">Headless (no SmartSDR)</option>' +
    S.clients.map((c) => `<option value="${esc(c.client_id)}">${esc(c.station || 'Station')} · ${esc(c.program)}</option>`).join(''));
  if ((changed || !settingsLoaded) && [...st.options].some((o) => o.value === want)) st.value = want;

  const chips = $('sliceChips');
  chips.innerHTML = !S.connected ? '<span class="muted">Not connected</span>'
    : (S.slices.length ? S.slices.map((s) => `<span class="chip ${s.mine ? 'mine' : ''}"><b>${esc(s.letter)}</b> ${s.freq ? s.freq.toFixed(6) : '—'} ${esc(s.mode)}${s.dax !== '0' ? ` · DAX ${esc(s.dax)}` : ''}</span>`).join('')
      : '<span class="muted">No slices open</span>');

  if (!settingsLoaded) {
    $('timeBase').value = S.settings.timeBase || 'local';
    $('createSlice').checked = S.settings.createSlice !== false;
    settingsLoaded = true;
  }
  document.querySelectorAll('[data-tb]').forEach((n) => { n.textContent = utc() ? '(UTC)' : '(local)'; });
}

function tickClocks() {
  const d = new Date();
  $('clkLocal').textContent = d.toLocaleTimeString([], { hour12: false });
  $('clkUtc').textContent = d.toISOString().slice(11, 19);
}

async function refresh() { S = await api.state(); renderHeader(); renderTable(); }

$('radioSelect').addEventListener('change', () => { if ($('radioSelect').value) $('radioIp').value = $('radioSelect').value; });
$('connectBtn').addEventListener('click', async () => {
  const btn = $('connectBtn'); btn.disabled = true;
  try {
    if (S.connected) await api.disconnect();
    else {
      const host = $('radioIp').value.trim() || $('radioSelect').value;
      if (!host) { msg('Pick a discovered radio or type its IP address.', 'err'); return; }
      $('connPill').textContent = 'Connecting…';
      await api.connect(host);
    }
  } catch (e) { msg(cleanErr(e), 'err'); } finally { btn.disabled = false; refresh(); }
});
$('stationSelect').addEventListener('change', () => api.saveSettings({ station: $('stationSelect').value }).then(refresh));
$('timeBase').addEventListener('change', async () => {
  await api.saveSettings({ timeBase: $('timeBase').value }); await refresh();
  msg(`Schedule times are now interpreted as ${$('timeBase').value.toUpperCase()}.`, 'ok');
});
$('createSlice').addEventListener('change', () => api.saveSettings({ createSlice: $('createSlice').checked }));
$('stopAllBtn').addEventListener('click', async () => { await api.stopAll(); refresh(); });

/* ---------------- editor buttons ---------------- */
$('recToggle').addEventListener('click', () => setRec(!recOn));
$('fTx').addEventListener('change', syncFormat);
$('trToggle').addEventListener('click', () => setTr(!trOn));
$('fFormat').addEventListener('change', () => { syncFormat(); api.saveSettings({ defaultFormat: $('fFormat').value }); });
$('fSlice').addEventListener('change', () => { $('fDax').value = String($('fSlice').value.charCodeAt(0) - 64); });
$('browseBtn').addEventListener('click', async () => {
  const p = await api.pickFolder($('fFolder').value);
  if (p) { $('fFolder').value = p; api.saveSettings({ defaultFolder: p }); }
});
$('openBtn').addEventListener('click', () => api.openFolder($('fFolder').value));
$('saveBtn').addEventListener('click', save);
$('clearBtn').addEventListener('click', () => { fillForm(defaults()); msg(''); });
$('startBtn').addEventListener('click', async () => {
  const e = await save(); if (!e) return;
  try { await api.startEntry(e.id); msg('Started.', 'ok'); } catch (err) { msg(cleanErr(err), 'err'); }
  refresh();
});
$('stopBtn').addEventListener('click', async () => {
  if (!editingId) { msg('Nothing selected to stop — use ■ Stop all or the row button.', 'err'); return; }
  await api.stopEntry(editingId); refresh();
});

/* ---------------- transcript panel ---------------- */
let activeTab = 'log';
let TR = null;
function showTab(t) {
  activeTab = t;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
  $('log').classList.toggle('hidden', t !== 'log');
  $('trPane').classList.toggle('hidden', t !== 'tr');
  $('trTools').classList.toggle('hidden', t !== 'tr');
  if (t === 'tr') $('trBadge').classList.add('hidden');
}
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

function renderTr(info) {
  if (!info) return;
  TR = info;
  setOptions($('trModel'), info.models.map((m) =>
    `<option value="${esc(m.id)}">${esc(m.label)} · ${m.installed ? '✓ installed' : '~' + m.mb + ' MB'}</option>`).join(''));
  if (document.activeElement !== $('trModel')) $('trModel').value = info.model;
  setOptions($('trLang'), info.languages.map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join(''));
  if (document.activeElement !== $('trLang')) $('trLang').value = info.language;
  $('trLang').classList.toggle('hidden', String(info.model).endsWith('.en'));
  if (document.activeElement !== $('trSrt')) $('trSrt').checked = !!(S && S.settings.trSrt);

  const cur = info.models.find((m) => m.id === info.model);
  let html;
  if (info.state === 'downloading') html = `<span class="spin">⇩</span> ${esc(info.message)} <span class="bar"><i style="width:${info.pct}%"></i></span>`;
  else if (info.state === 'loading') html = `<span class="spin">⟳</span> ${esc(info.message)}`;
  else if (info.state === 'error') html = `<span class="err">⚠ ${esc(info.message)}</span>`;
  else if (info.state === 'ready') html = `<span class="ok">●</span> ${esc(info.message)} · runs on this computer, no internet needed`;
  else html = cur && cur.installed ? `Whisper ${esc(cur.id)} installed · loads on first use`
    : `The Whisper ${esc(info.model)} model (~${cur ? cur.mb : '?'} MB) downloads once, the first time you transcribe. <button id="trGetBtn" class="btn sm">Download now</button>`;
  if ($('trStatus').dataset.html !== html) { $('trStatus').dataset.html = html; $('trStatus').innerHTML = html; const g = $('trGetBtn'); if (g) g.onclick = () => api.trPreload(); }
  $('trJobs').innerHTML = info.jobs.map((j) =>
    `<div class="job"><span>✎ ${esc(j.name)}</span><span class="bar"><i style="width:${j.pct}%"></i></span><span class="mono">${j.pct}%</span><button class="ib" data-cancel="${esc(j.sid)}" title="Cancel">✕</button></div>`).join('');
}
$('trJobs').addEventListener('click', (ev) => { const sid = ev.target.dataset.cancel; if (sid) api.trCancel(sid); });
$('trModel').addEventListener('change', async () => { renderTr(await api.trSettings({ trModel: $('trModel').value })); });
$('trLang').addEventListener('change', async () => { renderTr(await api.trSettings({ trLanguage: $('trLang').value })); });
$('trSrt').addEventListener('change', async () => { await api.trSettings({ trSrt: $('trSrt').checked }); refresh(); });
$('trFilesBtn').addEventListener('click', async () => { const ids = await api.trPickFiles(); if (ids.length) showTab('tr'); });
$('trClearBtn').addEventListener('click', () => { $('trLines').innerHTML = ''; });

function addTranscript(g) {
  const box = $('trLines');
  const empty = box.querySelector('.tr-empty'); if (empty) empty.remove();
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 8;
  const div = document.createElement('div');
  div.className = 'tl' + (g.label === 'TX' ? ' tx' : '');
  div.innerHTML = `<span class="tw mono">${esc(g.when)}</span><span class="tn">${esc(g.name)}</span>${g.label ? `<span class="tlb ${g.label === 'TX' ? 'tx' : 'rx'}">${esc(g.label)}</span>` : ''}<span class="tt">${esc(g.text)}</span>`;
  box.appendChild(div);
  while (box.children.length > 1500) box.firstChild.remove();
  if (atBottom) box.scrollTop = box.scrollHeight;
  if (activeTab !== 'tr') $('trBadge').classList.remove('hidden');
}

/* ---------------- log ---------------- */
function addLog(line) {
  const el = $('log');
  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
  el.textContent += line + '\n';
  if (el.textContent.length > 60000) el.textContent = el.textContent.slice(-50000);
  if (atBottom) el.scrollTop = el.scrollHeight;
}

/* ---------------- boot ---------------- */
(async () => {
  buildPresets();
  const info = await api.info();
  $('appVer').textContent = 'v' + info.version;
  $('zoomLink').addEventListener('click', (ev) => { ev.preventDefault(); api.openZoom(); });
  await refresh();
  fillForm(defaults());
  (await api.getLog()).forEach(addLog);
  api.onLog(addLog);
  api.onState((s) => { S = s; renderHeader(); renderTable(); renderTr(s.transcription); });
  api.onTranscript(addTranscript);
  api.onTrStatus(renderTr);
  renderTr(S.transcription);
  tickClocks(); setInterval(tickClocks, 250);
})();
