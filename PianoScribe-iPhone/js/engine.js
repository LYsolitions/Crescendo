// Music analysis and piano arrangement (port of the PianoScribe desktop engine).
import { SR, stft, onsetEnvelope, trackBeats, chroma, rms } from './dsp.js';

const HOP = 512;
export const QUALITIES = {
  maj: [[0, 4, 7], 0], min: [[0, 3, 7], 0], 7: [[0, 4, 7, 10], 0.06], maj7: [[0, 4, 7, 11], 0.11],
  m7: [[0, 3, 7, 10], 0.09], dim: [[0, 3, 6], 0.06], sus4: [[0, 5, 7], 0.06],
};
const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const mean = a => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
const zs = a => { const m = mean(a), s = Math.sqrt(mean(a.map(v => (v - m) ** 2))) || 1; return a.map(v => (v - m) / s); };

// ---------------------------------------------------------------- grid
export class Grid {
  constructor(beatTimes, bpb, bpm) { this.bt = beatTimes; this.bpb = bpb; this.bpm = bpm; }
  get barLen() { return 4 * this.bpb; }
  toPos(t) {
    const b = this.bt, n = b.length;
    if (t <= b[0]) return 4 * (t - b[0]) / (b[1] - b[0]);
    if (t >= b[n - 1]) return 4 * (n - 1) + 4 * (t - b[n - 1]) / (b[n - 1] - b[n - 2]);
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (b[m] <= t) lo = m; else hi = m; }
    return 4 * (lo + (t - b[lo]) / (b[hi] - b[lo]));
  }
  toTime(pos) {
    const b = this.bt, n = b.length, k = pos / 4;
    if (k <= 0) return b[0] + k * (b[1] - b[0]);
    if (k >= n - 1) return b[n - 1] + (k - n + 1) * (b[n - 1] - b[n - 2]);
    const i = Math.floor(k); return b[i] + (k - i) * (b[i + 1] - b[i]);
  }
}

function syncCols(frames, fps, beatTimes, agg) {
  const out = [];
  for (let k = 0; k < beatTimes.length - 1; k++) {
    const a = Math.max(0, Math.round(beatTimes[k] * fps)), b = Math.min(frames.length, Math.round(beatTimes[k + 1] * fps));
    const c = new Float32Array(12);
    if (b > a) {
      for (let p = 0; p < 12; p++) {
        const vals = []; for (let f = a; f < b; f++) vals.push(frames[f][p]);
        c[p] = agg(vals);
      }
    }
    out.push(c);
  }
  return out;
}

