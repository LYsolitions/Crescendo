// Song -> MusicXML grand staff (chords above, lyrics below the bass staff, repeats / coda).
import { toEvents, sliceBars, makePlan } from './structure.js';

const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const MAJ_FIFTHS = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 };
const DUR = { 16: ['whole', 0], 14: ['half', 2], 12: ['half', 1], 8: ['half', 0], 7: ['quarter', 2], 6: ['quarter', 1], 4: ['quarter', 0], 3: ['eighth', 1], 2: ['eighth', 0], 1: ['16th', 0] };
const KIND = { maj: 'major', min: 'minor', 7: 'dominant', maj7: 'major-seventh', m7: 'minor-seventh', dim: 'diminished', sus4: 'suspended-fourth' };
const KIND_TXT = { maj: '', min: 'm', 7: '7', maj7: 'maj7', m7: 'm7', dim: 'dim', sus4: 'sus4' };

export class Speller {
  constructor(tonic, mode) {
    this.tonic = tonic; this.mode = mode;
    this.fifths = MAJ_FIFTHS[mode === 'major' ? tonic : (tonic + 3) % 12];
    if (mode === 'minor' && this.fifths === -5 && tonic === 3) this.fifths = -6;       // E♭ minor
    let names = [...(this.fifths > 0 ? SHARP : FLAT)];
    if (this.fifths === 0) names = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', mode === 'minor' ? 'G#' : 'Ab', 'A', 'Bb', 'B'];
    if (mode === 'minor') { const lt = (tonic + 11) % 12; names[lt] = SHARP[lt]; }
    if (this.fifths >= 6) names[5] = 'E#';
    this.names = names;
  }
  name(pc) { return this.names[((pc % 12) + 12) % 12]; }
  pitch(midi) {
    const nm = this.name(midi), alter = nm[1] === '#' ? 1 : nm[1] === 'b' ? -1 : 0;
    return { step: nm[0], alter, octave: Math.floor((midi - alter) / 12) - 1 };
  }
  keyName() {
    const nm = this.mode === 'major' ? this.name(this.tonic) : this.name(this.tonic);
    return nm.replace('#', '♯').replace('b', '♭') + (this.mode === 'major' ? ' major' : ' minor');
  }
  chordName(c) { return this.name(c.root).replace('#', '♯').replace('b', '♭') + KIND_TXT[c.quality]; }
  keyAlters() {
    const a = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
    'FCGDAEB'.slice(0, Math.max(0, this.fifths)).split('').forEach(s => a[s] = 1);
    'BEADGCF'.slice(0, Math.max(0, -this.fifths)).split('').forEach(s => a[s] = -1);
    return a;
  }
}

