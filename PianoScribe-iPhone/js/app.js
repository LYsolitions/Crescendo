import { processSong } from './pipeline.js';
import { renderPiano, wavBytes, midiBytes, pdfFromSvgs } from './outputs.js';

const $ = id => document.getElementById(id);
const SR = 22050;
const DEMO_LYRICS = `Morning light on the harbor wall
Quiet streets before the call
Coffee cold and the radio
Singing songs we used to know
Hold on to the summer sky
Paint it gold before it dies
Every wave that pulls away
Brings us back another day
Evening falls on the city square
Lanterns swinging in the air
Every window tells a tale
Paper boats with folded sails
Hold on to the summer sky
Paint it gold before it dies
Every wave that pulls away
Brings us back another day`;

// ---------- keyboard (also the progress bar)
const WHITE = 14;
{
  const k = $('keys');
  k.innerHTML = Array.from({ length: WHITE }, () => '<i></i>').join('') +
    [0, 1, 3, 4, 5, 7, 8, 10, 11, 12].map(i => `<b style="left:calc(${(i + 1) * 100 / WHITE}% - 3.5%)"></b>`).join('');
}
function progress(f) {
  const keys = [...$('keys').children].filter(e => e.tagName === 'I');
  keys.forEach((e, i) => e.classList.toggle('on', i < Math.round(f * WHITE)));
}
const status = (msg, f) => { $('status').textContent = msg; if (f != null) progress(f); };

// ---------- song link
$('link').addEventListener('input', () => {
  const u = $('link').value.trim();
  const ok = /^https:\/\/(open\.spotify\.com|(www\.|m\.|music\.)?youtube\.com|youtu\.be)\//.test(u);
  $('openLink').hidden = !ok;
  if (ok) { $('openLink').href = u; $('openLink').textContent = u.includes('spotify') ? 'Open in Spotify ↗' : 'Open in YouTube ↗'; }
});

// ---------- input audio
let input = null;   // {name, buffer: ArrayBuffer}
function setInput(name, buffer) {
  input = { name, buffer };
  $('fileName').textContent = 'Recording: ' + name;
  $('go').disabled = false;
  status('Ready. Tap “Make piano sheet music”.');
  if (!$('title').value) $('title').value = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
}
$('file').addEventListener('change', async e => {
  const f = e.target.files[0];
  if (f) setInput(f.name, await f.arrayBuffer());
});
$('demo').addEventListener('click', async () => {
  status('Loading the demo song…');
  const r = await fetch('demo.mp3');
  setInput('Demo song (made-up test song)', await r.arrayBuffer());
  $('title').value = 'Demo song'; $('artist').value = 'PianoScribe';
  if (!$('lyrics').value.trim()) $('lyrics').value = DEMO_LYRICS;
});

// Microphone works only when the page is opened directly (self-hosted), not inside Claude.
if (window.top === window.self && navigator.mediaDevices?.getUserMedia && window.MediaRecorder) {
  const btn = $('rec'); btn.hidden = false;
  let rec = null, chunks = [];
  btn.addEventListener('click', async () => {
    if (rec) { rec.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      rec = new MediaRecorder(stream); chunks = [];
      rec.ondataavailable = e => chunks.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        setInput('Microphone recording', await new Blob(chunks).arrayBuffer());
        rec = null; btn.textContent = '● Record now';
      };
      rec.start(); btn.textContent = '■ Stop recording';
      status('Recording… play the song near the phone, then tap Stop.');
    } catch { status('The microphone is not available here.'); }
  });
}

// ---------- decoding
async function decode(buf) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  const ab = await new Promise((res, rej) => ac.decodeAudioData(buf.slice(0), res, rej));
  ac.close?.();
  const secs = Math.min(ab.duration, 420);
  const off = new OfflineAudioContext(1, Math.ceil(secs * SR), SR);
  const src = off.createBufferSource(); src.buffer = ab; src.connect(off.destination); src.start();
  const out = await off.startRendering();
  return out.getChannelData(0);
}

// ---------- engines
let model = null;
async function transcribe(y, onPct) {
  const L = window.Libs, tf = L.tf;
  if (!model) {
    try { await tf.setBackend('webgl'); } catch { await tf.setBackend('cpu'); }
    await tf.ready();
    const M = window.BP_MODEL;
    const bin = Uint8Array.from(atob(M.weights), c => c.charCodeAt(0));
    model = tf.loadGraphModel(tf.io.fromMemory({ modelTopology: M.topology, weightSpecs: M.specs, weightData: bin.buffer }));
  }
  const bp = new L.BasicPitch(model);
  const fr = [], on = [], co = [];
  await bp.evaluateModel(y, (f, o, c) => { fr.push(...f); on.push(...o); co.push(...c); }, onPct);
  const notes = L.noteFramesToTime(L.addPitchBendsToNoteEvents(co, L.outputToNotesPoly(fr, on, 0.5, 0.3, 11)));
  return notes.map(n => {
    const b = n.pitchBends || [], m = b.reduce((x, y) => x + y, 0) / (b.length || 1);
    const v = b.length ? Math.sqrt(b.reduce((x, y) => x + (y - m) ** 2, 0) / b.length) : 0;
    return { s: n.startTimeSeconds, e: n.startTimeSeconds + n.durationSeconds, p: n.pitchMidi, a: n.amplitude, v };
  });
}

