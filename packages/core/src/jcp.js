// SPDX-License-Identifier: GPL-3.0-only
// JamesOS Control Protocol client: read and change a unit's settings, steps and arrangement while it plays.
// One file with no imports, so the browser Editor and Node use the same code. A transport is any object with
// send(Uint8Array), onMessage(callback) and close(); see transports/.
//
// This speaks JCP version 1 as the firmware answers it (spec/PROTOCOL.md): settings by menu position
// (commands 0x70-0x72), 10-byte step records, the arrangement as its 80-byte record, block settings, project slots.

export const RESULT = ['ok', 'unknown command', 'bad length', 'bad argument', 'no session', 'not controller',
  'busy', 'player active', 'not allowed', 'not available', 'unsupported', 'full'];
export const STEPS = 64, TRACKS = 4, DRUM_TRACK = 3, LANES = 4, PATTERNS = 11, STEP_BYTES = 10;
/** Capability bits of HELLO. */
export const CAP = { SESSION_READ: 0x100, PLAYHEAD: 0x2000, SOUNDS: 0x4000, MIXER: 0x8000, NOTICES: 0x10000, MODES: 0x20000, START_AT_BLOCK: 0x40000,
  BLOCK_SETTINGS: 0x80000, PROJECT_SLOTS: 0x100000, KNOB_BATCH: 0x200000, SPARSE_STEPS: 0x400000, PING_COUNTERS: 0x800000, ANY_PATTERN: 0x1000000, ENGINES: 0x2000000, SILENCE: 0x4000000 };
/** The lanes of STEPS_SPARSE, in its order: [track, lane]. */
export const SPARSE_LANES = [[0, 0], [1, 0], [2, 0], [3, 0], [3, 1], [3, 2], [3, 3]];

/** Pages of the screen, by the firmware's numbers. */
export const PAGE = { HOME: 0, ENV: 1, FX: 2, MIX: 3, SEQ: 4, ARP: 5, BROWSER: 6, LFO: 7, PATCH: 8, PUNCH: 9 };

function pack7(bytes) {
  const out = []; let acc = 0, bits = 0;
  for (const b of bytes) { acc |= b << bits; bits += 8; while (bits >= 7) { out.push(acc & 0x7f); acc >>>= 7; bits -= 7; } }
  if (bits) out.push(acc & 0x7f);
  return out;
}
function unpack7(sevens) {
  const out = []; let acc = 0, bits = 0;
  for (const s of sevens) { acc |= (s & 0x7f) << bits; bits += 7; if (bits >= 8) { out.push(acc & 0xff); acc >>>= 8; bits -= 8; } }
  return out;
}
const check = bytes => ~bytes.reduce((a, x) => a + x, 0) & 0xff;
const s32 = (b, i) => (b[i] | b[i + 1] << 8 | b[i + 2] << 16 | b[i + 3] << 24) | 0;
const w32 = v => [v & 255, v >> 8 & 255, v >> 16 & 255, v >> 24 & 255];
function cstring(b, at) { let end = at; while (end < b.length && b[end]) ++end; return [String.fromCharCode(...b.slice(at, end)), end + 1]; }

/** JCP's SysEx ID: 7D, the MIDI Association's ID for research and other non-commercial use. */
export const JCP_ID = 0x7d;
/** The ID before 7D. A client still reads it, and tries it when a unit does not answer under 7D. */
export const JCP_ID_BEFORE = 0x7c;
export const isJcpFrame = bytes => (bytes[1] === JCP_ID || bytes[1] === JCP_ID_BEFORE) && bytes[2] === 0x4a && bytes[3] === 0x43;

