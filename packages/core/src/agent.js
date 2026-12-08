// SPDX-License-Identifier: GPL-3.0-only
// Musical-level control of a JamesOS instrument, used by the jamesos CLI (agents call it directly) and the optional
// MCP server: one connection to a unit (or the emulator), stable setting names over the
// menu positions of JCP version 1, a compact text notation for steps, and a whole-project summary in few requests.
// Tracks are numbered as on the instrument: 1..3 synth tracks, 4 the drum kit with lanes 1..4.
import { readFileSync } from 'node:fs';
import { Jcp, PAGE, RESULT, SPARSE_LANES, CAP } from './jcp.js';
import { Device } from './device.js';

const TABLE = JSON.parse(readFileSync(new URL('./names.json', import.meta.url))), NAMES = TABLE.names;
/** A sound of the bank (0-based) on each synthesis engine, by the HOME page's title. */
export const ENGINE_SOUND = TABLE.engines;
/** The engines a synth track takes, as the firmware's source names them ("PL SNARE"; the screen drops the "PL"),
 *  and the MIDI program of the first. A unit with capability 0x2000000 gives its own list (Unit.engines); this
 *  table serves firmware without it. This is NOT the sound bank: sound load takes bank sounds only. */
export const ENGINE_LIST = TABLE.engine_list;
/** The three sounds each drum lane can play, lane 1..4. Units with capability 0x2000000 name them themselves. */
export const DRUM_VOICES = TABLE.drum_voices.lanes;

const sleep = ms => new Promise(r => setTimeout(r, ms));
/** An engine name as the screen writes it: upper case, without the source's "PL " ("pl snare" -> "SNARE"). */
export const engineName = text => String(text).toUpperCase().trim().replace(/\s+/g, ' ').replace(/^PL /, '');
/** The MIDI program number that sets a synth track to an engine (52..75). Accepts "PL SNARE" or "SNARE". */
export function engineProgram(engine) {
  const i = ENGINE_LIST.synth.findIndex(e => engineName(e) === engineName(engine));
  if (i < 0) throw new Error(`"${engine}" is not a synth engine: jamesos engine list shows the ${ENGINE_LIST.synth.length} that a synth track can play`);
  return ENGINE_LIST.first_program + i;
}
/** The lane (1..4) and choice (0..2) of a drum sound by name ("CLAP" -> lane 2, choice 1), from a table of lanes. */
function drumVoice(name, lanes = DRUM_VOICES) {
  const want = String(name).toUpperCase().trim();
  for (let l = 0; l < lanes.length; ++l) { const c = lanes[l].indexOf(want); if (c >= 0) return { lane: l + 1, choice: c, name: want }; }
  throw new Error(`"${name}" is not a drum sound: ${lanes.map((v, l) => `lane ${l + 1} takes ${v.join(', ')}`).join('; ')}`);
}

/** Why `sound` is not a sound-bank name. Kits are the drum track's own list; an engine name gets its own answer. */
function notInBank(sound, kit) {
  const name = engineName(sound);
  if (kit) return `"${sound}" is not a kit name: the 9 kits (jamesos sounds, KITS) load on track 4 only` +
    (DRUM_VOICES.some(v => v.includes(name)) ? `. ${name} is the sound of one drum lane: jamesos drums set ${name}` : '');
  if (ENGINE_LIST.synth.some(e => engineName(e) === name)) return `"${sound}" is a synth engine, not a sound-bank name: set it with jamesos engine set ${name.includes(' ') ? `"${name}"` : name} --track N. The sound bank (jamesos sounds) is a different list of 128 sounds`;
  return `"${sound}" is not a sound-bank name: sound load takes a name or number from jamesos sounds (the 128 synth sounds). Synth engines (such as SNARE or 2 OP FM) are a different list: jamesos engine list`;
}