let vrvPromise = null;
function verovio() {
  if (!vrvPromise) vrvPromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'vendor/verovio-toolkit-wasm.js';
    s.onload = () => {
      const ready = () => res(new window.verovio.toolkit());
      if (window.verovio.module.calledRun) ready(); else window.verovio.module.onRuntimeInitialized = ready;
    };
    s.onerror = () => rej(new Error('Could not load the music engraver. Try again.'));
    document.head.appendChild(s);
  });
  return vrvPromise;
}

const tick = () => new Promise(r => setTimeout(r, 30));

// ---------- run
let last = null;
$('go').addEventListener('click', async () => {
  if (!input) return;
  $('go').disabled = true; $('results').hidden = true;
  const vrvP = verovio(); vrvP.catch(() => {});
  try {
    status('Reading the recording…', 0.05); await tick();
    const y = await decode(input.buffer);
    status('Listening to every note… 0%', 0.1); await tick();
    const events = await transcribe(y, p => status(`Listening to every note… ${Math.round(p * 100)}%`, 0.1 + 0.5 * p));
    const opts = {
      mode: document.querySelector('input[name=mode]:checked').value, meter: $('meter').value,
      simple: $('detail').value === 'simple', lh: $('lh').value, harmony: $('harmony').checked,
      lyrics: $('lyrics').value, lyricsBar: +$('lyrBar').value || 0, lyricsPos: $('lyrPos').value,
      repeats: $('repeats').checked, pedal: $('pedal').checked,
      title: $('title').value.trim() || 'Untitled', artist: $('artist').value.trim(), hyphenate: window.Libs.hyphenate,
    };
    const steps = { 'Finding the beat…': 0.65, 'Listening for chords…': 0.72, 'Writing the piano part…': 0.8, 'Engraving the sheet music…': 0.85 };
    const stepFn = m => status(m, steps[m]);
    await tick();
    const { song, xml } = await processSong(y, events, opts, stepFn);
    status('Engraving the sheet music…', 0.88);
    const tk = await vrvP;
    tk.setOptions({ pageWidth: 2100, pageHeight: 2970, scale: 38, footer: 'none', pageMarginLeft: 90, pageMarginRight: 90, pageMarginTop: 80, pageMarginBottom: 80, breaks: 'auto' });
    tk.loadData(xml);
    const svgs = [];
    for (let i = 1; i <= tk.getPageCount(); i++)
      svgs.push(tk.renderToSVG(i).replace(/fill="#FFFFFF00"/g, 'fill="none"').replace(/stroke="#FFFFFF00"/g, 'stroke="none"'));
    status('Playing it on the piano…', 0.94); await tick();
    const audio = wavBytes(renderPiano(song));
    last = { song, xml, svgs, audio, pdf: null, name: (opts.title || 'song').replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'song' };
    show(last); window.__pianoscribe = last;
    status('Done.', 1);
    pdfFromSvgs(svgs).then(b => { if (last.svgs === svgs) last.pdf = b; }).catch(() => {});
  } catch (e) {
    console.error(e);
    status('Something went wrong: ' + (e.message || e), 0);
  } finally { $('go').disabled = false; }
});

function show(r) {
  const i = r.song.info;
  $('resTitle').textContent = r.song.title;
  const facts = [['Key', i.key], ['Tempo', `${i.bpm} bpm`], ['Time', i.meter], ['Bars', i.written < i.bars ? `${i.bars} (${i.written} written)` : i.bars], ['Chords', i.chords.slice(0, 6).join(' · ') || '—']];
  $('facts').innerHTML = '';
  for (const [k, v] of facts) { const d = document.createElement('div'); const b = document.createElement('b'); b.textContent = v; d.append(b, k); $('facts').append(d); }
  $('player').src = URL.createObjectURL(new Blob([r.audio], { type: 'audio/wav' }));
  $('pages').innerHTML = r.svgs.map(s => `<div>${s}</div>`).join('');
  $('results').hidden = false;
  $('results').scrollIntoView({ behavior: 'smooth' });
}

// ---------- saving files
let dl = null;
(async () => { try { dl = await window.claude?.use?.('downloads'); } catch { dl = null; } })();
async function save(filename, data, type) {
  try {
    if (dl) { await dl.save({ filename, data }); $('dlNote').textContent = `Saved ${filename}.`; return; }
    if (window.top === window.self) {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type })); a.download = filename; a.click();
      return;
    }
    $('dlNote').textContent = 'Saving files is not available in this view. Open the page from its own link to save.';
  } catch (e) { $('dlNote').textContent = `${filename} was not saved.`; }
}
$('dlPdf').addEventListener('click', async () => {
  if (!last) return;
  if (!last.pdf) { $('dlNote').textContent = 'Making the PDF…'; last.pdf = await pdfFromSvgs(last.svgs, (p, n) => $('dlNote').textContent = `Making the PDF… page ${p} of ${n}`); }
  save(`${last.name} - piano sheet.pdf`, last.pdf, 'application/pdf');
});
$('dlWav').addEventListener('click', () => last && save(`${last.name} - piano version.wav`, last.audio, 'audio/wav'));
$('dlMid').addEventListener('click', () => last && save(`${last.name} - piano.mid`, midiBytes(last.song), 'audio/midi'));
$('dlXml').addEventListener('click', () => last && save(`${last.name} - piano.musicxml`, new TextEncoder().encode(last.xml), 'application/vnd.recordare.musicxml+xml'));