export function splitDuration(p, d, barLen, rest) {
  const out = [];
  const valid = (p, v) => {
    if (p + v > barLen) return false;
    if (v === 16 || v === 14) return p === 0;
    if (v === 12) return p === 0 || (barLen === 16 && p === 4);
    if (v === 8) return p % 4 === 0 && !(rest && barLen === 16 && p === 4);
    if (v === 7) return p % 4 === 0;
    if (v === 4 || v === 6) return p % 4 === 0 || (!rest && p % 2 === 0);
    if (v === 2 || v === 3) return p % 2 === 0;
    return true;
  };
  while (d > 0) {
    const v = [16, 14, 12, 8, 7, 6, 4, 3, 2, 1].find(v => v <= d && valid(p, v)) || 1;
    out.push(v); p += v; d -= v;
  }
  return out;
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const typeXml = v => { const [t, dots] = DUR[v]; return `<type>${t}</type>` + '<dot/>'.repeat(dots); };

export function buildMusicXML(song) {
  const sp = new Speller(song.key.tonic, song.key.mode);
  const bl = song.grid.barLen, n = song.nBars;
  const rhBars = sliceBars(toEvents(song.rh), bl, n);
  const lhBars = sliceBars(toEvents(song.lh), bl, n);
  const melEv = song.melody.map((m, i) => ({ start: m.start, dur: m.dur, pitches: [m.pitch], src: i }));
  const melBars = sliceBars(melEv, bl, n);

  const chordBars = [...Array(n)].map(() => []);
  for (const c of song.chords) {
    let pos = c.start, left = c.dur, first = true;
    while (left > 0) {
      const b = Math.floor(pos / bl); if (b >= n || b < 0) break;
      const take = Math.min(left, bl - pos % bl);
      chordBars[b].push({ pos: pos % bl, c, first });
      pos += take; left -= take; first = false;
    }
  }
  const chordSig = chordBars.map(cb => cb.map(x => `${x.pos}:${x.c.root}${x.c.quality}`).join('|'));
  const lyrSig = melBars.map(mb => mb.filter(s => s.pitches.length && !s.cont && song.lyrics[s.src]).map(s => song.lyrics[s.src].text).join(' '));
  const plan = makePlan(n, rhBars, lhBars, chordSig, lyrSig, song.useRepeats);
  const pedalSet = new Map();
  song.pedal.forEach((p, i) => pedalSet.set(p, i));

  const keyAlt = sp.keyAlters();
  const lyrStaff = song.lyricsPos === 'between' ? 1 : 2;
  let xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
<work><work-title>${esc(song.title || 'Untitled')}</work-title></work>
<movement-title>${esc(song.title || 'Untitled')}</movement-title>
<identification><creator type="composer">${esc(song.artist || '')}</creator><creator type="lyricist">${esc((song.mode === 'full' ? 'Piano transcription' : 'Piano arrangement') + ' · Key: ' + sp.keyName())}</creator></identification>
<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
<part id="P1">
`;
  let lastDyn = null, inWord = false, pedalOn = false;
  plan.order.forEach((b, w) => {
    const nextIsNext = plan.order[w + 1] === b + 1, prevIsPrev = w > 0 && plan.order[w - 1] === b - 1;
    const sm = plan.start[w] || [], em = plan.end[w] || [];
    let m = `<measure number="${w + 1}">`;
    if (w === 0) {
      m += `<attributes><divisions>4</divisions><key><fifths>${sp.fifths}</fifths><mode>${song.key.mode}</mode></key><time><beats>${song.grid.bpb}</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>`;
      m += `<direction placement="above"><direction-type><words font-weight="bold">${esc(song.tempoText)}</words></direction-type><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${song.grid.bpm}</per-minute></metronome></direction-type><staff>1</staff><sound tempo="${song.grid.bpm}"/></direction>`;
    }
    if (sm.includes('coda')) m += `<print new-system="yes"/><direction placement="above"><direction-type><coda/></direction-type><direction-type><words>Coda</words></direction-type><staff>1</staff></direction>`;
    if (sm.includes('segno')) m += `<direction placement="above"><direction-type><segno/></direction-type><staff>1</staff></direction>`;
    if (sm.includes('repstart')) m += `<barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>`;
    let dyn = song.dynamics[b];
    if (w === 0 && !dyn) dyn = song.dynamics[Math.min(...Object.keys(song.dynamics).map(Number))] || 'mf';
    if (dyn && dyn !== lastDyn) { m += `<direction placement="below"><direction-type><dynamics><${dyn}/></dynamics></direction-type><staff>1</staff></direction>`; lastDyn = dyn; }

    const voice = (segs, v, staff, opts = {}) => {
      if (segs.every(s => !s.pitches.length)) return `<note><rest measure="yes"/><duration>${bl}</duration><voice>${v}</voice><staff>${staff}</staff></note>`;
      // 1. flatten into notated pieces
      const items = [];
      segs.forEach((s, si) => {
        const pieces = splitDuration(s.pos, s.dur, bl, !s.pitches.length);
        let pos = s.pos;
        pieces.forEach((d, k) => {
          const last = k === pieces.length - 1;
          items.push({ pos, d, s, rest: !s.pitches.length,
            tieOut: !!s.pitches.length && (!last || (s.tie && (nextIsNext || si < segs.length - 1))),
            tieIn: !!s.pitches.length && (k > 0 || (s.cont && prevIsPrev)), first: k === 0 });
          pos += d;
        });
      });
      // 2. beams: eighths and shorter, grouped by beat (by two beats for plain eighths in 4/4)
      const short = it => !it.rest && it.d <= 3;
      const has16 = items.some(it => !it.rest && (it.d === 1 || it.d === 3));
      const unit = bl === 16 && !has16 ? 8 : 4;
      let run = [];
      const close = () => {
        if (run.length >= 2) run.forEach((it, i) => {
          it.b1 = i === 0 ? 'begin' : i === run.length - 1 ? 'end' : 'continue';
          if (it.d === 1) {
            const p16 = i > 0 && run[i - 1].d === 1, n16 = i < run.length - 1 && run[i + 1].d === 1;
            it.b2 = p16 && n16 ? 'continue' : p16 ? 'end' : n16 ? 'begin' : (i === 0 ? 'forward hook' : 'backward hook');
          }
        });
        run = [];
      };
      items.forEach((it, i) => {
        if (!short(it) || (run.length && Math.floor(it.pos / unit) !== Math.floor(run[0].pos / unit))) close();
        if (short(it)) run.push(it);
      });
      close();
      // 3. write
      const state = {};
      let out = '';
      for (const it of items) {
        const d = it.d;
        if (it.rest) { out += `<note><rest/><duration>${d}</duration><voice>${v}</voice>${typeXml(d)}<staff>${staff}</staff></note>`; continue; }
        if (opts.pedal && it.first && !it.s.cont && pedalSet.has(b * bl + it.pos)) {
          if (pedalOn) out += `<direction placement="below"><direction-type><pedal type="stop" line="yes"/></direction-type><staff>${staff}</staff></direction>`;
          out += `<direction placement="below"><direction-type><pedal type="start" line="yes"/></direction-type><staff>${staff}</staff></direction>`;
          pedalOn = true;
        }
        const beams = (it.b1 ? `<beam number="1">${it.b1}</beam>` : '') + (it.b2 ? `<beam number="2">${it.b2}</beam>` : '');
        it.s.pitches.forEach((midi, j) => {
          const p = sp.pitch(midi), id = p.step + p.octave;
          const cur = id in state ? state[id] : keyAlt[p.step];
          let acc = '';
          if (!it.tieIn && cur !== p.alter) acc = `<accidental>${p.alter === 1 ? 'sharp' : p.alter === -1 ? 'flat' : 'natural'}</accidental>`;
          state[id] = p.alter;
          out += `<note>${j ? '<chord/>' : ''}<pitch><step>${p.step}</step>${p.alter ? `<alter>${p.alter}</alter>` : ''}<octave>${p.octave}</octave></pitch><duration>${d}</duration>`
            + (it.tieIn ? '<tie type="stop"/>' : '') + (it.tieOut ? '<tie type="start"/>' : '')
            + `<voice>${v}</voice>${typeXml(d)}${acc}<staff>${staff}</staff>${j ? '' : beams}`
            + (it.tieIn || it.tieOut ? `<notations>${it.tieIn ? '<tied type="stop"/>' : ''}${it.tieOut ? '<tied type="start"/>' : ''}</notations>` : '')
            + `</note>`;
        });
      }
      return out;
    };

    // chord symbols first, then the right hand
    if (chordBars[b].some(x => x.c.root >= 0)) {
      let cur = 0, h = '';
      for (const x of chordBars[b]) {
        if (x.c.root < 0) continue;
        if (!x.first && (x.pos !== 0 || prevIsPrev)) continue;   // held over the bar line: don't repeat
        if (x.pos > cur) { h += `<forward><duration>${x.pos - cur}</duration><voice>1</voice><staff>1</staff></forward>`; cur = x.pos; }
        const r = sp.name(x.c.root);
        h += `<harmony placement="above"><root><root-step>${r[0]}</root-step>${r[1] ? `<root-alter>${r[1] === '#' ? 1 : -1}</root-alter>` : ''}</root><kind text="${KIND_TXT[x.c.quality]}">${KIND[x.c.quality]}</kind><staff>1</staff></harmony>`;
      }
      if (h) m += h + (cur ? `<backup><duration>${cur}</duration></backup>` : '');
    }
    m += voice(rhBars[b], 1, 1);
    if (em.includes('tocoda')) m += `<direction placement="above"><direction-type><words>To Coda</words></direction-type><direction-type><coda/></direction-type><staff>1</staff></direction>`;
    if (em.includes('fine')) m += `<direction placement="above"><direction-type><words font-style="italic">Fine</words></direction-type><staff>1</staff></direction>`;
    if (em.includes('dsalcoda')) m += `<direction placement="above"><direction-type><words font-style="italic">D.S. al Coda</words></direction-type><staff>1</staff></direction>`;
    if (em.includes('dsalfine')) m += `<direction placement="above"><direction-type><words font-style="italic">D.S. al Fine</words></direction-type><staff>1</staff></direction>`;

    m += `<backup><duration>${bl}</duration></backup>` + voice(lhBars[b], 5, 2, { pedal: true });

    // lyrics on an invisible voice
    const mb = melBars[b];
    if (Object.keys(song.lyrics).length && mb.some(s => s.pitches.length && !s.cont && song.lyrics[s.src])) {
      m += `<backup><duration>${bl}</duration></backup>`;
      let fwd = 0;
      const flush = () => { if (fwd) { m += `<forward><duration>${fwd}</duration></forward>`; fwd = 0; } };
      for (const s of mb) {
        const syl = s.pitches.length && !s.cont ? song.lyrics[s.src] : null;
        if (!syl) { fwd += s.dur; continue; }
        flush();
        const d = splitDuration(s.pos, s.dur, bl, false)[0];
        const syllabic = syl.hyphen ? (inWord ? 'middle' : 'begin') : (inWord ? 'end' : 'single');
        inWord = syl.hyphen;
        const hid = lyrStaff === 2 ? '<step>D</step><octave>3</octave>' : '<step>B</step><octave>4</octave>';
        m += `<note color="#FFFFFF00" print-spacing="yes"><pitch>${hid}</pitch><duration>${d}</duration><voice>9</voice>${typeXml(d)}<stem>none</stem><staff>${lyrStaff}</staff>`
          + `<lyric number="1" color="#000000"><syllabic>${syllabic}</syllabic><text>${esc(syl.text)}</text>${syl.melisma ? '<extend/>' : ''}</lyric></note>`;
        fwd += s.dur - d;
      }
      flush();
    }
    if (w === plan.order.length - 1 && pedalOn) m += `<direction placement="below"><direction-type><pedal type="stop" line="yes"/></direction-type><staff>2</staff></direction>`;
    if (em.includes('repend')) m += `<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>`;
    else if (em.some(x => x === 'dsalcoda' || x === 'dsalfine')) m += `<barline location="right"><bar-style>light-light</bar-style></barline>`;
    else if (w === plan.order.length - 1) m += `<barline location="right"><bar-style>light-heavy</bar-style></barline>`;
    xml += m + `</measure>\n`;
  });
  xml += `</part>\n</score-partwise>\n`;
  return { xml, plan, speller: sp };
}
