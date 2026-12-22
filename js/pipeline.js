// Recording -> song model -> MusicXML.
import * as E from './engine.js';
import { buildMusicXML } from './notation.js';

// opts: {mode:'arrangement'|'full', meter, simple, lh, harmony, lyrics, lyricsPos, repeats, pedal, title, artist}
export async function processSong(y, events, opts, step = () => {}) {
  const { grid, chords: rawChords, key, spec, fps } = E.analyse(y, opts.meter || 'auto', step);
  step('Writing the piano part…');
  const q = opts.simple ? 2 : 1;
  const notes = E.quantize(events, grid, q);
  let melody = E.cleanMelody(E.mergeMelody(E.melodyLine(notes), spec, fps, grid));
  melody = E.shiftToTreble(melody, 69);
  let chords = rawChords.map(c => ({ ...c }));
  let rh, lh, pedal = [];
  if (opts.mode === 'full') {
    [rh, lh] = E.splitHands(notes.filter(n => n.amp >= 0.3));
  } else {
    rh = E.rightHand(melody, chords, grid.barLen, opts.harmony !== false);
    lh = E.leftHand(chords, grid.barLen, opts.lh || 'ballad');
    if (opts.pedal !== false) pedal = chords.filter(c => c.root >= 0).map(c => c.start);
  }
  // trim to the music
  const all = [...rh, ...lh, ...melody];
  if (!all.length) throw new Error('No notes were found in this recording.');
  const bl = grid.barLen;
  const firstBar = Math.floor(Math.min(...all.map(n => n.start)) / bl);
  const last = Math.max(...all.map(n => n.start + n.dur));
  const shift = firstBar * bl;
  all.forEach(n => n.start -= shift);
  chords.forEach(c => c.start -= shift);
  chords = chords.filter(c => c.start + c.dur > 0 && c.start < last - shift);
  chords.forEach(c => { if (c.start < 0) { c.dur += c.start; c.start = 0; } });
  pedal = pedal.map(p => p - shift).filter(p => p >= 0);
  grid.bt = grid.bt.slice(firstBar * grid.bpb);
  const nBars = Math.floor((last - shift - 1) / bl) + 1;
  if (chords.length) { const c = chords[chords.length - 1]; c.dur = Math.min(c.dur, nBars * bl - c.start); }

  const song = {
    title: opts.title, artist: opts.artist, mode: opts.mode, grid, key, nBars, rh, lh, melody, chords, pedal,
    tempoText: E.tempoText(grid.bpm), useRepeats: opts.repeats !== false, lyricsPos: opts.lyricsPos || 'below',
    lyrics: {}, dynamics: {},
  };
  if (opts.lyrics && opts.lyrics.trim() && melody.length) {
    let from = E.firstSungNote(melody);
    if (opts.lyricsBar > 0) { const i = melody.findIndex(n => n.start >= (opts.lyricsBar - 1) * bl); if (i >= 0) from = i; }
    song.lyrics = E.placeLyrics(opts.lyrics, melody, opts.hyphenate, from);
  }
  song.dynamics = E.barDynamics(y, grid, nBars);
  step('Engraving the sheet music…');
  const { xml, plan, speller } = buildMusicXML(song);
  song.info = {
    key: speller.keyName(), bpm: grid.bpm, meter: `${grid.bpb}/4`, bars: nBars, written: plan.order.length,
    chords: [...new Set(chords.filter(c => c.root >= 0).map(c => speller.chordName(c)))],
    syllables: Object.keys(song.lyrics).length, melodyNotes: melody.length,
  };
  return { song, xml };
}