/** A request (`kind` 0, the default); a bridge that answers in the unit's place passes 1 for a reply. */
export function encodeJcp(cmd, body = [], seq = 0, client = 0, id = JCP_ID, kind = 0) {
  const head = [1, client << 2 | kind, seq & 255, cmd, body.length & 255, body.length >> 8, ...body];
  return Uint8Array.from([0xf0, id, 0x4a, 0x43, ...pack7([...head, check(head)]), 0xf7]);
}
/** @returns {{kind: number, client: number, seq: number, cmd: number, body: number[], id: number} | null} */
export function decodeJcp(message) {
  if (message.length < 6 || message[0] !== 0xf0 || !isJcpFrame(message) || message[message.length - 1] !== 0xf7) return null;
  const d = unpack7(Array.from(message.slice(4, -1)));
  if (d.length < 7 || d[0] !== 1) return null;
  const length = d[4] | d[5] << 8;
  if (d.length < 7 + length || check(d.slice(0, 6 + length)) !== d[6 + length]) return null;
  return { kind: d[1] & 3, client: d[1] >> 2, seq: d[2], cmd: d[3], body: d.slice(6, 6 + length), id: message[1] };
}

/** The body of STATE, as an answer or as a notice. */
export function decodeState(r) {
  const state = { playing: r[1] !== 0, recording: r[2] !== 0, cursor: r[3], activePattern: r[4], queuedPattern: r[5] === 255 ? null : r[5],
    songPosition: r[6], track: r[7], page: r[8], screen: r[9], externalClock: r[10] !== 0, songPlaying: r[11] !== 0 };
  if (r.length >= 20) Object.assign(state, { steps: [r[12], r[13], r[14], r[15]], lane: r[16], handsOn: r[17] !== 0, bpm: r[18] | r[19] << 8 });
  return state;
}
/**
 * A notice: something the unit says without being asked (capability 0x10000, asked for in hello).
 * @returns {{type: 'state'|'knob'|'steps'|'mix'|'modes'|'song'|'patterns'|'other'|'unknown'}} with the fields of its kind
 */
/** The modes a button combination sets on the instrument: `poly` has a bit for each synth track with polyphony on, `polyTracks` a bit for each track that has the switch, `chord` is Chord mode (null where the product has none). */
export function decodeModes(r) { return { poly: r[1], polyTracks: r[2], chord: r[3] === 2 ? null : r[3] === 1 }; }
export function decodeNotice(cmd, r) {
  if (cmd === 0x41) return { type: 'state', state: decodeState(r) };
  if (cmd === 0x71) return { type: 'knob', track: r[1], lane: r[2], page: r[3], screen: r[4], knob: r[5], value: s32(r, 6), text: cstring(r, 10)[0] };
  if (cmd === 0x30) return { type: 'steps', track: r[1], lane: r[2] };
  if (cmd === 0x43) return { type: 'mix', mix: { mute: r[1], solo: r[2], kitMute: r[3], kitSolo: r[4] } };
  if (cmd === 0x44) return { type: 'modes', modes: decodeModes(r) };
  if (cmd === 0x39) return { type: 'song' };
  if (cmd === 0x34) return { type: 'patterns', active: r[1], queued: r[2] === 255 ? null : r[2], used: r[3] | r[4] << 8 };
  if (cmd === 0x03) return { type: 'other' };
  return { type: 'unknown', cmd };
}

export class JcpError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

