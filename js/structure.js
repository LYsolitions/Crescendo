// Bars, repeats and D.S. al Coda.

// notes -> non-overlapping chord events {start, dur, pitches, src}
export function toEvents(notes, closeGaps = true) {
  const groups = new Map();
  notes.forEach((n, i) => { if (!groups.has(n.start)) groups.set(n.start, []); groups.get(n.start).push([i, n]); });
  const starts = [...groups.keys()].sort((a, b) => a - b);
  const ev = [];
  starts.forEach((st, k) => {
    const g = groups.get(st);
    let end = Math.max(...g.map(([, n]) => n.start + n.dur));
    if (k + 1 < starts.length) {
      const nxt = starts[k + 1];
      end = closeGaps && nxt - end <= 2 ? nxt : Math.min(end, nxt);
    }
    const ps = [...new Set(g.map(([, n]) => n.pitch))].sort((a, b) => a - b);
    if (end > st) ev.push({ start: st, dur: end - st, pitches: ps, src: g[0][0] });
  });
  return ev;
}

export function sliceBars(events, barLen, nBars) {
  const bars = [...Array(nBars)].map(() => []);
  for (const e of events) {
    let pos = e.start, left = e.dur, first = true;
    while (left > 0) {
      const b = Math.floor(pos / barLen);
      if (b >= nBars) break;
      const p = pos % barLen, take = Math.min(left, barLen - p);
      bars[b].push({ pos: p, dur: take, pitches: e.pitches, tie: left > take, cont: !first, src: e.src });
      pos += take; left -= take; first = false;
    }
  }
  return bars.map(b => {
    b.sort((x, y) => x.pos - y.pos);
    const out = []; let cur = 0;
    for (const s of b) { if (s.pos > cur) out.push({ pos: cur, dur: s.pos - cur, pitches: [] }); out.push(s); cur = s.pos + s.dur; }
    if (cur < barLen) out.push({ pos: cur, dur: barLen - cur, pitches: [] });
    return out;
  });
}

const sig = bar => { const s = []; bar.forEach(x => { if (!x.cont) x.pitches.forEach(p => s.push([x.pos, p])); }); return s; };

function fuzzy(A, B) {
  const left = new Set(B.map(x => x.join()));
  let hit = 0;
  for (const [pos, p] of A) for (const d of [0, -1, 1]) { const k = `${pos + d},${p}`; if (left.has(k)) { left.delete(k); hit++; break; } }
  return 2 * hit / (A.length + B.length);
}

function textRatio(a, b) {
  const wa = a.split(' '), wb = b.split(' ');
  const setB = new Set(wb); const common = wa.filter(w => setB.has(w)).length;
  return 2 * common / (wa.length + wb.length);
}

export function makePlan(n, rh, lh, chordSig, lyrSig, useRepeats) {
  const plan = { order: [...Array(n).keys()], start: {}, end: {} };
  if (!useRepeats || n < 12) return plan;
  const memo = new Map();
  const sim = (i, j) => {
    const key = i * 10000 + j;
    if (memo.has(key)) return memo.get(key);
    let ok = chordSig[i] === chordSig[j];
    if (ok && lyrSig[i] !== lyrSig[j]) ok = !!(lyrSig[i] && lyrSig[j]) && textRatio(lyrSig[i], lyrSig[j]) >= 0.75;
    if (ok) for (const v of [rh, lh]) {
      const A = sig(v[i]), B = sig(v[j]);
      if ((A.length || B.length) && fuzzy(A, B) < 0.7) { ok = false; break; }
    }
    memo.set(key, ok); return ok;
  };
  const empty = b => [...rh[b], ...lh[b]].every(s => !s.pitches.length);
  let best = null;
  for (let k = 8; k < n - 3; k++) for (let i = 0; i < k - 3; i++) {
    let L = 0;
    while (k + L < n && i + L < k && sim(i + L, k + L)) L++;
    if (L >= 4 && i + L < k && ![...Array(L).keys()].every(x => empty(i + x)) && (!best || L > best[2])) best = [i, k, L];
  }
  let adj = 0;
  for (let w = 0; w < n; w++) for (let L = 16; L > 1; L--) {
    if (w + 2 * L <= n && L > adj && [...Array(L).keys()].every(x => sim(w + x, w + L + x))) { adj = L; break; }
  }
  if (best && best[2] >= 6 && best[2] > adj) {
    const [i, k, L] = best;
    plan.order = [...Array(k).keys()];
    plan.start[i] = ['segno'];
    if (k + L < n) {
      plan.end[i + L - 1] = ['tocoda']; plan.end[k - 1] = ['dsalcoda']; plan.start[k] = ['coda'];
      for (let b = k + L; b < n; b++) plan.order.push(b);
    } else { plan.end[i + L - 1] = ['fine']; plan.end[k - 1] = ['dsalfine']; }
  }
  return simpleRepeats(plan, sim);
}

function simpleRepeats(plan, sim) {
  const o = plan.order, marked = new Set([...Object.keys(plan.start), ...Object.keys(plan.end)].map(Number));
  const out = [], sm = {}, em = {};
  const add = (m, k, v) => (m[k] = m[k] || []).push(...v);
  let w = 0;
  while (w < o.length) {
    let done = false;
    for (let L = 16; L > 1 && !done; L--) {
      if (w + 2 * L > o.length) continue;
      let okSpan = true;
      for (let x = w; x < w + 2 * L; x++) { if (x !== w && marked.has(x)) okSpan = false; if (x < w + 2 * L - 1 && o[x + 1] !== o[x] + 1) okSpan = false; }
      if (!okSpan || ![...Array(L).keys()].every(x => sim(o[w + x], o[w + L + x]))) continue;
      const base = out.length;
      out.push(...o.slice(w, w + L));
      add(sm, base, ['repstart']); add(em, base + L - 1, ['repend']);
      for (let x = 0; x < L; x++) { if (plan.start[w + x]) add(sm, base + x, plan.start[w + x]); if (plan.end[w + x]) add(em, base + x, plan.end[w + x]); }
      w += 2 * L; done = true;
    }
    if (!done) {
      const base = out.length; out.push(o[w]);
      if (plan.start[w]) add(sm, base, plan.start[w]);
      if (plan.end[w]) add(em, base, plan.end[w]);
      w++;
    }
  }
  return { order: out, start: sm, end: em };
}
