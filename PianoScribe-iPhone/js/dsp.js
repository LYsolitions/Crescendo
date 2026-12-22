// Signal processing: FFT, spectrogram, onset envelope, beat tracking, chroma.
export const SR = 22050;

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const a = i + j, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

// magnitude spectrogram: array of Float32Array(nfft/2+1)
export function stft(y, nfft, hop) {
  const win = new Float32Array(nfft).map((_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / nfft));
  const frames = [];
  const re = new Float64Array(nfft), im = new Float64Array(nfft);
  for (let s = -nfft / 2; s + nfft / 2 < y.length; s += hop) {
    for (let i = 0; i < nfft; i++) { const k = s + i; re[i] = k >= 0 && k < y.length ? y[k] * win[i] : 0; im[i] = 0; }
    fft(re, im);
    const m = new Float32Array(nfft / 2 + 1);
    for (let i = 0; i <= nfft / 2; i++) m[i] = Math.hypot(re[i], im[i]);
    frames.push(m);
  }
  return frames;
}

export function onsetEnvelope(spec) {
  const n = spec.length, nb = spec[0].length;
  const env = new Float32Array(n);
  let prev = spec[0].map(v => Math.log1p(100 * v));
  for (let t = 1; t < n; t++) {
    const cur = spec[t].map(v => Math.log1p(100 * v));
    let s = 0;
    for (let i = 1; i < nb; i++) { const d = cur[i] - prev[i]; if (d > 0) s += d; }
    env[t] = s; prev = cur;
  }
  const mean = env.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(env.reduce((a, b) => a + (b - mean) ** 2, 0) / n) || 1;
  return env.map(v => Math.max(0, (v - mean) / sd));
}

// Ellis dynamic-programming beat tracker. Returns beat frame indices.
export function trackBeats(env, fps) {
  const n = env.length;
  const minLag = Math.round(fps * 60 / 190), maxLag = Math.round(fps * 60 / 55);
  let best = 0, period = Math.round(fps * 60 / 110);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let ac = 0;
    for (let t = lag; t < n; t++) ac += env[t] * env[t - lag];
    const bpm = 60 * fps / lag;
    const w = Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.9) ** 2);
    if (ac * w > best) { best = ac * w; period = lag; }
  }
  // fine period from parabolic peak is overkill here; DP absorbs drift
  const score = new Float32Array(n), back = new Int32Array(n).fill(-1);
  const tight = 100;
  for (let t = 0; t < n; t++) {
    let bs = -Infinity, bp = -1;
    for (let p = t - 2 * period; p <= t - Math.round(period / 2); p++) {
      if (p < 0) continue;
      const v = score[p] - tight * Math.log((t - p) / period) ** 2;
      if (v > bs) { bs = v; bp = p; }
    }
    score[t] = env[t] + (bp >= 0 ? Math.max(0, bs) : 0);
    back[t] = bs > 0 ? bp : -1;
  }
  // start from best score in the last period
  let t = n - 1, bsc = -Infinity;
  for (let k = Math.max(0, n - period); k < n; k++) if (score[k] > bsc) { bsc = score[k]; t = k; }
  const beats = [];
  while (t >= 0) { beats.push(t); t = back[t]; }
  beats.reverse();
  return { beats, period };
}

const midiOfBin = (i, nfft) => 69 + 12 * Math.log2((i * SR / nfft) / 440);

// chroma (12 x frames) from a spectrogram, for frequencies in [fmin, fmax]
export function chroma(spec, nfft, fmin, fmax) {
  const nb = spec[0].length;
  const map = [];
  for (let i = 1; i < nb; i++) {
    const f = i * SR / nfft;
    if (f < fmin || f > fmax) continue;
    map.push([i, ((Math.round(midiOfBin(i, nfft)) % 12) + 12) % 12]);
  }
  return spec.map(m => {
    const c = new Float32Array(12);
    for (const [i, pc] of map) c[pc] += Math.sqrt(m[i]);
    return c;
  });
}

export function rms(y, hop) {
  const out = [];
  for (let s = 0; s < y.length; s += hop) {
    let a = 0; const e = Math.min(y.length, s + hop * 2);
    for (let i = s; i < e; i++) a += y[i] * y[i];
    out.push(Math.sqrt(a / Math.max(1, e - s)));
  }
  return out;
}
