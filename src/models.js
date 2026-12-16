'use strict';
/* Flex-FTR — Whisper model catalog and one-time download (sherpa-onnx releases on GitHub) */
const fs = require('fs');
const path = require('path');
const { Readable, pipeline } = require('stream');

const BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/';

const MODELS = [
  { id: 'tiny.en', label: 'Tiny — English (fastest)', mb: 118, lang: 'en' },
  { id: 'base.en', label: 'Base — English (recommended)', mb: 209, lang: 'en' },
  { id: 'small.en', label: 'Small — English (most accurate, slower)', mb: 636, lang: 'en' },
  { id: 'tiny', label: 'Tiny — multilingual', mb: 116, lang: '' },
  { id: 'base', label: 'Base — multilingual', mb: 208, lang: '' },
  { id: 'small', label: 'Small — multilingual (slower)', mb: 639, lang: '' },
];

const LANGUAGES = [
  ['', 'Auto-detect'], ['en', 'English'], ['es', 'Spanish'], ['pt', 'Portuguese'], ['fr', 'French'],
  ['de', 'German'], ['it', 'Italian'], ['nl', 'Dutch'], ['ja', 'Japanese'], ['zh', 'Chinese'],
  ['ru', 'Russian'], ['uk', 'Ukrainian'], ['pl', 'Polish'], ['sv', 'Swedish'], ['fi', 'Finnish'],
  ['cs', 'Czech'], ['tr', 'Turkish'], ['ko', 'Korean'], ['id', 'Indonesian'], ['ar', 'Arabic'],
];

function modelInfo(id) { return MODELS.find((m) => m.id === id) || MODELS[1]; }
function modelDir(root, id) { return path.join(root, `whisper-${id}`); }
function modelFiles(root, id) {
  const d = modelDir(root, id);
  return {
    encoder: path.join(d, `${id}-encoder.int8.onnx`),
    decoder: path.join(d, `${id}-decoder.int8.onnx`),
    tokens: path.join(d, `${id}-tokens.txt`),
  };
}
function isInstalled(root, id) {
  const f = modelFiles(root, id);
  return fs.existsSync(path.join(modelDir(root, id), 'complete.json')) && Object.values(f).every((p) => fs.existsSync(p));
}

/**
 * Download and unpack a model. Only the int8 encoder/decoder and tokens are kept.
 * fetchFn: a WHATWG fetch (Electron net.fetch honours the system proxy).
 */
async function installModel(root, id, { fetchFn = fetch, onProgress = () => {}, signal } = {}) {
  if (isInstalled(root, id)) return modelFiles(root, id);
  const bz2 = require('unbzip2-stream');
  const tar = require('tar-stream');
  const info = modelInfo(id);
  const dir = modelDir(root, id);
  const tmp = dir + '.part';
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });

  const url = `${BASE}sherpa-onnx-whisper-${id}.tar.bz2`;
  const res = await fetchFn(url, { redirect: 'follow', signal });
  if (!res.ok) throw new Error(`Model download failed: HTTP ${res.status} from ${url}`);
  const total = Number(res.headers.get('content-length')) || info.mb * 1e6;
  let got = 0, lastPct = -1;
  const src = Readable.fromWeb(res.body);
  src.on('data', (c) => {
    got += c.length;
    const pct = Math.floor((got / total) * 100);
    if (pct !== lastPct) { lastPct = pct; onProgress({ id, pct, mb: Math.round(got / 1e6), totalMb: Math.round(total / 1e6) }); }
  });

  const want = new Set(Object.values(modelFiles(root, id)).map((p) => path.basename(p)));
  const extract = tar.extract();
  extract.on('entry', (header, stream, next) => {
    const name = path.basename(header.name);
    if (header.type === 'file' && want.has(name)) {
      const out = fs.createWriteStream(path.join(tmp, name));
      stream.pipe(out);
      out.on('finish', next);
      out.on('error', next);
    } else { stream.on('end', next); stream.resume(); }
  });
  await new Promise((resolve, reject) => {
    pipeline(src, bz2(), extract, (err) => (err ? reject(err) : resolve()));
  });
  for (const n of want) if (!fs.existsSync(path.join(tmp, n))) throw new Error(`Model archive is missing ${n}`);
  fs.writeFileSync(path.join(tmp, 'complete.json'), JSON.stringify({ id, url, installed: new Date().toISOString() }));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  return modelFiles(root, id);
}

module.exports = { MODELS, LANGUAGES, modelInfo, modelFiles, isInstalled, installModel };