export function analyse(y, meterOpt = 'auto', onStep = () => {}) {
  onStep('Finding the beat…');
  const spec = stft(y, 2048, HOP), fps = SR / HOP;
  const env = onsetEnvelope(spec);
  let { beats } = trackBeats(env, fps);
  let bt = beats.map(f => f / fps);
  if (bt.length < 8) throw new Error('Could not find a steady beat in this recording.');
  let period = median(bt.slice(1).map((v, i) => v - bt[i]));
  let bpm = 60 / period;
  if (bpm > 165) { bt = bt.filter((_, i) => i % 2 === 0); bpm /= 2; }
  else if (bpm < 58) { const m = bt.slice(1).map((v, i) => (v + bt[i]) / 2); bt = [...bt, ...m].sort((a, b) => a - b); bpm *= 2; }
  period = 60 / bpm;

  onStep('Listening for chords…');
  const spec2 = stft(y, 8192, 1024), fps2 = SR / 1024;
  const chHarm = chroma(spec2, 8192, 80, 2000);
  const chBass = chroma(spec2, 8192, 38, 200);
  const btPlus = [...bt, bt[bt.length - 1] + period];
  const bc = syncCols(chHarm, fps2, btPlus, median).map(c => { const n = Math.hypot(...c) || 1; return c.map(v => v / n); });
  const nov = bc.map((c, i) => i ? Math.hypot(...c.map((v, p) => v - bc[i - 1][p])) : 0);
  const lowEnv = onsetEnvelope(spec.map(m => m.subarray(0, 15)));     // kick / bass (< 150 Hz)
  const bon = bt.map(t => lowEnv[Math.min(lowEnv.length - 1, Math.round(t * fps))]);
  const zn = zs(nov), zb = zs(bon);
  const ev = zn.map((v, i) => 2 * v + zb[i]);
  const bestPhase = m => {
    const sc = [...Array(m)].map((_, p) => mean(ev.filter((_, i) => i % m === p)));
    const p = sc.indexOf(Math.max(...sc));
    return [p, sc[p] - mean(sc)];
  };
  let m, phase;
  if (meterOpt === 'auto') {
    const [p4, c4] = bestPhase(4), [p3, c3] = bestPhase(3);
    [m, phase] = c3 > c4 * 1.25 && c3 > 0.15 ? [3, p3] : [4, p4];
  } else { m = parseInt(meterOpt); [phase] = bestPhase(m); }
  let k = (m - phase) % m;
  while (bt[0] - k * period > 0) k += m;
  const ext = [];
  for (let i = k; i > 0; i--) ext.push(bt[0] - i * period);
  ext.push(...bt);
  for (let i = 1; i <= 4 * m; i++) ext.push(bt[bt.length - 1] + i * period);
  const grid = new Grid(ext, m, Math.round(bpm));

  // beat-synchronous chroma on the extended grid
  const sync = syncCols(chHarm, fps2, ext, median);
  const bsync = syncCols(chBass, fps2, ext, median);
  const energyFrames = rms(y, 1024).map(v => [v, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const energy = syncCols(energyFrames, fps2, ext, mean).map(c => c[0]);
  const chords0 = recognizeChords(sync, energy, bsync, null);
  const total = new Float32Array(12); sync.forEach(c => c.forEach((v, p) => total[p] += v));
  const key = detectKey(total, chords0);
  const chords = recognizeChords(sync, energy, bsync, key);
  return { grid, chords, key, spec, fps };
}

function corr(a, b) {
  const ma = mean(a), mb = mean(b);
  let n = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return n / Math.sqrt(da * db || 1);
}
const roll = (p, t) => p.map((_, i) => p[(i - t + 12) % 12]);

export function detectKey(total, chords) {
  let best = [-2, 0, 'major'];
  for (let t = 0; t < 12; t++) for (const [mode, prof] of [['major', KK_MAJ], ['minor', KK_MIN]]) {
    const r = corr([...total], roll(prof, t));
    if (r > best[0]) best = [r, t, mode];
  }
  let [, tonic, mode] = best;
  const lab = c => [c.root, ['min', 'm7'].includes(c.quality) ? 'minor' : 'major'];
  const dur = {};
  chords.filter(c => c.root >= 0).forEach(c => { const k = lab(c).join(); dur[k] = (dur[k] || 0) + c.dur; });
  const rel = mode === 'major' ? [(tonic + 9) % 12, 'minor'] : [(tonic + 3) % 12, 'major'];
  const named = chords.filter(c => c.root >= 0);
  const ends = named.length ? [lab(named[0]).join(), lab(named[named.length - 1]).join()] : [];
  const dRel = dur[rel.join()] || 0, dTon = dur[[tonic, mode].join()] || 0;
  if (dRel > 1.3 * dTon || (ends.includes(rel.join()) && !ends.includes([tonic, mode].join()) && dRel >= 0.7 * dTon))
    [tonic, mode] = rel;
  return { tonic, mode };
}

function diatonic({ tonic, mode }) {
  const d = mode === 'major'
    ? [[0, 'maj'], [2, 'min'], [4, 'min'], [5, 'maj'], [7, 'maj'], [9, 'min'], [11, 'dim']]
    : [[0, 'min'], [2, 'dim'], [3, 'maj'], [5, 'min'], [7, 'min'], [7, 'maj'], [8, 'maj'], [10, 'maj']];
  return new Set(d.map(([i, q]) => `${(tonic + i) % 12},${q}`));
}

export function recognizeChords(sync, energy, bsync, key) {
  const labels = [[-1, 'N']], temps = [new Float32Array(12)], pri = [0];
  for (let r = 0; r < 12; r++) for (const [q, [ivs, pen]] of Object.entries(QUALITIES)) {
    const t = new Float32Array(12);
    ivs.forEach((iv, k) => t[(r + iv) % 12] = k < 3 ? 1 : 0.7);
    const n = Math.hypot(...t); labels.push([r, q]); temps.push(t.map(v => v / n)); pri.push(pen);
  }
  const dia = key ? diatonic(key) : null;
  const base = { 7: 'maj', maj7: 'maj', m7: 'min' };
  const e90 = [...energy].sort((a, b) => a - b)[Math.floor(energy.length * 0.9)] || 1e-9;
  const T = sync.length, L = labels.length;
  const S = [...Array(T)].map((_, t) => {
    const x = sync[t], n = Math.hypot(...x) || 1;
    const bm = Math.max(...bsync[t]) || 1;
    return labels.map(([r, q], i) => {
      if (r < 0) return energy[t] < 0.08 * e90 ? 2 : 0.55;
      let s = 0; for (let p = 0; p < 12; p++) s += temps[i][p] * x[p] / n;
      s -= pri[i];
      s += 0.18 * bsync[t][r] / bm;
      if (dia && (dia.has(`${r},${q}`) || dia.has(`${r},${base[q] || q}`))) s += 0.04;
      return s;
    });
  });
  const change = 4;
  let dp = S[0].map(v => 12 * v);
  const bp = [];
  for (let t = 1; t < T; t++) {
    let bi = 0; for (let i = 1; i < L; i++) if (dp[i] > dp[bi]) bi = i;
    const jump = dp[bi] - change, row = new Int32Array(L), nd = new Array(L);
    for (let i = 0; i < L; i++) {
      if (jump > dp[i]) { row[i] = bi; nd[i] = jump; } else { row[i] = i; nd[i] = dp[i]; }
      nd[i] += 12 * S[t][i];
    }
    bp.push(row); dp = nd;
  }
  let cur = 0; for (let i = 1; i < L; i++) if (dp[i] > dp[cur]) cur = i;
  const path = new Array(T); path[T - 1] = cur;
  for (let t = T - 1; t > 0; t--) { cur = bp[t - 1][cur]; path[t - 1] = cur; }
  let segs = [];
  path.forEach((li, b) => {
    const [r, q] = labels[li], last = segs[segs.length - 1];
    if (last && last.root === r && last.quality === q) last.dur += 4;
    else segs.push({ start: 4 * b, dur: 4, root: r, quality: q });
  });
  const out = [];
  for (const s of segs) {
    if (out.length && s.dur <= 4 && s.root >= 0) out[out.length - 1].dur += s.dur; else out.push(s);
  }
  const merged = [];
  for (const s of out) {
    const l = merged[merged.length - 1];
    if (l && l.root === s.root && l.quality === s.quality) l.dur += s.dur; else merged.push({ ...s });
  }
  return merged;
}

// ---------------------------------------------------------------- notes
export function quantize(events, grid, step = 1, role = '') {
  let notes = events.map(e => {
    let qs = Math.round(grid.toPos(e.s) / step) * step, qe = Math.round(grid.toPos(e.e) / step) * step;
    if (qe - qs < step) qe = qs + step;
    return { start: qs, dur: qe - qs, pitch: e.p, vel: Math.min(1, 0.4 + e.a), amp: e.a, wob: e.v || 0, role };
  });
  notes.sort((a, b) => a.pitch - b.pitch || a.start - b.start);
  for (let i = 0; i + 1 < notes.length; i++) {
    const a = notes[i], b = notes[i + 1];
    if (a.pitch === b.pitch && a.start + a.dur > b.start) a.dur = Math.max(0, b.start - a.start);
  }
  return notes.filter(n => n.dur > 0 && n.start >= 0).sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

// Pick the sung / lead melody out of everything that was heard (no stem separation on a phone):
// a Viterbi path over the notes, rewarding loudness and small steps.
export function melodyLine(notes, lo = 52, hi = 88) {
  // voices wobble (vibrato, slides); pianos and pads hold a steady pitch
  const cand = notes.filter(n => n.pitch >= lo && n.pitch <= hi && n.amp > 0.25)
    .map(n => ({ ...n, w: n.amp * (1 + 0.6 * Math.min(1, n.wob / 0.4)) }));
  if (!cand.length) return [];
  const end = Math.max(...cand.map(n => n.start + n.dur));
  const startsAt = new Map();
  cand.forEach((n, i) => { if (!startsAt.has(n.start)) startsAt.set(n.start, []); startsAt.get(n.start).push(i); });
  // state -1 = silence, else candidate index currently held
  let states = new Map([[-1, { s: 0, path: null }]]);
  const silence = 0.32;
  for (let t = 0; t < end; t++) {
    const next = new Map();
    const put = (st, s, path) => { const o = next.get(st); if (!o || s > o.s) next.set(st, { s, path }); };
    const starting = startsAt.get(t) || [];
    for (const [st, v] of states) {
      // continue holding
      if (st >= 0) {
        const n = cand[st];
        if (t < n.start + n.dur) put(st, v.s + n.w, v.path);
        else put(-1, v.s + silence, v.path);
      } else put(-1, v.s + silence, v.path);
      // switch to a note starting now
      const prevP = st >= 0 ? cand[st].pitch : null;
      for (const i of starting) {
        const n = cand[i];
        const jump = prevP == null ? 0 : Math.abs(n.pitch - prevP);
        const pen = (jump === 0 ? 0.02 : 0.15) + (jump > 12 ? 0.9 : jump * 0.04);
        put(i, v.s + n.w * (1.15 + (n.pitch - 60) / 120) - pen, { i, t, prev: v.path });
      }
    }
    states = next;
  }
  let best = null; for (const v of states.values()) if (!best || v.s > best.s) best = v;
  const picks = [];
  for (let p = best.path; p; p = p.prev) picks.push(p);
  picks.reverse();
  const mel = picks.map((p, k) => {
    const n = cand[p.i], nxt = picks[k + 1];
    const endT = Math.min(n.start + n.dur, nxt ? nxt.t : Infinity);
    return { start: p.t, dur: Math.max(1, endT - p.t), pitch: n.pitch, vel: 0.8, amp: n.amp, wob: n.wob, role: 'melody' };
  });
  return fixOctaves(mel);
}

function fixOctaves(mel) {
  if (mel.length < 5) return mel;
  const ps = mel.map(n => n.pitch);
  return mel.map((n, i) => {
    const ctx = median(ps.slice(Math.max(0, i - 4), i + 5));
    let p = n.pitch; while (p - ctx > 9) p -= 12; while (ctx - p > 9) p += 12;
    return { ...n, pitch: p };
  });
}

// Join repeated same-pitch melody notes unless the note's own pitch shows a new attack
// (sung vibrato makes the transcriber cut long notes into pieces).
export function mergeMelody(mel, spec, fps, grid) {
  if (mel.length < 2) return mel;
  const energy = (pitch, f) => {
    const f0 = 440 * 2 ** ((pitch - 69) / 12); let e = 0;
    for (const h of [1, 2]) { const bin = Math.round(h * f0 * 2048 / SR); for (let d = -1; d <= 1; d++) e += spec[f]?.[bin + d] || 0; }
    return 20 * Math.log10(e + 1e-6);
  };
  const out = [{ ...mel[0] }];
  for (const n of mel.slice(1)) {
    const a = out[out.length - 1];
    if (a.pitch === n.pitch && n.start - (a.start + a.dur) <= 1) {
      const t = grid.toTime(n.start), fr = x => Math.round(x * fps);
      const near = [], around = [];
      for (let f = fr(t - 0.07); f <= fr(t + 0.04); f++) near.push(energy(n.pitch, f));
      for (let f = fr(t - 0.25); f < fr(t - 0.07); f++) around.push(energy(n.pitch, f));
      for (let f = fr(t + 0.04) + 1; f <= fr(t + 0.2); f++) around.push(energy(n.pitch, f));
      if (median(around) - Math.min(...near) < 5) { a.dur = n.start + n.dur - a.start; continue; }
    }
    out.push({ ...n });
  }
  return out;
}

export function cleanMelody(notes) {
  notes = [...notes].sort((a, b) => a.start - b.start || b.vel - a.vel);
  const out = [];
  for (const n of notes) {
    const l = out[out.length - 1];
    if (l && n.start === l.start) continue;
    if (l && l.start + l.dur > n.start) l.dur = n.start - l.start;
    out.push({ ...n });
  }
  for (let i = 0; i + 1 < out.length; i++) if (out[i + 1].start - (out[i].start + out[i].dur) === 1) out[i].dur++;
  return out.filter(n => n.dur > 0);
}

export function shiftToTreble(notes, target = 69) {
  if (!notes.length) return notes;
  const sh = Math.round((target - median(notes.map(n => n.pitch))) / 12) * 12;
  notes.forEach(n => n.pitch += sh);
  return notes;
}

// ---------------------------------------------------------------- arrangement
export const chordAt = (chords, pos) => chords.find(c => c.start <= pos && pos < c.start + c.dur);
export const chordPcs = c => QUALITIES[c.quality][0].map(iv => (c.root + iv) % 12);
const nearest = (pc, around) => { const b = around - ((around - pc) % 12 + 12) % 12; return around - b <= 6 ? b : b + 12; };

export function splitHands(notes) {
  const groups = new Map();
  notes.forEach(n => { if (!groups.has(n.start)) groups.set(n.start, []); groups.get(n.start).push(n); });
  const rh = [], lh = [];
  for (const st of [...groups.keys()].sort((a, b) => a - b)) {
    const g = groups.get(st).sort((a, b) => a.pitch - b.pitch);
    let cut = 60;
    if (g.length > 1) {
      let gap = -1;
      for (let i = 0; i + 1 < g.length; i++) {
        const mid = (g[i].pitch + g[i + 1].pitch) / 2, d = g[i + 1].pitch - g[i].pitch;
        if (mid >= 52 && mid <= 70 && d > gap) { gap = d; cut = mid; }
      }
    }
    rh.push(...playable(g.filter(n => n.pitch >= cut), true));
    lh.push(...playable(g.filter(n => n.pitch < cut), false));
  }
  return [rh, lh];
}

function playable(g, top, k = 4, span = 12) {
  if (!g.length) return [];
  const a = top ? g[g.length - 1].pitch : g[0].pitch;
  g = g.filter(n => Math.abs(n.pitch - a) <= span);
  if (g.length > k) g = top ? [g[0], ...g.slice(-(k - 1))] : [...g.slice(0, k - 1), g[g.length - 1]];
  return g;
}

export function leftHand(chords, barLen, style) {
  const out = [];
  for (const c of chords) {
    if (c.root < 0) continue;
    const pcs = chordPcs(c), root = nearest(c.root, 43);
    const fifth = root + (c.quality === 'dim' ? 6 : 7);
    const third = root + ((pcs[1] - c.root + 12) % 12) + 12;
    const end = c.start + c.dur;
    let pos = c.start;
    while (pos < end) {
      const span = Math.min(end - pos, barLen - pos % barLen, barLen === 16 ? 8 : barLen);
      if (style === 'block') [root, fifth, root + 12].forEach(p => out.push({ start: pos, dur: span, pitch: p, vel: 0.5, role: 'bass' }));
      else if (style === 'pop') {
        let k = 0;
        for (let q = pos; q < pos + span; q += 4, k++) out.push({ start: q, dur: Math.min(4, pos + span - q), pitch: k % 2 ? root + 12 : root, vel: 0.5, role: 'bass' });
      } else {
        const pat = [root, fifth, root + 12, third];
        let k = 0;
        for (let q = pos; q < pos + span; q += 2, k++) out.push({ start: q, dur: Math.min(2, pos + span - q), pitch: pat[k % 4], vel: k ? 0.45 : 0.55, role: 'bass' });
      }
      pos += span;
    }
  }
  return out;
}

export function rightHand(melody, chords, barLen, harmony) {
  const rh = melody.map(n => ({ ...n, vel: Math.max(0.7, n.vel), role: 'melody' }));
  if (harmony) for (const n of melody) {
    const strong = (n.start % barLen) % (barLen === 16 ? 8 : barLen) === 0;
    const c = chordAt(chords, n.start);
    if (!strong || !c || c.root < 0 || n.dur < 2) continue;
    for (let iv = 3; iv < 10; iv++) {
      const p = n.pitch - iv;
      if (chordPcs(c).includes(((p % 12) + 12) % 12) && p >= 55) { rh.push({ start: n.start, dur: n.dur, pitch: p, vel: 0.45, role: 'harmony' }); break; }
    }
  }
  const covered = new Set();
  melody.forEach(n => { for (let b = Math.floor(n.start / barLen); b <= Math.floor((n.start + n.dur - 1) / barLen); b++) covered.add(b); });
  const lastBar = Math.floor(Math.max(0, ...chords.map(c => c.start + c.dur)) / barLen) + 1;
  const half = barLen === 16 ? 8 : barLen;
  for (let b = 0; b < lastBar; b++) {
    if (covered.has(b)) continue;
    for (let pos = b * barLen; pos < (b + 1) * barLen; pos += half) {
      const c = chordAt(chords, pos);
      if (!c || c.root < 0) continue;
      voicing(c).forEach(p => rh.push({ start: pos, dur: half, pitch: p, vel: 0.45, role: 'chord' }));
    }
  }
  return rh.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

function voicing(c, center = 66) {
  const pcs = chordPcs(c).slice(0, 3);
  let best = null;
  for (let inv = 0; inv < 3; inv++) {
    const ord = [...pcs.slice(inv), ...pcs.slice(0, inv)];
    const v = [nearest(ord[0], center - 4)];
    for (const pc of ord.slice(1)) v.push(v[v.length - 1] + ((((pc - v[v.length - 1]) % 12) + 12) % 12 || 12));
    const s = Math.abs(mean(v) - center);
    if (!best || s < best[0]) best = [s, v];
  }
  return best[1];
}

// ---------------------------------------------------------------- dynamics
export function barDynamics(y, grid, nBars) {
  const hop = 1024, r = rms(y, hop);
  const sums = new Array(nBars).fill(0), cnt = new Array(nBars).fill(0);
  r.forEach((v, i) => {
    const b = Math.floor(grid.toPos(i * hop / SR) / grid.barLen);
    if (b >= 0 && b < nBars) { sums[b] += v; cnt[b]++; }
  });
  const db = sums.map((s, b) => cnt[b] ? 20 * Math.log10(s / cnt[b] + 1e-6) : null);
  const valid = db.filter(v => v != null);
  if (valid.length < 2) return { 0: 'mf' };
  const lo = Math.min(...valid); const d = db.map(v => v ?? lo);
  const sm = d.map((_, i) => mean(d.slice(Math.max(0, i - 2), i + 2)));
  const med = median(sm);
  const lv = sm.map(v => { const x = v - med; return x < -7 ? 0 : x < -3 ? 1 : x < 3 ? 2 : 3; });
  const names = ['p', 'mp', 'mf', 'f'], out = {};
  let last = null;
  for (let b = 0; b < nBars; b++) {
    if (lv[b] !== last && (last == null || lv.slice(b, b + 4).every(v => v === lv[b]))) { out[b] = names[lv[b]]; last = lv[b]; }
  }
  return out;
}

export const tempoText = bpm => bpm < 66 ? 'Slowly, with expression' : bpm < 84 ? 'Gently' : bpm < 108 ? 'Moderately' : bpm < 132 ? 'Moderately fast' : 'Brightly';

// ---------------------------------------------------------------- lyrics
export function syllables(word, hyphenate) {
  if (!/[A-Za-zÀ-ÿ]/.test(word)) return [word];          // Hebrew, Arabic…: whole word
  let parts = (hyphenate ? hyphenate(word, { hyphenChar: '\u00ad' }) : word).split('\u00ad').filter(Boolean);
  if (parts.length === 1 && /[a-z]{2,}ing$/i.test(word) && !/^(thing|bring|sting|swing|spring|string|king|ring|sing|wing)$/i.test(word))
    parts = [word.slice(0, -3), word.slice(-3)];
  return parts.length ? parts : [word];
}

// first melody note that sounds sung (pitch wobble) and is followed by more of them
export function firstSungNote(melody) {
  for (let i = 0; i < melody.length; i++) {
    const win = melody.slice(i, i + 6);
    if ((melody[i].wob || 0) > 0.2 && win.filter(n => (n.wob || 0) > 0.2).length >= 2) return i;
  }
  return 0;
}

export function placeLyrics(text, melody, hyphenate, from = 0) {
  const starts = new Set([0]);
  for (let i = 1; i < melody.length; i++) if (melody[i].start - (melody[i - 1].start + melody[i - 1].dur) >= 2) starts.add(i);
  const res = {};
  let ptr = from;
  for (const line of text.split(/\r?\n/).filter(l => l.trim())) {
    if (ptr >= melody.length) break;
    let sy = [];
    for (const w of line.trim().split(/\s+/)) { const p = syllables(w, hyphenate); p.forEach((s, j) => sy.push([s, j < p.length - 1])); }
    const k = Math.min(sy.length, melody.length - ptr);
    if (sy.length > k) {
      const rest = sy.slice(k - 1).map(([p, h]) => p + (h ? '' : ' ')).join('').trim();
      sy = [...sy.slice(0, k - 1), [rest, false]];
    }
    sy.forEach(([p, h], j) => res[ptr + j] = { text: p, hyphen: h, melisma: 0 });
    ptr += k;
    const nxt = [...starts].filter(s => s >= ptr).sort((a, b) => a - b)[0];
    if (nxt != null && nxt !== ptr && nxt - ptr <= 2) { const last = res[ptr - 1]; if (!last.hyphen) last.melisma = nxt - ptr; ptr = nxt; }
  }
  return res;
}