/** A step as the Editor uses it. Synth: note, chord (extra notes above the root, in semitones). Drum lane: retrig. */
export function decodeStep(r, drum) {
  const step = { on: (r[0] & 1) !== 0, note: r[1], velocity: r[2], length: r[3] | r[4] << 8, condition: r[5], offset: r[6] << 24 >> 24 };
  if (drum) { step.accent = (r[0] & 4) !== 0; step.retrig = { hits: r[7] & 7, spacing: r[7] >> 3 & 7 }; }
  else { step.tie = (r[0] & 2) !== 0; step.chord = [r[7], r[8], r[9]].filter(Boolean); }
  return step;
}
export function encodeStep(step, drum) {
  const flags = (step.on ? 1 : 0) | (!drum && step.tie ? 2 : 0) | (drum && step.accent ? 4 : 0);
  const length = step.length ?? (drum ? 0 : 16), chord = drum ? [] : [...(step.chord ?? [])].sort((a, b) => a - b);
  return [flags, step.note ?? 60, step.velocity ?? 100, length & 255, length >> 8, step.condition ?? 0, (step.offset ?? 0) & 255,
    drum ? ((step.retrig?.hits ?? 0) & 7) | ((step.retrig?.spacing ?? 0) & 7) << 3 : chord[0] ?? 0, chord[1] ?? 0, chord[2] ?? 0];
}
/** The arrangement record (80 bytes) as blocks and loops, and back. */
export function decodeSong(record) {
  const blocks = [], loops = [];
  for (let i = 0; i < record[2]; ++i) loops.push({ first: record[4 + i * 3], last: record[5 + i * 3], repeats: record[6 + i * 3] });
  for (let i = 0; i < record[0]; ++i) blocks.push({ pattern: record[16 + i] & 15, bars: (record[16 + i] >> 4) + 1 });
  return { songMode: (record[1] & 1) !== 0, loopAtEnd: (record[1] & 2) !== 0, loops, blocks };
}
export function encodeSong(song) {
  const record = new Array(80).fill(0);
  record[0] = song.blocks.length; record[1] = (song.songMode ? 1 : 0) | (song.loopAtEnd ? 2 : 0); record[2] = song.loops.length;
  [...song.loops].sort((a, b) => a.first - b.first).forEach((l, i) => { record[4 + i * 3] = l.first; record[5 + i * 3] = l.last; record[6 + i * 3] = l.repeats; });
  song.blocks.forEach((b, i) => { record[16 + i] = (b.pattern & 15) | (b.bars - 1) << 4; });
  return record;
}

const decodeEngine = r => ({ place: r[1], count: r[2], program: r[3], now: r[4], name: cstring(r, 5)[0] });
const decodeVoice = r => ({ choice: r[1], count: r[2], now: r[3], name: cstring(r, 4)[0] });
export class Jcp {
  /** The unit answers in about 1.5 ms, so a reply missing after 40 ms is lost: ask again (every request may be
   *  repeated safely). Project slots and other slow work set their own longer wait. */
  constructor(transport, { timeout = 40, attempts = 8 } = {}) {
    this.link = transport; this.timeout = timeout; this.attempts = attempts;
    this.seq = 0; this.client = 0; this.pending = null; this.chain = Promise.resolve(); this.capabilities = 0;
    this.stats = { requests: 0, retries: 0 };
    this.id = JCP_ID; this.answered = false;   // until a unit answers, every other attempt goes out under the ID before
    transport.onMessage(message => {
      const frame = decodeJcp(message);
      if (frame && frame.kind === 2) { this.onNotice?.(decodeNotice(frame.cmd, frame.body)); return; }
      if (frame && frame.kind === 1 && this.pending && frame.seq === this.pending.seq && frame.cmd === this.pending.cmd) { this.id = frame.id; this.answered = true; this.pending.resolve(frame.body); }
    });
  }
  /** Does the unit answer this capability (a CAP bit)? Known after hello(). */
  can(bit) { return (this.capabilities & bit) !== 0; }
  close() { this.link.close(); }