// A value as the screen writes it, split for comparing: "LP 1.5K" -> {prefix 'LP', kind 'hz', n 1500}.
function reading(text) {
  const m = /^([A-Z#/ ]*?)\s*(-?\d+(?:\.\d+)?)\s*([A-Z%]*)$/.exec(String(text).toUpperCase().trim()); if (!m) return null;
  const [, prefix, num, unit] = m, n = Number(num);
  const scale = { K: ['hz', 1000], HZ: ['hz', 1], KHZ: ['hz', 1000], MS: ['ms', 1], S: ['ms', 1000], '%': ['%', 1], CT: ['ct', 1], ST: ['ct', 100], DB: ['db', 1], '': ['', 1] }[unit];
  return scale ? { prefix: prefix.trim(), kind: scale[0], n: n * scale[1] } : null;
}
// The mixer's knobs are placed by position: their text comes from the table (the unit words one drum level oddly).
const shown = (a, r) => a.by && a.texts?.[r.value] !== undefined ? a.texts[r.value] : r.text;
/** The `code` of the error a name found by its label gives on a unit whose firmware has no such knob. */
export const NOT_ON_UNIT = 'not on this unit';
const foundByLabel = n => (n.synth ?? n.kit)?.find === 'label';
const squash = t => String(t).toUpperCase().replace(/\s+/g, '');
// A two-way filter knob: low-pass below, OPEN in the middle, high-pass above. Its two halves are named, so a value
// can be an amount of one of them ("LP 50%": 0% just below open, 100% fully closed down; "HP 50%" the same upward)
// or a frequency on one side ("LP 800", "HP 1.5K", "lowpass 800hz"), or "open".
const twoWayEnds = a => { if (!a.texts || !String(a.texts[a.low]).startsWith('LP ')) return null; const open = Object.keys(a.texts).map(Number).filter(k => a.texts[k] === 'OPEN'); return open.length ? { lo: Math.min(...open), hi: Math.max(...open) } : null; };
function twoWay(name, a, text) {
  const ends = twoWayEnds(a); if (!ends) return undefined;
  const T = text.toUpperCase().trim();
  if (/^(OPEN|OFF|NONE)$/.test(T)) return ends.lo;
  const m = /^(LOW[- ]?PASS|HIGH[- ]?PASS|LP|HP)\s*(\d+(?:\.\d+)?)\s*(%|K|KHZ|HZ)?$/.exec(T); if (!m) return undefined;
  const lp = m[1][0] === 'L', n = Number(m[2]), from = lp ? a.low : ends.hi + 1, to = lp ? ends.lo - 1 : a.high;
  if (m[3] === '%') {
    if (n > 100) throw new Error(`"${name}" takes ${lp ? 'LP' : 'HP'} 0% to 100%, not ${n}%`);
    return lp ? to - Math.round(n * (to - from) / 100) : from + Math.round(n * (to - from) / 100);
  }
  const hz = n * (m[3]?.startsWith('K') ? 1000 : 1), at = k => reading(a.texts[k]).n, far = k => Math.abs(Math.log(at(k) / hz));
  if (!(hz > 0) || hz < at(from) / 1.2 || hz > at(to) * 1.2) throw new Error(`"${name}" ${lp ? 'low-pass' : 'high-pass'} runs from ${a.texts[from]} to ${a.texts[to]}, not ${text}`);
  let best = from; for (let k = from; k <= to; ++k) if (far(k) < far(best)) best = k;
  return best;
}
/** How far a two-way filter knob is turned into one side, as words: ", low-pass 50%"; '' for any other knob. */
export function twoWayAmount(a, value) {
  const ends = twoWayEnds(a); if (!ends || value === null || (value >= ends.lo && value <= ends.hi)) return '';
  return value < ends.lo ? `, low-pass ${Math.round((ends.lo - 1 - value) * 100 / (ends.lo - 1 - a.low))}%` : `, high-pass ${Math.round((value - ends.hi - 1) * 100 / (a.high - ends.hi - 1))}%`;
}
/** `filter.lowpass=50%` and `filter.highpass=800` are other ways to say `filter.cutoff="LP 50%"` / `"HP 800"`. */
export function filterAlias(name, v) {
  const m = /^((?:global\.)?filter)\.(lowpass|highpass)$/.exec(name); if (!m) return [name, v];
  return [`${m[1]}.cutoff`, `${m[2] === 'lowpass' ? 'LP' : 'HP'} ${String(v).replace(/^\s*(LP|HP)\s*/i, '')}`];
}
/** The knob value for what was asked: a number in range, a choice's text, or a value as the screen shows it
 *  ("LP 1.5K", "371MS", "50%": the exact text, else the nearest one of the same kind). Never clamps silently. */
export function knobValue(name, a, v) {
  const text = String(v).trim();
  if (typeof v === 'number' || /^-?\d+$/.test(text)) {
    const n = Number(v);
    if (n < a.low || n > a.high) throw new Error(`"${name}" takes ${a.low}..${a.high}${a.texts ? ` (${a.texts[a.low]} to ${a.texts[a.high]}; or give the text, e.g. "${a.texts[Math.round((a.low + a.high) / 2)]}")` : ''}, not ${n}`);
    return n;
  }
  const side = twoWay(name, a, text); if (side !== undefined) return side;
  if (a.choices) {
    const i = a.choices.findIndex(c => squash(c) === squash(text));
    if (i < 0) throw new Error(`"${name}" choices: ${a.choices.join(', ')}`);
    return a.low + i;
  }
  if (!a.texts) throw new Error(`"${name}" takes a number ${a.low}..${a.high}, not "${v}"`);
  const entries = Object.entries(a.texts), exact = entries.find(([, t]) => squash(t) === squash(text));
  if (exact) return Number(exact[0]);
  const want = reading(text);
  const same = want && entries.map(([k, t]) => [Number(k), reading(t), t]).filter(([, r]) => r && r.kind === want.kind && (r.prefix === want.prefix || (!want.prefix && !entries.some(([, t2]) => reading(t2)?.prefix && reading(t2).prefix !== r.prefix))));
  if (!same?.length) {
    const prefixes = [...new Set(entries.map(([, t]) => reading(t)?.prefix).filter(Boolean))];
    throw new Error(`"${name}" does not show "${v}"; it shows values like ${[a.low, Math.round((a.low + a.high) / 2), a.high].map(k => `"${a.texts[k]}"`).join(', ')}${prefixes.length > 1 && want && !want.prefix ? ` (say which: ${prefixes.map(x => `"${x} ${text}"`).join(' or ')})` : ''}`);
  }
  const far = r => ['hz', 'ms'].includes(want.kind) && r.n > 0 && want.n > 0 ? Math.abs(Math.log(r.n / want.n)) : Math.abs(r.n - want.n);
  return same.reduce((best, x) => far(x[1]) < far(best[1]) ? x : best)[0];
}
const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = n => NOTE[n % 12] + (Math.floor(n / 12) - 1);
export function noteNumber(x) {
  if (typeof x === 'number') return x;
  const m = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(String(x).trim()); if (!m) throw new Error(`not a note: ${x}`);
  return (Number(m[3]) + 1) * 12 + NOTE.indexOf(m[1].toUpperCase()) + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
}
/** Step conditions as text and back (spec 8.2). */
export function conditionText(c) {
  if (!c) return ''; if (c <= 100) return `${c}%`;
  const named = { 101: 'FIRST', 102: 'REPEATS', 103: 'AFTERHIT', 104: 'AFTERMISS', 105: 'NEIGHBOR', 106: 'ALONE', 107: 'FILL', 108: 'NOFILL' };
  if (named[c]) return named[c];
  let i = c - 109; for (let b = 1; b <= 8; ++b) { if (i < b) return `${i + 1}:${b}`; i -= b; } return String(c);
}
export function conditionValue(t) {
  if (t === undefined || t === '' || t === null) return 0; if (typeof t === 'number') return t;
  const s = String(t).toUpperCase().replace(/\s+/g, '');
  const named = { ALWAYS: 0, FIRST: 101, FIRSTPASS: 101, REPEATS: 102, NOTFIRST: 102, AFTERHIT: 103, AFTERMISS: 104, NEIGHBOR: 105, NEIGHBOUR: 105, ALONE: 106, FILL: 107, NOFILL: 108, NOTFILL: 108 };
  if (s in named) return named[s];
  let m = /^(\d+)%$/.exec(s); if (m) return Math.min(100, Math.max(1, Number(m[1])));
  m = /^(\d):(\d)$/.exec(s); if (m) { const a = +m[1], b = +m[2]; if (a >= 1 && b <= 8 && a <= b) return 109 + b * (b - 1) / 2 + a - 1; }
  throw new Error(`not a condition: ${t}`);
}

/** Steps as text: `step:note[+i+j][/velocity][/length][~condition][@offset]`, steps from 1, lengths in steps
 *  (16 = one step is written as 1). Drum lanes: `step:x` (or a tune note) and `!` for an accent, `*hits.spacing` retrig. */
export function stepsText(steps, drum) {
  return steps.map(s => {
    let t = `${s.i + 1}:` + (drum ? (s.note === 60 ? 'x' : noteName(s.note)) : noteName(s.note) + (s.chord?.length ? '+' + s.chord.join('+') : ''));
    if (drum && s.accent) t += '!';
    if (s.velocity !== 100) t += `/${s.velocity}`;
    const len = drum ? s.length : s.length; if ((drum && len) || (!drum && len !== 16)) t += (s.velocity !== 100 ? '' : '/100') + `/${+(len / 16).toFixed(3)}`;
    if (s.condition) t += `~${conditionText(s.condition)}`;
    if (s.offset) t += `@${s.offset}`;
    if (drum && s.retrig?.hits) t += `*${s.retrig.hits}.${s.retrig.spacing}`;
    if (s.tie) t += '_';
    return t;
  }).join(' ');
}
export function parseSteps(text, drum) {
  if (Array.isArray(text)) return text.map(s => ({ ...s, i: (s.step ?? s.i + 1) - 1, note: noteNumber(s.note ?? 60), condition: conditionValue(s.condition) }));
  return String(text).trim().split(/\s+/).filter(Boolean).map(tok => {
    const m = /^(\d+):([^/~@*_!]+)(!)?(?:\/(\d+))?(?:\/([\d.]+))?(?:~([^@*_]+))?(?:@(-?\d+))?(?:\*(\d)\.(\d))?(_)?$/.exec(tok);
    if (!m) throw new Error(`cannot read step "${tok}" (form: step:note[+i+j][/velocity][/length in steps][~condition][@offset])`);
    const [, st, n, acc, vel, len, cond, off, hits, spacing, tie] = m;
    let note = 60, chord = [];
    if (drum) note = /^x$/i.test(n) ? 60 : noteNumber(n);
    else { const parts = n.split('+'); note = noteNumber(parts[0]); chord = parts.slice(1).map(Number); }
    return { i: Number(st) - 1, on: true, note, velocity: vel ? Number(vel) : 100, length: len !== undefined ? Math.round(Number(len) * 16) : drum ? 0 : 16,
      condition: conditionValue(cond), offset: off ? Number(off) : 0, chord, accent: !!acc, tie: !!tie, retrig: { hits: hits ? +hits : 0, spacing: spacing ? +spacing : 0 } };
  });
}

export const MUTES = { T1: 1, T2: 2, T3: 4, D1: 8, D2: 16, D3: 32, D4: 64, DRUMS: 0x78, SYNTHS: 7, ALL: 0x7f };
export const muteNames = x => !x ? 'none' : x === 0x7f ? 'ALL' : [...((x & 7) === 7 ? ['SYNTHS'] : ['T1', 'T2', 'T3'].filter((_, i) => x >> i & 1)),
  ...((x & 0x78) === 0x78 ? ['DRUMS'] : ['D1', 'D2', 'D3', 'D4'].filter((_, i) => x >> (i + 3) & 1))].join('+');
/** Song notation: blocks separated by spaces, each `PxB` (pattern 1..11, bars 1..16) and options after slashes:
 *  a mute list (`DRUMS`, `SYNTHS`, `ALL` or `T1+D2`), `fill1`/`fill2`/`fill4` (the last bars in FILL), `A64`, `B127`.
 *  Example: `1x4/DRUMS 1x8/fill1/A64 2x8/T3`. */
export function parseSong(text) {
  return String(text).trim().split(/\s+/).filter(Boolean).map(tok => {
    const [head, ...opts] = tok.split('/'), m = /^(\d+)x(\d+)$/i.exec(head);
    if (!m) throw new Error(`cannot read block "${tok}" (form: PATTERNxBARS[/options], e.g. 1x8/fill1/A64)`);
    const b = { pattern: +m[1] - 1, bars: +m[2], mute: 0, fill: 0, songA: 0, songB: 0 };
    if (b.pattern < 0 || b.pattern > 10 || b.bars < 1 || b.bars > 16) throw new Error(`block "${tok}": pattern 1..11, bars 1..16`);
    for (const o of opts) {
      let x;
      if ((x = /^fill([124])$/i.exec(o))) b.fill = { 1: 1, 2: 2, 4: 3 }[x[1]];
      else if ((x = /^([AB])(\d+)$/i.exec(o))) { const v = Math.min(127, +x[2]); if (x[1].toUpperCase() === 'A') b.songA = v; else b.songB = v; }
      else b.mute |= o.split('+').reduce((mm, n) => { const v = MUTES[n.toUpperCase()]; if (v === undefined) throw new Error(`block "${tok}": unknown option "${n}"`); return mm | v; }, 0);
    }
    return b;
  });
}
/** What to change on one block, from words: a whole block in song notation (`2x8/DRUMS/fill1`: everything about it)
 *  and/or single things (`pattern=2 bars=8 mute=T1+D2 mute=none fill=0|1|2|4 A=64 B=0`), which leave the rest. */
export function parseBlockChange(words) {
  const c = {};
  for (const w of words) {
    const i = w.indexOf('=');
    if (i < 0) { Object.assign(c, parseSong(w)[0]); continue; }
    const k = w.slice(0, i).toLowerCase(), v = w.slice(i + 1), n = (lo, hi) => { if (!/^\d+$/.test(v) || +v < lo || +v > hi) throw new Error(`${k} takes ${lo}..${hi}, not "${v}"`); return +v; };
    if (k === 'pattern') c.pattern = n(1, 11) - 1;
    else if (k === 'bars') c.bars = n(1, 16);
    else if (k === 'fill') { if (!['0', '1', '2', '4'].includes(v)) throw new Error(`fill takes 0, 1, 2 or 4 (bars), not "${v}"`); c.fill = { 0: 0, 1: 1, 2: 2, 4: 3 }[v]; }
    else if (k === 'a') c.songA = n(0, 127);
    else if (k === 'b') c.songB = n(0, 127);
    else if (k === 'mute') c.mute = /^none$/i.test(v) ? 0 : v.split('+').reduce((m, x) => { const b = MUTES[x.toUpperCase()]; if (b === undefined) throw new Error(`mute: not a track or lane: ${x} (T1..T3, D1..D4, DRUMS, SYNTHS, ALL, none)`); return m | b; }, 0);
    else throw new Error(`block: unknown "${k}" (pattern, bars, mute, fill, A, B, or a whole block such as 2x8/DRUMS/fill1)`);
  }
  if (!Object.keys(c).length) throw new Error('block: nothing to change');
  return c;
}
export function songText(song, blocks = []) {
  return song.blocks.map((b, i) => {
    const s = blocks[i] ?? {}, o = [];
    if (s.mute) o.push(muteNames(s.mute)); if (s.fill) o.push(`fill${[0, 1, 2, 4][s.fill]}`);
    if (s.songA) o.push(`A${s.songA}`); if (s.songB) o.push(`B${s.songB}`);
    return `${b.pattern + 1}x${b.bars}${o.map(x => '/' + x).join('')}`;
  }).join(' ');
}

/** Track 1..4 and lane 1..4 (the instrument's numbering) to the protocol's 0-based track and lane. */
export function where(track, lane) {
  if (!(track >= 1 && track <= 4)) throw new Error('track is 1..4 (4 = drum kit)');
  if (track === 4 && lane !== undefined && !(lane >= 1 && lane <= 4)) throw new Error('lane is 1..4 on the drum kit');
  return [track - 1, track === 4 ? (lane ?? 1) - 1 : 0];
}

export class Unit {
  constructor(transport) {
    const listeners = []; transport.onMessage(m => listeners.forEach(f => f(m)));
    const shared = { send: b => transport.send(b), onMessage: f => listeners.push(f), onRaw() {}, close: () => transport.close?.() };
    this.jcp = new Jcp(shared); this.device = new Device(shared, { timeout: 300 }); this.sounds = null; this.transportName = transport.name;
    this.sendMidi = b => transport.send(b);                                    // short MIDI (engine changes are program changes)
    this.closer = () => transport.close?.();
  }
  async start(name = 'jamesos') { this.hello = await this.jcp.hello(name); return this.hello; }
  close() { this.closer?.(); }

  /** A stable name for track (1..4) to its menu address; throws with the closest names when unknown. */
  address(name, track = 1, lane) {
    const n = NAMES[name]; if (!n) { const near = Object.keys(NAMES).filter(k => k.includes(name.split('.').pop())).slice(0, 8); throw new Error(`unknown setting "${name}"${near.length ? `; close: ${near.join(', ')}` : ''}`); }
    const global = n.scope === 'global', kit = track === 4 || n.scope === 'kit_track' || n.scope === 'lane';
    const at = kit ? n.kit : n.synth; if (!at) throw new Error(`"${name}" has no knob on ${kit ? 'the drum kit' : 'a synth track'}`);
    if (n.by === 'track') { where(track); return { t: 0, l: 0, ...at, knob: track - 1, global: true, by: 'track' }; }   // the mixer: a knob a track
    if (n.by === 'lane') { const [, ln] = where(4, lane ?? 1); return { t: 3, l: 0, ...at, knob: ln, global: true, by: 'lane' }; }
    const [t, l] = global ? [0, 0] : where(kit && !global ? 4 : track, lane);
    return { t, l, ...at, global };
  }
  static names() { return NAMES; }
  /** address(), on this unit. A name found by its label (`find: 'label'`: MONITOR and USB AUDIO, which firmware lines
   *  keep in different places on MIX, one in the other's old place) is looked for with KNOB_GET at its place, then at
   *  its places on other firmware (`elsewhere`), and refused when the unit has it nowhere. Other names: address(). */
  async addressOnUnit(name, track = 1, lane) { return (await this.#found(name, this.address(name, track, lane))).a; }
  async #found(name, a) {
    if (a.find !== 'label') return { a };
    const seen = [];
    for (const p of [a, ...(a.elsewhere ?? []).map(e => ({ ...a, ...e }))]) {
      const k = await this.jcp.knobGet(p.t, p.l, p.page, p.screen, p.knob);
      if (k?.label === a.label) return { a: p, k };
      seen.push(`${p.title} knob ${p.knob + 1} is ${k?.label || 'empty'}`);
    }
    throw Object.assign(new Error(`"${name}" (${a.label}) is not on this unit's firmware: ${seen.join('; ')}`), { code: NOT_ON_UNIT });
  }

  /** Read named settings: {name: text}. */
  async get(names, track = 1, lane) {
    const addrs = []; for (const nm of names) addrs.push(await this.addressOnUnit(nm, track, lane));
    const r = await this.jcp.knobGetMany(addrs.map(a => [a.t, a.l, a.page, a.screen, a.knob]));
    return Object.fromEntries(names.map((nm, i) => [nm, r[i].value === null ? `(${r[i].result})` : `${shown(addrs[i], r[i])} (${r[i].value}${twoWayAmount(addrs[i], r[i].value)})`]));
  }
  /** Set named settings: {name: number | choice text}. Returns what the unit kept, as text. A choice knob's range is
   *  read from the unit first: firmware lines and products differ in how many choices some knobs have (CLOCK SOURCE
   *  is OFF | USB/MIDI on 1.0, four positions on an FM-1 on 1.1), and the unit clamps a value past the end, which
   *  can change what it means. Every value is checked before anything is written. */
  async set(values, track = 1, lane) {
    const items = Object.entries(values).map(pair => { const [nm, v] = filterAlias(...pair); return { nm, v, a: this.address(nm, track, lane) }; });
    for (const x of items) { const f = await this.#found(x.nm, x.a); x.a = f.a; if (x.a.choice) x.a = await this.#asOnUnit(x.nm, x.a, x.v, f.k); }
    for (const x of items) {
      try { x.item = [x.a.t, x.a.l, x.a.page, x.a.screen, x.a.knob, knobValue(x.nm, x.a, x.v)]; }
      catch (e) {
        const elsewhere = x.a.tableChoices?.filter(c => !x.a.choices.includes(c));
        if (elsewhere?.length) e.message += ` on this unit (${elsewhere.join(', ')} ${elsewhere.length === 1 ? 'is' : 'are'} on other firmware)`;
        throw e;
      }
    }
    const r = await this.jcp.knobSetMany(items.map(x => x.item));
    return Object.fromEntries(items.map((x, i) => [x.nm, r[i].value === null ? `(${r[i].result})` : `${shown(x.a, r[i])} (${r[i].value}${twoWayAmount(x.a, r[i].value)})${r[i].result === 'ok' ? '' : ` (${r[i].result})`}`]));
  }
  /** A choice knob as this unit has it (one KNOB_GET, unless `known` is that knob's): the names table's list when the
   *  ranges agree, the list for the unit's range from choices_by_high, or numbers only for a range the table does not know. */
  async #asOnUnit(name, a, v, known) {
    const k = known ?? await this.jcp.knobGet(a.t, a.l, a.page, a.screen, a.knob);
    if (!k || (k.low === a.low && k.high === a.high)) return a;           // no knob there now: the write says so
    const list = k.low === a.low ? a.choices_by_high?.[k.high] : undefined;
    if (list?.length === k.high - k.low + 1) return { ...a, high: k.high, choices: list, tableChoices: a.choices };
    if (typeof v === 'number' || /^-?\d+$/.test(String(v).trim())) return { ...a, low: k.low, high: k.high, choices: undefined };
    throw new Error(`"${name}" on this unit is ${k.label} ${k.low}..${k.high} (now "${k.text}", ${k.value}), not the ${a.choices.join(' | ')} the names know: give a number from ${k.low} to ${k.high}`);
  }

  async soundList() {
    if (this.sounds) return this.sounds;
    const synth = [], kits = [];
    for (let i = 0; ; ++i) { const s = await this.jcp.soundName(0, i); synth.push({ i, name: s.name, group: s.group }); if (i + 1 >= s.count) break; }
    for (let i = 0; ; ++i) { const s = await this.jcp.soundName(3, i); kits.push({ i, name: s.name }); if (i + 1 >= s.count) break; }
    return this.sounds = { synth, kits };
  }
  /** Load a sound of the bank (a name, a part of one, or its number). Returns the sound and the engine it replaced. */
  async loadSound(track, sound) {
    const [t] = where(track), kit = t === 3, list = (await this.soundList())[kit ? 'kits' : 'synth'];
    const found = typeof sound === 'number' || /^\d+$/.test(String(sound)) ? list[Number(sound) - 1] : list.find(s => s.name.toUpperCase() === String(sound).toUpperCase()) ?? list.find(s => s.name.toUpperCase().includes(String(sound).toUpperCase()));
    if (!found) throw new Error(notInBank(sound, kit));
    const engine = await this.engine(track);
    await this.jcp.soundLoad(t, found.i);
    return { ...found, engine };
  }

  /** The engine a track (1..4) plays, as the HOME page writes it ("SNARE", "2 OP FM", "PLAITS KIT"). */
  async engine(track) {
    const [t] = where(track);
    return this.jcp.can(CAP.ENGINES) ? (await this.jcp.engine(t)).name : (await this.jcp.title(t, PAGE.HOME, 0)).title;
  }
  /** The engines a track (1..4) takes: [{place, name, program}], name as the screen writes it. From the unit when it
   *  has the capability (0x2000000), else from this library's table of JamesOS 1.0. */
  async engines(track) {
    const [t] = where(track);
    if (this.engineLists?.[t]) return this.engineLists[t];
    let list;
    if (this.jcp.can(CAP.ENGINES)) {
      const { count } = await this.jcp.engine(t); list = [];
      for (let place = 0; place < count; ++place) { const e = await this.jcp.engine(t, place); list.push({ place, name: e.name, program: e.program }); }
    } else list = t === 3 ? ENGINE_LIST.drum.map((e, place) => ({ place, name: engineName(e), program: ENGINE_LIST.first_program + ENGINE_LIST.synth.length + place }))
      : ENGINE_LIST.synth.map((e, place) => ({ place, name: engineName(e), program: ENGINE_LIST.first_program + place }));
    return (this.engineLists ??= {})[t] = list;
  }
  /** Set a synth track's engine by name ("SNARE" or "PL SNARE"). Only the engine changes: the track's settings
   *  stay as they are. Returns the engine the unit shows afterwards. On firmware without the capability
   *  (0x2000000) it is a MIDI program change on the track's MIDI channel, which must then not be OFF. */
  async setEngine(track, engine) {
    if (!(track >= 1 && track <= 3)) throw new Error('engines are for synth tracks 1..3: the drum kit has one engine (its kits are sound load --track 4, its lanes\' sounds jamesos drums)');
    const list = await this.engines(track), wanted = list.find(e => e.name === engineName(engine));
    if (!wanted) throw new Error(`"${engine}" is not a synth engine: jamesos engine list shows the ${list.length} that a synth track can play`);
    if (this.jcp.can(CAP.ENGINES)) return (await this.jcp.engineSet(track - 1, wanted.place)).name;
    const a = this.address(`global.midi.channel.track${track}`);
    const [r] = await this.jcp.knobGetMany([[a.t, a.l, a.page, a.screen, a.knob]]);
    if (!r.value) throw new Error(`this instrument's firmware (${this.hello?.identity ?? 'before the engine command'}) takes an engine only as a MIDI program change, and track ${track} listens on no MIDI channel (global.midi.channel.track${track} is ${r.value === 0 ? 'OFF' : 'unreadable'}): set it to 1..16 and try again, or choose the engine by hand`);
    this.sendMidi(Uint8Array.of(0xC0 | (r.value - 1), wanted.program));
    let now = '';
    for (let tries = 0; tries < 20; ++tries) {                         // the unit takes the program change in its own time
      await sleep(50); now = await this.engine(track);
      if (now === wanted.name) return now;
    }
    throw new Error(`the unit still shows ${now} on track ${track} after program ${wanted.program} (${wanted.name}) on MIDI channel ${r.value}`);
  }

  /** The sound each drum lane plays: [{lane 1..4, name, choice 0..2, choices: [three names]}]. Units without the
   *  capability (0x2000000) are read by the label the kit level screen gives each lane; name is null if that fails. */
  async drumLanes() {
    const out = [];
    for (let l = 0; l < 4; ++l) {
      if (this.jcp.can(CAP.ENGINES)) {
        const now = await this.jcp.drumVoice(l), choices = [];
        for (let c = 0; c < now.count; ++c) choices.push(c === now.choice ? now.name : (await this.jcp.drumVoice(l, c)).name);
        out.push({ lane: l + 1, name: now.name, choice: now.choice, choices });
      } else {
        const name = (await this.jcp.knobGet(3, 0, PAGE.PATCH, 3, l).catch(() => null))?.label || null, choice = DRUM_VOICES[l].indexOf(name);
        out.push({ lane: l + 1, name: choice < 0 ? null : name, choice: choice < 0 ? null : choice, choices: DRUM_VOICES[l] });
      }
    }
    return out;
  }
  /** Give drum lanes other sounds, by name: each name belongs to one lane ("CLAP" is lane 2's). Needs the
   *  capability (0x2000000). Returns drumLanes() afterwards. */
  async setDrumVoices(names) {
    if (!this.jcp.can(CAP.ENGINES)) throw new Error(`this instrument's firmware (${this.hello?.identity ?? 'unknown'}) has no command for a drum lane's sound: choose it by hand, with the lane open (FM-1: the PRESETS encoder on the SEQ page; SMK-37 Pro: K7 on the RETRIG page)`);
    const lanes = (await this.drumLanes()).map(l => l.choices), picks = names.map(n => drumVoice(n, lanes));
    const twice = picks.find((p, i) => picks.findIndex(q => q.lane === p.lane) !== i);
    if (twice) throw new Error(`lane ${twice.lane} plays one sound: ${picks.filter(p => p.lane === twice.lane).map(p => p.name).join(' and ')} are both its choices`);
    for (const p of picks) await this.jcp.drumVoiceSet(p.lane - 1, p.choice);
    return this.drumLanes();
  }

  /** The steps that are on, for the lanes chosen (SPARSE_LANES indexes): of the playing pattern, or of `pattern`
   *  (1..11) while another plays. A pattern never used has none. */
  async stepsOf(lanes = [0, 1, 2, 3, 4, 5, 6], pattern) {
    if (pattern !== undefined && !((await this.jcp.patternInfo()).used >> (pattern - 1) & 1)) return Object.fromEntries(lanes.map(k => [k, []]));
    return withPattern(this.jcp, pattern, { write: false }, p => this.jcp.stepsSparse(lanes, p));
  }
  /** Steps of the playing pattern, or of `pattern` (1..11), for every lane, as text. */
  async stepsAll(pattern) {
    const sp = await this.stepsOf(undefined, pattern);
    const label = k => k < 3 ? `T${k + 1}` : `D${k - 2}`;
    return SPARSE_LANES.map((_, k) => sp[k].length ? `${label(k)}: ${stepsText(sp[k], k >= 3)}` : null).filter(Boolean);
  }
  /** Replace (or add to) one lane of the playing pattern, or of `pattern` (1..11) while another plays. */
  async writeSteps(track, lane, text, { clear = true, pattern } = {}) {
    const [t, l] = where(track, lane), drum = t === 3, steps = parseSteps(text, drum);
    return withPattern(this.jcp, pattern, { write: true }, async p => {
      const full = clear ? Array.from({ length: 64 }, () => ({ on: false })) : null;
      if (full) { for (const s of steps) full[s.i] = s; const r = await this.jcp.stepsWrite(t, l, 0, full, p); const bad = r.filter(x => x !== 'ok').length; return { written: steps.length, refused: bad }; }
      const k = t < 3 ? t : 3 + l, used = p === undefined || ((await this.jcp.patternInfo()).used >> p & 1);
      const had = new Set(used ? (await this.jcp.stepsSparse([k], p))[k].map(x => x.i) : []);
      let refused = 0; for (const s of steps) { const r = await this.jcp.stepsWrite(t, l, s.i, [s], p); refused += r[0] !== 'ok'; }
      return { written: steps.length, refused, replaced: steps.filter(x => had.has(x.i)).map(x => x.i + 1) };   // a step holds one note or hit
    });
  }

  // ---- status, song, mix, projects: what the CLI and the MCP server both offer ----
  async status() {
    const s = await this.jcp.state();
    return `${s.playing ? 'playing' : 'stopped'} · ${s.bpm} BPM · pattern ${s.activePattern + 1}${s.queuedPattern !== null ? ` (next ${s.queuedPattern + 1})` : ''}${s.songPlaying ? ` · song block ${s.songPosition + 1}` : ''}${s.steps ? ` · at step T1 ${s.steps[0] + 1}, T2 ${s.steps[1] + 1}, T3 ${s.steps[2] + 1}, drums ${s.steps[3] + 1}` : ''}`;
  }
  async songRead() {
    const song = await this.jcp.songRead(), blocks = this.jcp.can(0x80000) ? await this.jcp.blocksRead() : [];
    return { song, blocks, text: songText(song, blocks) };
  }
  /** Write the arrangement from song notation (songParse); block settings follow. */
  async songWrite(text, { loopAtEnd = false, songMode = true } = {}) {
    const blocks = parseSong(text);
    await this.jcp.songWrite({ songMode, loopAtEnd, loops: [], blocks });
    // every block's settings, the empty ones too: the unit keeps a block's old settings by position
    for (let i = 0; i < blocks.length; ++i) await this.jcp.blockWrite(i, blocks[i]);
    return { blocks: blocks.length, bars: blocks.reduce((n, b) => n + b.bars, 0) };
  }
  /** One block of the song (1-based) as song notation, with where it sits. */
  async blockRead(n) {
    const { song, blocks } = await this.songRead();
    if (n > song.blocks.length) throw new Error(song.blocks.length ? `the song has ${song.blocks.length} block${song.blocks.length === 1 ? '' : 's'}` : 'the song has no blocks');
    const bar = song.blocks.slice(0, n - 1).reduce((x, b) => x + b.bars, 0);
    return { block: n, of: song.blocks.length, firstBar: bar + 1, lastBar: bar + song.blocks[n - 1].bars, text: songText({ blocks: [song.blocks[n - 1]] }, [blocks[n - 1]]) };
  }
  /** Change one block (parseBlockChange), leaving every other block alone. Its mutes, fill, A and B are written to
   *  that block only; a new pattern or bar count rewrites the block list, which the unit refuses while it plays. */
  async blockChange(n, change) {
    const { song, blocks } = await this.songRead();
    if (n > song.blocks.length) throw new Error(song.blocks.length ? `the song has ${song.blocks.length} block${song.blocks.length === 1 ? '' : 's'}` : 'the song has no blocks');
    const was = song.blocks[n - 1], list = ('pattern' in change && change.pattern !== was.pattern) || ('bars' in change && change.bars !== was.bars);
    if (list) await this.jcp.songWrite({ ...song, blocks: song.blocks.map((b, i) => i === n - 1 ? { ...b, pattern: change.pattern ?? b.pattern, bars: change.bars ?? b.bars } : b) })
      .catch(e => { throw /busy/.test(e.message) ? new Error("the song is playing: stop it to change a block's pattern or bars (its mutes, fill, A and B can change while it plays)") : e; });
    const now = { mute: 0, fill: 0, songA: 0, songB: 0, ...blocks[n - 1] }, next = { ...now };
    for (const k of ['mute', 'fill', 'songA', 'songB']) if (k in change) next[k] = change[k];
    if (['mute', 'fill', 'songA', 'songB'].some(k => next[k] !== now[k])) await this.jcp.blockWrite(n - 1, next);
    return this.blockRead(n);
  }
  /** The instrument's mutes and solos by name (T1..T3, D1..D4, DRUMS, SYNTHS, ALL); null leaves that side as it is. */
  async mix({ mute = null, solo = null } = {}) {
    const now = await this.jcp.mix(), bits = l => l.reduce((m, x) => m | (MUTES[String(x).toUpperCase()] ?? (() => { throw new Error(`not a track or lane: ${x} (T1..T3, D1..D4, DRUMS, SYNTHS, ALL)`); })()), 0);
    const mu = mute ? bits(mute) : now.mute | now.kitMute << 3, so = solo ? bits(solo) : now.solo | now.kitSolo << 3;
    const r = await this.jcp.mix({ mute: mu & 7, solo: so & 7, kitMute: mu >> 3 & 15, kitSolo: so >> 3 & 15 });
    return { muted: muteNames(r.mute | r.kitMute << 3), solo: muteNames(r.solo | r.kitSolo << 3) };
  }
  async play(block) { await this.jcp.transport(true, block === undefined ? undefined : block - 1); }
  async stop() { await this.jcp.transport(false); }
  /** End every note and effect tail on a stopped unit, so that it opens its project store (project list, project
   *  read). Changes neither the project nor flash. Firmware without the command is refused with a message saying so. */
  async silence() { await this.jcp.silence(); }
  async selectPattern(n) { await this.jcp.patternSelect(n - 1); }
  /** Save the live project to a slot (1..12). Writes flash; callers must only do this when the person asked. */
  async projectSave(slot, name = '', options = {}) { return this.jcp.projectSave(slot - 1, name, options); }
  async projectLoad(slot) { return this.jcp.projectLoad(slot - 1); }

  // ---- going back: what a change is about to replace, and putting it back ----
  /** Every named setting that belongs to a track (1..4), as knob items [t, lane, page, screen, knob]. The step knobs
   *  (SEQ screen 0, the kit's RETRIGGER page) are left out: they edit the step under the instrument's cursor. */
  trackAddresses(track) {
    const out = [];
    for (const [name, n] of Object.entries(NAMES)) {
      if (n.scope === 'global') continue;
      const lanes = n.by === 'lane' ? [1, 2, 3, 4] : [undefined];
      for (const lane of lanes) {
        if (n.by === 'lane' && track !== 4) continue;
        let a; try { a = this.address(name, track, lane); } catch { continue; }
        if (!n.by && a.t !== track - 1) continue;                    // a kit-only name asked for a synth track
        if ((a.page === PAGE.SEQ && a.screen === 0) || (a.t === 3 && a.page === PAGE.ARP)) continue;
        out.push([a.t, a.l, a.page, a.screen, a.knob]);
      }
    }
    return out;
  }
  /** What loading a sound replaces on a track: tone and filter (HOME 0..2), both envelopes, the sends and the LFOs. */
  soundAddresses(track) {
    return this.trackAddresses(track).filter(([, , page, screen]) => (page === PAGE.HOME && screen <= 2) || page === PAGE.ENV || (page === PAGE.FX && screen === 0) || (page === PAGE.LFO && screen <= 1));
  }
  /** A filter that modulation can push past fully open into high-pass: the words to warn with, or null. LFOs swing
   *  both ways by their depth; a patch pushes one way by its amount (when its source is at full). */
  async filterHeadroom(track) {
    if (track === 4) return null;
    const names = ['filter.cutoff', 'filter.env_depth', 'lfo1.target', 'lfo1.depth', 'lfo2.target', 'lfo2.depth', 'patch1.target', 'patch1.amount', 'patch1.enable', 'patch2.target', 'patch2.amount', 'patch2.enable'];
    const addrs = names.map(nm => { const a = this.address(nm, track); return [a.t, a.l, a.page, a.screen, a.knob]; });
    const r = await this.jcp.knobGetMany(addrs), v = Object.fromEntries(names.map((nm, i) => [nm, r[i]]));
    const cutoff = v['filter.cutoff'].value; if (cutoff === null || cutoff > 62) return null;
    const isFilter = x => x?.text === 'FILTER FREQUENCY', parts = [];
    for (const L of ['lfo1', 'lfo2']) if (isFilter(v[`${L}.target`]) && v[`${L}.depth`].value > 0) parts.push([`${L.toUpperCase()} ±${v[`${L}.depth`].value}`, v[`${L}.depth`].value]);
    for (const P of ['patch1', 'patch2']) if (isFilter(v[`${P}.target`]) && v[`${P}.enable`].text === 'ON' && v[`${P}.amount`].value > 0) parts.push([`${P.toUpperCase()} +${v[`${P}.amount`].value}`, v[`${P}.amount`].value]);
    if (v['filter.env_depth'].value > 0) parts.push([`envelope +${v['filter.env_depth'].value}`, v['filter.env_depth'].value]);
    const top = cutoff + parts.reduce((n, x) => n + x[1], 0);
    return parts.length && top > 62 ? `note: track ${track}'s filter is at ${cutoff} (${v['filter.cutoff'].text}) and modulation can add ${parts.map(x => x[0]).join(', ')}: up to ${top}, past fully open (62) into high-pass. Keep the sum at or below 62.` : null;
  }
  /** The named shared settings as knob items, except those found by their label: a snapshot keeps those by name
   *  (`named`), so one taken on one firmware line never writes into another knob on another line. */
  globalAddresses() {
    return Object.entries(NAMES).filter(([, n]) => n.scope === 'global' && !foundByLabel(n)).map(([name]) => { const a = this.address(name, 1); return [a.t, a.l, a.page, a.screen, a.knob]; });
  }
  async #named() {
    const out = {};
    for (const [name, n] of Object.entries(NAMES)) if (n.scope === 'global' && foundByLabel(n)) {
      try { out[name] = (await this.#found(name, this.address(name, 1))).k.value; }
      catch (e) { if (e.code !== NOT_ON_UNIT) throw e; }               // this unit's firmware has no such knob
    }
    return out;
  }
  async #values(addresses) {
    const r = await this.jcp.knobGetMany(addresses, { text: false });
    return addresses.map((a, i) => r[i].value === null ? null : [...a, r[i].value]).filter(Boolean);
  }
  async #lane(k, pattern) {                                          // a lane's 64 steps, the empty ones too; pattern 1..11 or the playing one
    const on = (await this.stepsOf([k], pattern))[k], full = Array.from({ length: 64 }, () => ({ on: false }));
    for (const { i, ...step } of on) full[i] = step;
    return full;
  }
  /** What `change` is about to replace: {kind: 'settings', names, track, lane} | {kind: 'sound', track} |
   *  {kind: 'lane', track, lane} | {kind: 'song'} | {kind: 'mix'}. The result goes to revert(). */
  async before(change) {
    const pattern = (await this.jcp.patternInfo().catch(() => ({ active: 0 }))).active;
    if (change.kind === 'settings') {
      const at = []; for (const nm of change.names) { const a = await this.addressOnUnit(nm, change.track ?? 1, change.lane); at.push([a.t, a.l, a.page, a.screen, a.knob]); }
      return { kind: 'settings', items: await this.#values(at) };
    }
    if (change.kind === 'sound') { const [t] = where(change.track); return { kind: 'sound', load: true, track: change.track, engine: await this.engine(change.track), items: await this.#values(this.soundAddresses(change.track)) }; }
    if (change.kind === 'lane') { const [t, l] = where(change.track, change.lane), k = t < 3 ? t : 3 + l; return { kind: 'lane', pattern: change.pattern ? change.pattern - 1 : pattern, k, steps: await this.#lane(k, change.pattern) }; }
    if (change.kind === 'song') { const { song, blocks } = await this.songRead(); return { kind: 'song', song, blocks }; }
    if (change.kind === 'block') { const { song, blocks } = await this.songRead(); return change.list ? { kind: 'song', song, blocks } : { kind: 'block', block: change.block, settings: blocks[change.block - 1] ?? {} }; }
    if (change.kind === 'engine') return { kind: 'engine', track: change.track, engine: await this.engine(change.track) };      // an engine change touches no setting
    if (change.kind === 'drums') return { kind: 'drums', lanes: (await this.drumLanes()).map(l => l.name) };
    if (change.kind === 'mix') return { kind: 'mix', mix: await this.jcp.mix() };
    if (change.kind === 'snapshot') return change.track ? { kind: 'sound', track: change.track, engine: await this.engine(change.track), items: await this.#values(this.trackAddresses(change.track)) } : { kind: 'snapshot', snapshot: await this.snapshot() };
    throw new Error(`nothing to remember for ${change.kind}`);
  }
  /** Put back what before() kept. Returns a line saying what was restored. */
  async revert(entry) {
    if (entry.kind === 'settings') { await this.jcp.knobSetMany(entry.items, { text: false }); return `${entry.items.length} setting${entry.items.length === 1 ? '' : 's'} put back`; }
    if (entry.kind === 'sound') {
      const [t] = where(entry.track);
      if (t < 3) await this.#engineBack(entry.track, entry.engine, { bank: true });
      await this.jcp.knobSetMany(entry.items, { text: false });
      return `track ${entry.track} back on ${entry.engine} with its ${entry.items.length} ${entry.load ? 'sound ' : ''}settings` + (t === 3 && entry.load ? ' (the kit itself is not reloaded: load it again by name if it changed)' : '');
    }
    if (entry.kind === 'engine') { await this.#engineBack(entry.track, entry.engine, { bank: false }); return `track ${entry.track} back on ${entry.engine}`; }
    if (entry.kind === 'drums') {
      const names = entry.lanes.filter(Boolean);
      if (names.length) await this.setDrumVoices(names);
      return `drum lanes back on ${names.join(', ')}`;
    }
    if (entry.kind === 'lane') {
      const [t, l] = SPARSE_LANES[entry.k];                          // the steps go back to their own pattern, playing or not
      const r = await withPattern(this.jcp, entry.pattern + 1, { write: true }, p => this.jcp.stepsWrite(t, l, 0, entry.steps, p));
      return `${entry.k < 3 ? `track ${entry.k + 1}` : `drum lane ${entry.k - 2}`} of pattern ${entry.pattern + 1} put back (${entry.steps.filter(x => x.on).length} steps)${r.some(x => x !== 'ok') ? ', some steps refused' : ''}`;
    }
    if (entry.kind === 'song') {
      await this.jcp.songWrite(entry.song);
      for (let i = 0; i < entry.song.blocks.length; ++i) await this.jcp.blockWrite(i, entry.blocks[i] ?? {});
      return `song put back (${entry.song.blocks.length} blocks)`;
    }
    if (entry.kind === 'block') { await this.jcp.blockWrite(entry.block - 1, entry.settings); return `block ${entry.block}'s mutes, fill, A and B put back`; }
    if (entry.kind === 'mix') { await this.jcp.mix(entry.mix); return 'mutes and solos put back'; }
    if (entry.kind === 'snapshot') return (await this.restore(entry.snapshot)).join('; ');
    throw new Error(`cannot put back ${entry.kind}`);
  }
  /** Put a synth track back on an engine, if it plays another. The unit's own command when it has one. Without it:
   *  a bank sound that plays the engine (`bank`: the settings it brings are about to be overwritten anyway), else
   *  a MIDI program change. */
  async #engineBack(track, engine, { bank }) {
    if (await this.engine(track) === engine) return;
    const i = bank && !this.jcp.can(CAP.ENGINES) ? ENGINE_SOUND[engine] : undefined;
    if (i !== undefined) await this.jcp.soundLoad(track - 1, i); else await this.setEngine(track, engine);
  }
  /** A snapshot of everything these commands can change: every named setting, the playing pattern's steps, the
   *  song and the mutes. Not the other patterns' steps (only the playing pattern is reachable). */
  async snapshot() {
    const pattern = (await this.jcp.patternInfo().catch(() => ({ active: 0 }))).active, tracks = [];
    for (let track = 1; track <= 4; ++track) tracks.push({ track, engine: await this.engine(track), items: await this.#values(this.trackAddresses(track)) });
    const lanes = []; for (let k = 0; k < 7; ++k) lanes.push(await this.#lane(k));
    const { song, blocks } = await this.songRead();
    return { format: 'jamesos-snapshot', version: 1, unit: this.hello.identity, taken: new Date().toISOString(), pattern, tracks,
      global: await this.#values(this.globalAddresses()), named: await this.#named(), lanes, song, blocks, mix: await this.jcp.mix(), drums: (await this.drumLanes()).map(l => l.name) };
  }
  async restore(snap, { track } = {}) {
    if (snap?.format !== 'jamesos-snapshot') throw new Error('not a jamesos snapshot file');
    if (track) return [await this.revert({ kind: 'sound', ...snap.tracks.find(t => t.track === track) })];      // one track's sound and settings only
    const done = [];
    await this.jcp.knobSetMany(snap.global, { text: false });
    for (const [name, v] of Object.entries(snap.named ?? {})) {      // by name: found by label on this unit, if it has it
      try { await this.set({ [name]: v }); } catch (e) { done.push(`${name} NOT restored: ${e.message}`); }
    }
    for (const t of snap.tracks) done.push(await this.revert({ kind: 'sound', ...t }));
    if (snap.drums?.some(Boolean)) {                                 // the drum lanes' sounds, where the firmware can set them
      const now = (await this.drumLanes()).map(l => l.name);
      if (snap.drums.every((n, k) => !n || n === now[k])) { /* as they were */ }
      else if (this.jcp.can(CAP.ENGINES)) done.push(await this.revert({ kind: 'drums', lanes: snap.drums }));
      else done.push(`drum lanes NOT restored (this firmware cannot set them): they were ${snap.drums.map((n, k) => `${k + 1} ${n ?? '?'}`).join(', ')}`);
    }
    const active = (await this.jcp.patternInfo().catch(() => ({ active: 0 }))).active;
    if (active === snap.pattern) for (let k = 0; k < 7; ++k) await this.jcp.stepsWrite(...SPARSE_LANES[k], 0, snap.lanes[k]);
    else done.push(`steps NOT restored: they belong to pattern ${snap.pattern + 1}; select it and restore again`);
    done.push(await this.revert({ kind: 'song', song: snap.song, blocks: snap.blocks }), await this.revert({ kind: 'mix', mix: snap.mix }));
    return done;
  }

  /** The whole project as compact text: a few batched requests. With `pattern` (1..11) the steps shown are that
   *  pattern's, not the active one's (the settings are the live ones either way). */
  async summary({ pattern } = {}) {
    const st = await this.jcp.state(), pi = await this.jcp.patternInfo();
    const song = await this.jcp.songRead(), blocks = this.jcp.can(0x80000) ? await this.jcp.blocksRead() : [];
    const mix = await this.jcp.mix().catch(() => null), modes = await this.jcp.modes().catch(() => null);
    const per = ['sound.timbre', 'sound.harmonics', 'sound.color', 'filter.cutoff', 'filter.resonance', 'amp.attack', 'amp.decay', 'amp.sustain', 'amp.release',
      'send.drive', 'send.mod', 'send.delay', 'send.reverb', 'lfo1.wave', 'lfo1.rate', 'lfo1.target', 'lfo1.depth', 'lfo2.wave', 'lfo2.rate', 'lfo2.target', 'lfo2.depth',
      'patch1.source', 'patch1.target', 'patch1.amount', 'patch1.enable', 'patch2.source', 'patch2.target', 'patch2.amount', 'patch2.enable', 'voice.portamento', 'voice.glide_mode', 'seq.length', 'seq.division']
      .filter(n => NAMES[n]);
    const glob = ['global.tempo', 'global.swing', 'global.reverb.engine', 'global.reverb.size', 'global.reverb.decay', 'global.compressor.source', 'global.compressor.threshold', 'global.compressor.ratio',
      'global.lfo.wave', 'global.lfo.rate', 'global.lfo.target', 'global.lfo.depth', 'global.filter.cutoff', 'fx.delay.engine', 'fx.delay.time', 'fx.delay.feedback'].filter(n => NAMES[n]);
    const addrs = [], keys = [];
    for (let track = 1; track <= 4; ++track) for (const n of per) { try { const a = this.address(n, track); addrs.push([a.t, a.l, a.page, a.screen, a.knob]); keys.push([track, n]); } catch { } }
    for (const n of glob) { try { const a = this.address(n, 1); addrs.push([a.t, a.l, a.page, a.screen, a.knob]); keys.push([0, n]); } catch { } }
    const levels = [0, 1, 2, 3].map(k => [0, 0, PAGE.MIX, 0, k]), pans = [0, 1, 2, 3].map(k => [0, 0, PAGE.MIX, 3, k]);
    const r = await this.jcp.knobGetMany([...addrs, ...levels, ...pans]);
    const titles = []; for (let track = 1; track <= 4; ++track) titles.push(await this.engine(track));
    const val = {}; keys.forEach(([track, n], i) => { if (r[i].value !== null) (val[track] ??= {})[n] = r[i].text; });
    const lv = r.slice(addrs.length, addrs.length + 4).map(x => x.text), pn = r.slice(addrs.length + 4).map(x => x.text);
    const g = val[0] ?? {}, short = (o, ks) => ks.filter(k => o[k] !== undefined).map(k => `${k.split('.').slice(1).join('.') || k}=${o[k]}`).join(' ');
    const lines = [];
    lines.push(`${this.hello.identity} · ${st.bpm} BPM · ${st.playing ? 'playing' : 'stopped'} · pattern ${pi.active + 1} active (used: ${[...Array(11).keys()].filter(i => pi.used >> i & 1).map(i => i + 1).join(',')}) · ${song.songMode ? 'SONG' : 'PATTERN'} mode${st.songPlaying ? `, at block ${st.songPosition + 1}` : ''}`);
    lines.push(`shared: ${short(g, glob)}`);
    for (let track = 1; track <= 4; ++track) {
      const v = val[track] ?? {}, on = k => v[k] && v[k] !== 'OFF';
      const parts = [`T${track}${track === 4 ? ' (kit)' : ''} ${titles[track - 1]} · level ${lv[track - 1]} pan ${pn[track - 1]}${mix && (mix.mute >> (track - 1) & 1) ? ' MUTED' : ''}${modes && track < 4 && (modes.poly >> (track - 1) & 1) ? ' poly' : ''}`,
        `tone ${short(v, ['sound.timbre', 'sound.harmonics', 'sound.color'])} · filter ${v['filter.cutoff']} res ${v['filter.resonance']}`,
        `amp A ${v['amp.attack']} D ${v['amp.decay']} S ${v['amp.sustain']} R ${v['amp.release']} · sends ${short(v, ['send.drive', 'send.mod', 'send.delay', 'send.reverb'])}`];
      for (const L of ['lfo1', 'lfo2']) if (on(`${L}.target`)) parts.push(`${L.toUpperCase()} ${v[`${L}.wave`]} ${v[`${L}.rate`]} → ${v[`${L}.target`]} ${v[`${L}.depth`]}`);
      for (const P of ['patch1', 'patch2']) if (v[`${P}.enable`] === 'ON') parts.push(`${P.toUpperCase()} ${v[`${P}.source`]} → ${v[`${P}.target`]} ${v[`${P}.amount`]}`);
      if (on('voice.glide_mode')) parts.push(`glide ${v['voice.portamento']} ${v['voice.glide_mode']}`);
      parts.push(`seq ${v['seq.length']} at ${v['seq.division']}`);
      lines.push(parts.join(' · '));
    }
    lines.push(`drum lanes: ${(await this.drumLanes()).map(l => `${l.lane} ${l.name ?? '?'}`).join(' · ')}`);
    if (pattern === undefined || pattern - 1 === pi.active) lines.push(`steps of pattern ${pi.active + 1}:`, ...(await this.stepsAll()).map(s => '  ' + s));
    else if (!(pi.used >> (pattern - 1) & 1)) lines.push(`pattern ${pattern} has never been used: no steps`);
    else {
      const about = this.jcp.can(CAP.ANY_PATTERN) ? (await this.jcp.patternInfo(pattern - 1).catch(() => ({}))).about : null;
      lines.push(`steps of pattern ${pattern} (not the active one${about ? `; track lengths ${about.lengths.join('/')}` : ''}):`, ...(await this.stepsAll(pattern)).map(s => '  ' + s));
    }
    if (song.blocks.length) {
      lines.push(`song (${song.songMode ? 'SONG' : 'PATTERN'} mode, ${song.loopAtEnd ? 'loops at end' : 'stops at end'}): ${songText(song, blocks)}`);
      if (song.loops.length) lines.push('loops: ' + song.loops.map(l => `blocks ${l.first + 1}-${l.last + 1} ×${l.repeats}`).join(', '));
    }
    return lines.join('\n');
  }
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Run `fn` on a pattern's steps. `pattern` is 1..11, or undefined for the playing one; `fn(p)` gets what the
 *  Jcp step methods take as their pattern (0..10, or undefined for the live pattern).
 *  - Firmware with capability 0x1000000: the pattern is reached where it is, while another plays. 'busy' (a pattern
 *    switch is waiting for the bar line) is retried for up to `patience` ms.
 *  - Older firmware reaches only the playing pattern. Stopped: the pattern is selected, `fn` runs, the pattern
 *    that was selected is selected again. Playing: an error, because selecting would change what is heard.
 *    A read never selects a pattern that was never used (selecting would make it): that is an error.
 *    A write to one makes it empty first, as the newer firmware does. */
export async function withPattern(jcp, pattern, { write = false, patience = 8000 } = {}, fn) {
  if (pattern === undefined || pattern === null) return fn(undefined);
  if (!Number.isInteger(pattern) || pattern < 1 || pattern > 11) throw new Error('pattern must be 1..11');
  const p = pattern - 1;
  if (jcp.can(CAP.ANY_PATTERN)) {
    for (const until = Date.now() + patience; ;) {
      try { return await fn(p); }
      catch (e) {
        if (e?.code === 'not available') throw new Error(`pattern ${pattern} has never been used: it has no steps`);
        if (e?.code === 'full') throw new Error(`the unit's pattern store is full: pattern ${pattern} was not changed (remove steps from a pattern that is not playing, or select pattern ${pattern} and edit it there)`);
        if (e?.code !== 'busy' || Date.now() >= until) throw e?.code === 'busy' ? new Error(`pattern ${pattern} is busy (a pattern switch is waiting for the bar line, a step is held, or a project is loading or saving); try again`) : e;
        await pause(60);
      }
    }
  }
  const info = await jcp.patternInfo();
  if (info.active === p && info.queued === null) return fn(undefined);
  const used = (info.used >> p & 1) !== 0;
  if (!write && !used) throw new Error(`pattern ${pattern} has never been used: it has no steps`);
  if ((await jcp.state()).playing)
    throw new Error(`this firmware reaches only the playing pattern's steps, and the transport is running: stop it first, or select the pattern (jamesos pattern ${pattern}), which changes what plays`);
  const select = async to => {
    await jcp.patternSelect(to);
    for (let i = 0; i < 50; ++i) { if ((await jcp.patternInfo()).active === to) return; await pause(20); }
    throw new Error(`the unit did not select pattern ${to + 1}`);
  };
  await select(p);
  try {
    if (!used) for (const [t, l] of SPARSE_LANES) await jcp.stepsWrite(t, l, 0, Array.from({ length: 64 }, () => ({ on: false })));   // selecting made it a copy
    return await fn(undefined);
  } finally { await select(info.active); }
}
export { PAGE, RESULT };
/** A transport by name: a MIDI port, `emu:PATH` or `http://127.0.0.1:PORT`. */
export async function openTransport(name) {
  if (name?.startsWith('emu:')) return (await import('./emulator.js')).openEmulator(name.slice(4));
  if (/^https?:\/\//.test(name ?? '')) return (await import('./transports/bridge.js')).openBridge(name);
  return (await import('./transports/node-midi.js')).openPort(name);
}
/** Open a unit by MIDI port name, the firmware as WebAssembly (`emu:PATH`), or a running `jamesos serve` (`http://127.0.0.1:PORT`). */
export async function openUnit(name, clientName = 'jamesos') {
  const u = new Unit(await openTransport(name)); await u.start(clientName); return u;
}
