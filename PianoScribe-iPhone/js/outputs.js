// Piano audio (WAV), MIDI and PDF.
const GAIN = { p: 0.6, mp: 0.72, mf: 0.85, f: 1.0 };

function timed(song) {
  const g = song.grid, dyn = Object.entries(song.dynamics).map(([b, d]) => [+b, d]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [hand, notes] of [['rh', song.rh], ['lh', song.lh]]) for (const n of notes) {
    const bar = Math.floor(n.start / g.barLen);
    let lv = 'mf'; for (const [b, d] of dyn) if (b <= bar) lv = d;
    out.push({ s: g.toTime(n.start), e: g.toTime(n.start + n.dur), p: n.pitch, v: Math.min(1, Math.max(0.05, n.vel * GAIN[lv])), hand });
  }
  return out;
}

export function renderPiano(song, sr = 32000) {
  const notes = timed(song);
  const t0 = Math.min(...notes.map(n => n.s));
  const total = Math.max(...notes.map(n => n.e)) - t0 + 2.5;
  const out = new Float32Array(Math.ceil(total * sr));
  for (const { s, e, p, v } of notes) {
    const f0 = 440 * 2 ** ((p - 69) / 12), hold = Math.max(e - s, 0.08), L = Math.floor((hold + 0.35) * sr);
    const decay = 0.9 + 3 * (1 - (p - 21) / 88), i0 = Math.floor((s - t0) * sr), amp = 0.16 * v ** 1.5;
    // oscillators by rotation, decays by multiplication (fast enough for a phone)
    const K = [];
    for (let k = 1; k <= 8; k++) { const fk = f0 * k * Math.sqrt(1 + 0.0004 * k * k); if (fk > sr / 2.2) break; K.push(k); }
    const c = K.map(k => Math.cos(2 * Math.PI * f0 * k * Math.sqrt(1 + 0.0004 * k * k) / sr));
    const sn = K.map(k => Math.sin(2 * Math.PI * f0 * k * Math.sqrt(1 + 0.0004 * k * k) / sr));
    const x = K.map(() => 0), y = K.map(() => 1), a = K.map(k => 1 / k ** 1.3), r = K.map(k => Math.exp(-0.6 * k / sr));
    let env = 1; const rEnv = Math.exp(-1 / (decay * sr)), rRel = Math.exp(-1 / (0.12 * sr)), holdN = hold * sr, att = 0.004 * sr;
    for (let i = 0; i < L && i0 + i < out.length; i++) {
      env *= i > holdN ? rEnv * rRel : rEnv;
      let sig = 0;
      for (let j = 0; j < K.length; j++) {
        const nx = x[j] * c[j] + y[j] * sn[j], ny = y[j] * c[j] - x[j] * sn[j];
        x[j] = nx; y[j] = ny; a[j] *= r[j]; sig += a[j] * nx;
      }
      out[i0 + i] += sig * env * (i < att ? i / att : 1) * amp;
    }
  }
  // small room
  const wet = new Float32Array(out.length);
  for (const [dl, g] of [[0.029, 0.3], [0.037, 0.27], [0.041, 0.24], [0.053, 0.2], [0.067, 0.17], [0.079, 0.14]]) {
    const d = Math.floor(dl * sr);
    for (let i = d; i < out.length; i++) wet[i] += g * (out[i - d] + 0.5 * wet[i - d] * 0.6);
  }
  let peak = 1e-6;
  for (let i = 0; i < out.length; i++) { out[i] = 0.85 * out[i] + 0.35 * wet[i]; peak = Math.max(peak, Math.abs(out[i])); }
  for (let i = 0; i < out.length; i++) out[i] *= 0.9 / peak;
  return { data: out, sr };
}

export function wavBytes({ data, sr }) {
  const n = data.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, data[i])) * 32767, true);
  return new Uint8Array(buf);
}

export function midiBytes(song) {
  const ppq = 480, notes = timed(song), tempo = Math.round(60e6 / song.grid.bpm);
  const toTick = t => Math.round(t * song.grid.bpm / 60 * ppq);
  const vlq = x => { const b = [x & 0x7f]; while ((x >>= 7)) b.unshift((x & 0x7f) | 0x80); return b; };
  const track = (evs, meta = []) => {
    evs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const bytes = [...meta]; let last = 0;
    for (const [t, , d] of evs) { bytes.push(...vlq(t - last), ...d); last = t; }
    bytes.push(0, 0xff, 0x2f, 0);
    return [0x4d, 0x54, 0x72, 0x6b, ...[24, 16, 8, 0].map(s => (bytes.length >> s) & 255), ...bytes];
  };
  const t0 = Math.min(...notes.map(n => n.s));
  const tr = ['rh', 'lh'].map((h, ch) => track(notes.filter(n => n.hand === h).flatMap(n => [
    [toTick(n.s - t0), 1, [0x90 | ch, n.p, Math.round(20 + 107 * n.v)]],
    [toTick(Math.max(n.e, n.s + 0.05) - t0), 0, [0x80 | ch, n.p, 0]]]),
    ch ? [] : [0, 0xff, 0x51, 3, (tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255]));
  return new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 2, ppq >> 8, ppq & 255, ...tr[0], ...tr[1]]);
}

// Verovio SVG pages -> PDF (pages drawn at print resolution)
export async function pdfFromSvgs(svgs, onPage = () => {}) {
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
  for (let i = 0; i < svgs.length; i++) {
    onPage(i + 1, svgs.length);
    const url = URL.createObjectURL(new Blob([svgs[i]], { type: 'image/svg+xml' }));
    const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url; });
    const W = 1654, H = 2339;           // A4 at 200 dpi
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, W, H); cx.drawImage(img, 0, 0, W, H);
    URL.revokeObjectURL(url);
    if (i) pdf.addPage();
    pdf.addImage(cv.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 210, 297);
  }
  return new Uint8Array(pdf.output('arraybuffer'));
}