  /** One request, one reply; requests never overlap (the unit holds one frame at a time). Resolves to the reply body. */
  request(cmd, body = [], { timeout = this.timeout, attempts = this.attempts } = {}) {
    const run = async () => {
      const seq = this.seq = this.seq + 1 & 255;
      ++this.stats.requests;
      for (let attempt = 0; attempt < attempts; ++attempt) {
        if (attempt) ++this.stats.retries;
        const reply = await new Promise(resolve => {
          const timer = setTimeout(() => { this.pending = null; resolve(null); }, timeout);
          this.pending = { seq, cmd, resolve: b => { clearTimeout(timer); this.pending = null; resolve(b); } };
          this.link.send(encodeJcp(cmd, body, seq, this.client, this.answered || attempt % 2 === 0 ? this.id : JCP_ID_BEFORE));
        });
        if (reply) return reply;
      }
      throw new JcpError(`the unit did not answer (command 0x${cmd.toString(16)})`, 'timeout');
    };
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => {});
    return result;
  }
  /** A request answered by several replies under one sequence number (STEPS_SPARSE). `more(body)` says whether
   *  another part follows. Resolves to the bodies in order, or to the parts received so far when a part goes
   *  missing (the caller asks again from where they stop). */
  requestParts(cmd, body, more, { timeout = this.timeout, attempts = this.attempts } = {}) {
    const run = async () => {
      const seq = this.seq = this.seq + 1 & 255; ++this.stats.requests;
      for (let attempt = 0; attempt < attempts; ++attempt) {
        if (attempt) ++this.stats.retries;
        const parts = [];
        const done = await new Promise(resolve => {
          let timer;
          const arm = () => { clearTimeout(timer); timer = setTimeout(() => { this.pending = null; resolve(parts.length > 0); }, timeout * (parts.length ? 2 : 1)); };
          this.pending = { seq, cmd, resolve: b => { parts.push(b); if (b[0] !== 0 || !more(b)) { clearTimeout(timer); this.pending = null; resolve(true); } else arm(); } };
          arm();
          this.link.send(encodeJcp(cmd, body, seq, this.client, this.answered || attempt % 2 === 0 ? this.id : JCP_ID_BEFORE));
        });
        if (done) return parts;
      }
      throw new JcpError(`the unit did not answer (command 0x${cmd.toString(16)})`, 'timeout');
    };
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => {});
    return result;
  }
  /** As request, but a result other than ok is an error. */
  async ok(cmd, body = [], options) {
    const reply = await this.request(cmd, body, options);
    if (reply[0] !== 0) throw new JcpError(`the unit refused: ${RESULT[reply[0]] ?? reply[0]}`, RESULT[reply[0]] ?? 'refused');
    return reply;
  }

  /** With `notices`, a unit that can (capability 0x10000) tells what changes on it: set `onNotice` to hear them. */
  async hello(name = 'jamesos', { notices = false } = {}) {
    const token = Math.floor(Math.random() * 65535) + 1;
    const r = await this.ok(0x01, [token & 255, token >> 8, 1, 1, notices ? 3 : 1, ...[...name.slice(0, 24)].map(c => c.charCodeAt(0)), 0]);
    this.client = r[3]; this.capabilities = s32(r, 8) >>> 0;
    // Product 1 FM-1, 2 SMK-37 Pro; any other number is another firmware's instrument (PROTOCOL.md 15.2): its
    // identity string names it, and its limits below say what it has.
    const product = { 1: 'fm1', 2: 'smk37' }[r[5]] ?? `product-${r[5]}`;
    return { product, productNumber: r[5], sessionFormat: r[6] | r[7] << 8, capabilities: s32(r, 8) >>> 0,
      tracks: r[16], synthTracks: r[17], lanes: r[18], steps: r[19], patterns: r[20], blocks: r[21], loops: r[22],
      lfos: r[23], patchSlots: r[24], identity: cstring(r, 30)[0] };
  }
  /** With capability 0x800000 also the unit's own count of requests it had to drop and replies it lost. */
  async ping() { const r = await this.ok(0x03); const p = { playing: r[1] !== 0, changes: r[2] | r[3] << 8 };
    if (r.length >= 9) Object.assign(p, { droppedRequests: r[5] | r[6] << 8, lostReplies: r[7] | r[8] << 8 }); return p; }
  async state() {
    return decodeState(await this.ok(0x41));
  }
  /** Show a page of a track on the unit's own screen (units with capability 0x2000). */
  async panel(track, lane, page, screen) { await this.ok(0x42, [track, lane, page, screen]); }
  /** A sound of the bank (or a kit, for the drum track): its name and group (capability 0x4000). */
  async soundName(track, index) {
    const r = await this.ok(0x73, [track, index]);
    const [name, next] = cstring(r, 2), [group] = cstring(r, next);
    return { count: r[1], name, group };
  }
  async soundLoad(track, index) { await this.ok(0x74, [track, index]); }
  /** A track's engine (capability 0x2000000). Without `place`, the engine the track plays now; with it, the engine
   *  at that place of the list of engines the track takes. `now` is the place of the track's engine, `program`
   *  the MIDI program number that selects the engine, `name` as the HOME page writes it. */
  async engine(track, place) { return decodeEngine(await this.ok(0x45, place === undefined ? [track] : [track, place])); }
  /** Set a track's engine by its place in the track's list. Only the engine changes; every setting stays. */
  async engineSet(track, place) { return decodeEngine(await this.ok(0x46, [track, place])); }
  /** The sound a drum lane (0..3) plays (capability 0x2000000). Without `choice`, the one it plays now; with it
   *  (0..2), the name of that choice. `now` is the lane's choice. */
  async drumVoice(lane, choice) { return decodeVoice(await this.ok(0x47, choice === undefined ? [lane] : [lane, choice])); }
  /** Set a drum lane's sound to one of its choices (0..2). */
  async drumVoiceSet(lane, choice) { return decodeVoice(await this.ok(0x48, [lane, choice])); }
  /** Start or stop. With `block` (0-based, capability 0x40000) the song starts at that block; the unit
   *  selects the block's pattern first, so `playing` turns true a moment later. */
  async transport(start, block) { await this.ok(0x40, start && block !== undefined ? [1, block] : [start ? 1 : 0]); }
  /** Mutes and solos, one bit a track (mute, solo) and one bit a drum (kitMute, kitSolo). With `set`, they are written first (capability 0x8000). */
  async mix(set) {
    const r = await this.ok(0x43, set ? [set.mute, set.solo, set.kitMute, set.kitSolo] : []);
    return { mute: r[1], solo: r[2], kitMute: r[3], kitSolo: r[4] };
  }
  /** Polyphony and Chord mode (capability 0x20000). With `set` ({what: 'poly', track, on} or {what: 'chord', on}) one is written first. */
  async modes(set) {
    return decodeModes(await this.ok(0x44, set ? [set.what === 'chord' ? 1 : 0, set.track ?? 0, set.on ? 1 : 0] : []));
  }

  /** A knob of a page: null if that knob has no setting for this track. */
  async knobGet(track, lane, page, screen, knob) {
    const r = await this.request(0x70, [track, lane, page, screen, knob]);
    if (r[0] === 9) return null;
    if (r[0] !== 0) throw new JcpError(`the unit refused: ${RESULT[r[0]] ?? r[0]}`, RESULT[r[0]]);
    const [label, next] = cstring(r, 14), [text] = cstring(r, next);
    return { value: s32(r, 1), low: s32(r, 5), high: s32(r, 9), choice: r[13] !== 0, label, text };
  }
  /** @returns {{result: string, before: number, value: number, text: string}} `value` is what the unit kept */
  async knobSet(track, lane, page, screen, knob, value) {
    const r = await this.request(0x71, [track, lane, page, screen, knob, ...w32(value)]);
    if (r[0] !== 0 && r[0] !== 8) throw new JcpError(`the unit refused: ${RESULT[r[0]] ?? r[0]}`, RESULT[r[0]]);
    return { result: RESULT[r[0]], before: s32(r, 1), value: s32(r, 5), text: cstring(r, 9)[0] };
  }
  async title(track, page, screen) {
    const r = await this.ok(0x72, [track, page, screen]);
    const [title, next] = cstring(r, 1);
    return { title, screens: r[next] };
  }

  /** A pattern number (0..10) for the step commands, checked against the firmware: [] for the playing pattern
   *  (`pattern` left out), else the byte to send. Firmware without capability 0x1000000 reaches only the playing
   *  pattern: that is an error with code 'unsupported' (the agent layer's withPattern selects the pattern instead). */
  #pattern(pattern) {
    if (pattern === undefined || pattern === null) return [];
    if (!Number.isInteger(pattern) || pattern < 0 || pattern >= PATTERNS) throw new JcpError(`pattern must be 0..${PATTERNS - 1}`, 'bad argument');
    if (!this.can(CAP.ANY_PATTERN)) throw new JcpError('this firmware reads and writes steps only in the playing pattern', 'unsupported');
    return [pattern];
  }
  /** The steps of a track (lane 0) or of one drum lane: all 64, or the first `total`. From the playing pattern, or
   *  with `pattern` (0..10, capability 0x1000000) from that one while another plays. A pattern never used is
   *  refused ('not available'); 'busy' while a pattern switch waits for the bar line. */
  async stepsRead(track, lane = 0, total = STEPS, pattern) {
    const drum = track === DRUM_TRACK, steps = [], tail = this.#pattern(pattern);
    for (let first = 0; first < total; first += 11) {
      const count = Math.min(11, total - first), r = await this.ok(0x30, [track, lane, first, count, ...tail]);
      for (let i = 0; i < count; ++i) steps.push(decodeStep(r.slice(2 + i * STEP_BYTES, 2 + (i + 1) * STEP_BYTES), drum));
    }
    return steps;
  }
  /** Write steps to the playing pattern, or with `pattern` (0..10, capability 0x1000000) to that one while another
   *  plays; a pattern never used is made by the write (no other steps, the playing pattern's track lengths and
   *  speeds). 'full': the pattern store cannot take the change, nothing changed.
   *  @returns {string[]} one result per step ('ok', 'bad argument') */
  async stepsWrite(track, lane, first, steps, pattern) {
    const drum = track === DRUM_TRACK, results = [], tail = this.#pattern(pattern);
    for (let at = 0; at < steps.length; at += 50) {
      // a write to a stored pattern takes the unit about 28 ms (it decodes and encodes the pattern): wait longer before asking again
      const part = steps.slice(at, at + 50), r = await this.ok(0x31, [track, lane, first + at, part.length, ...part.flatMap(s => encodeStep(s, drum)), ...tail], tail.length ? { timeout: 200 } : undefined);
      for (let i = 0; i < part.length; ++i) results.push(RESULT[r[2 + i]] ?? String(r[2 + i]));
    }
    return results;
  }
  /** The active and queued pattern and which are used. With `pattern` (0..10) on firmware with capability 0x1000000
   *  also `about`: that pattern's {used, lengths, speeds} (four tracks) and the pattern store's {bytes, limit}. */
  async patternInfo(pattern) {
    const r = await this.ok(0x34, this.#pattern(pattern));
    const info = { active: r[1], queued: r[2] === 255 ? null : r[2], used: r[3] | r[4] << 8 };
    if (pattern !== undefined && pattern !== null && r.length >= 18)
      info.about = { pattern, used: r[5] !== 0, lengths: [...r.slice(6, 10)], speeds: [...r.slice(10, 14)], store: { bytes: r[14] | r[15] << 8, limit: r[16] | r[17] << 8 } };
    return info;
  }
  async patternSelect(pattern) { await this.ok(0x33, [pattern]); }
  async songRead() { const r = await this.ok(0x38); return decodeSong(r.slice(1, 81)); }
  async songWrite(song) { await this.ok(0x39, encodeSong(song)); }
  /** The settings of every block (capability 0x80000): {mute, fill, songA, songB}. mute: bits 0..2 tracks 1..3,
   *  bits 3..6 drum lanes 1..4. fill: 0 off, 1/2/3 = the fill state is on for the block's last 1/2/4 bars. */
  async blocksRead() {
    const out = [];
    for (;;) {
      const r = await this.ok(0x3A, [out.length]);
      for (let i = 0; i < r[1]; ++i) out.push({ mute: r[2 + 4 * i], fill: r[3 + 4 * i], songA: r[4 + 4 * i], songB: r[5 + 4 * i] });
      if (r[1] < 16) return out;
    }
  }
  /** Many knobs in as few exchanges as fit (KNOB_GET_MANY, capability 0x200000; one KNOB_GET each otherwise).
   *  `addresses`: [track, lane, page, screen, knob]. Returns per address {result, value, text} (null value: no such setting). */
  async knobGetMany(addresses, { text = true } = {}) {
    if (!this.can(CAP.KNOB_BATCH)) return Promise.all(addresses.map(async a => {
      const g = await this.knobGet(...a).catch(e => ({ error: e.code })); return g?.error ? { result: g.error, value: null } : g ? { result: 'ok', value: g.value, text: g.text } : { result: 'not available', value: null }; }));
    const out = [];
    for (let at = 0; at < addresses.length;) {
      const part = addresses.slice(at, at + 40), r = await this.ok(0x75, [text ? 1 : 0, part.length, ...part.flat()]);
      let i = 2; for (let k = 0; k < r[1]; ++k) out.push(this.#item(r, i, text, n => { i = n; }));
      if (!r[1]) throw new JcpError('the unit answered no knob', 'refused');
      at += r[1];
    }
    return out;
  }
  /** Many knobs set in order (KNOB_SET_MANY, capability 0x200000; one KNOB_SET each otherwise). `items`: [track, lane, page, screen, knob, value].
   *  Returns per item {result, value (kept), text}. */
  async knobSetMany(items, { text = true } = {}) {
    if (!this.can(CAP.KNOB_BATCH)) { const out = []; for (const it of items) { const r = await this.knobSet(...it).catch(e => ({ result: e.code, value: null })); out.push(r); } return out; }
    const out = [];
    for (let at = 0; at < items.length;) {
      const part = items.slice(at, at + 40), r = await this.ok(0x76, [text ? 1 : 0, part.length, ...part.flatMap(([t, l, p, s, k, v]) => [t, l, p, s, k, ...w32(v)])]);
      let i = 2; for (let k = 0; k < r[1]; ++k) out.push(this.#item(r, i, text, n => { i = n; }));
      if (!r[1]) throw new JcpError('the unit applied no knob', 'refused');
      at += r[1];
    }
    return out;
  }
  #item(r, i, text, moved) {
    const result = RESULT[r[i]] ?? String(r[i]);
    if (r[i] === 9 || r[i] === 3) { moved(i + 1); return { result, value: null }; }
    const value = s32(r, i + 1); let at = i + 5, t;
    if (text) { [t, at] = cstring(r, at); }
    moved(at); return { result, value, ...(text ? { text: t } : {}) };
  }
  /** Every step that is on in the playing pattern, or with `pattern` (0..10, capability 0x1000000) in that one, for
   *  the lanes chosen (SPARSE_LANES indexes 0..6), in one streamed request (capability 0x400000; a stepsRead per
   *  lane otherwise). Returns {lane index: [{i, ...step}]}. */
  async stepsSparse(lanes = [0, 1, 2, 3, 4, 5, 6], pattern) {
    const out = Object.fromEntries(lanes.map(k => [k, []])), which = this.#pattern(pattern)[0] ?? 255;
    if (!this.can(CAP.SPARSE_STEPS)) {
      for (const k of lanes) { const [t, l] = SPARSE_LANES[k]; out[k] = (await this.stepsRead(t, l, STEPS, pattern)).map((s, i) => ({ i, ...s })).filter(s => s.on); }
      return out;
    }
    const mask = lanes.reduce((m, k) => m | 1 << k, 0);
    let lane = 0, step = 0;
    for (;;) {
      const parts = await this.requestParts(0x36, [which, mask, lane, step], b => (b[1] & 1) !== 0);
      let complete = false, expect = 0;
      for (const b of parts) {
        if (b[0] !== 0) throw new JcpError(`the unit refused: ${RESULT[b[0]] ?? b[0]}`, RESULT[b[0]] ?? 'refused');
        if (b[2] !== expect++) break;                              // a part went missing: ask again from the last step kept
        for (let i = 3; i + 12 <= b.length; i += 12) {
          const k = b[i], s = b[i + 1]; out[k].push({ i: s, ...decodeStep(b.slice(i + 2, i + 12), k >= 3) });
          lane = k; step = s + 1;
        }
        if (!(b[1] & 1)) { complete = true; break; }
      }
      if (complete) return out;
      if (step >= STEPS) { lane += 1; step = 0; }
      if (lane >= 7) return out;
    }
  }
  /** The whole session record (the raw bytes SAVE keeps) in 112-byte parts (SESSION_READ, capability 0x100).
   *  Decode with SessionCodec (node.js loadCodecs). */
  async sessionRead() {
    let total = 1, bytes = null;
    for (let at = 0; at < total;) {
      const count = Math.min(112, total === 1 ? 112 : total - at), r = await this.ok(0x60, [at & 255, at >> 8, count]);
      total = r[3] | r[4] << 8; bytes ??= new Uint8Array(total);
      bytes.set(r.slice(6, 6 + r[5]), at); at += r[5];
    }
    return bytes;
  }
  /** One block's settings; allowed while the song plays. Fields left out keep 0. */
  /** Project slots (capability 0x100000), slots from 0. The transport must be stopped and the unit's SAVE menu closed.
   *  A load discards unsaved edits; a save overwrites the slot (one whose data the firmware cannot read only with `replace`). Flash work takes seconds, so the wait is long; a request that gets
   *  no answer is sent again (a frame can be lost), which is safe: loading or saving the same thing twice changes nothing more. */
  async projectInfo() { const r = await this.ok(0x50); return { loaded: r[1] ? r[1] - 1 : null, slots: r[2] }; }
  async #project(cmd, body) {
    const r = await this.request(cmd, body, { timeout: 12000, attempts: 3 });
    if (r[0] !== 0) { const text = r.length > 2 ? cstring(r, 2)[0] : ''; throw new JcpError(`the unit refused: ${text || RESULT[r[0]] || r[0]}`, RESULT[r[0]] ?? 'refused'); }
    return { loaded: r[1] ? r[1] - 1 : null };
  }
  async projectLoad(slot) { return this.#project(0x51, [slot]); }
  /** A slot that holds data the firmware cannot read (the menu's USED DATA or OLD FORMAT) is refused unless `replace` is set. */
  async projectSave(slot, name = '', { replace = false } = {}) { return this.#project(0x52, [slot | (replace ? 0x40 : 0), ...[...name.toUpperCase().slice(0, 12)].map(c => c.charCodeAt(0))]); }
  /** End every note and effect tail on a stopped unit (SILENCE, capability 0x4000000), as the SAVE button does before
   *  it acts: held, latched and stuck notes, delay and reverb tails. Nothing is written to flash and the project is
   *  not changed. The unit opens its project store (the saved-project list, a project read) only when nothing
   *  sounds; this is how a client gets it there. Refused with code 'unsupported' by firmware without the command,
   *  'player active' while the transport runs, 'busy' while a step is held or the SAVE menu is open. Repeating it
   *  is safe. */
  async silence() {
    if (!this.can(CAP.SILENCE)) throw new JcpError('this firmware is too old to be silenced from the computer (it has no SILENCE command, capability 0x4000000): update JamesOS, or let the sound die away and switch HOLD off by hand', 'unsupported');
    const r = await this.request(0x53, [], { timeout: 2000, attempts: 3 });   // the unit rebuilds its engines and effects: longer than a read
    if (r[0] === 7) throw new JcpError('the sequencer is playing, so the unit was not silenced: stop it first', 'player active');
    if (r[0] === 6) throw new JcpError('the unit is busy, so it was not silenced: a step is held or the SAVE menu is open, or the sound could not be ended just now. Try again', 'busy');
    if (r[0] !== 0) throw new JcpError(`the unit refused: ${RESULT[r[0]] ?? r[0]}`, RESULT[r[0]] ?? 'refused');
  }
  async blockWrite(block, { mute = 0, fill = 0, songA = 0, songB = 0 } = {}) { await this.ok(0x3B, [block, mute, fill, songA, songB]); }
}
