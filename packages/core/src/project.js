// SPDX-License-Identifier: GPL-3.0-only
// A saved JamesOS project (PSC3): its settings, arrangement and patterns. Decoded by the firmware's own code,
// compiled to WebAssembly (dist/project-codec.wasm). Runs in Node and in the browser.

const STEP_BYTES = 8, STEPS = 64, TRACKS = 4, DRUM_TRACK = 3, LANES = 4, PATTERNS = 11;

function stepRecords(bytes, drum) {
  const out = [];
  for (let i = 0; i < STEPS; ++i) {
    const r = bytes.subarray(i * STEP_BYTES, (i + 1) * STEP_BYTES);
    const step = {
      on: (r[0] & 1) !== 0,
      note: r[1],
      velocity: r[2],
      length: r[3] | r[4] << 8,          // sixteenths of a step
      condition: r[5],
      offset: r[6] << 24 >> 24,          // 1/128 notes, signed
    };
    if (drum) { step.accent = (r[0] & 4) !== 0; step.retrig = { hits: r[7] & 7, spacing: r[7] >> 3 & 7 }; }
    else { step.tie = (r[0] & 2) !== 0; step.chord = { type: r[7] & 7, extensions: r[7] >> 3 & 15 }; }
    out.push(step);
  }
  return out;
}

function arrangement(record) {
  const blocks = [], loops = [];
  for (let i = 0; i < record[2]; ++i) loops.push({ first: record[4 + i * 3], last: record[5 + i * 3], repeats: record[6 + i * 3] });
  for (let i = 0; i < record[0]; ++i) blocks.push({ pattern: record[16 + i] & 15, bars: (record[16 + i] >> 4) + 1 });
  return { songMode: (record[1] & 1) !== 0, loopAtEnd: (record[1] & 2) !== 0, loops, blocks };
}

export class ProjectCodec {
  /** @param {BufferSource} wasmBytes dist/project-codec.wasm */
  static async create(wasmBytes) {
    const { instance } = await WebAssembly.instantiate(wasmBytes, {});
    return new ProjectCodec(instance.exports);
  }

  constructor(exports) { this.x = exports; }

  #bytes(pointer, length) { return new Uint8Array(this.x.memory.buffer, pointer, length); }

  /**
   * @param {Uint8Array} bytes a project as the unit saves it (PSC3, up to 3,584 bytes)
   * @returns {{session: Uint8Array, arrangement: object, activePattern: number, patterns: (object|null)[], oldFormat: boolean}}
   *   `session` goes to SessionCodec.decode for the named settings.
   */
  decode(bytes) {
    if (bytes.length > this.x.jp_input_capacity()) throw new RangeError('project too long');
    this.#bytes(this.x.jp_input(), bytes.length).set(bytes);
    const rc = this.x.jp_decode(bytes.length);
    if (rc !== 0) throw new Error(rc === 1 ? 'project does not fit' : 'not a valid JamesOS project');
    const used = this.x.jp_patterns_used(), patterns = [];
    for (let p = 0; p < PATTERNS; ++p) {
      if (!(used >> p & 1)) { patterns.push(null); continue; }
      const tracks = [];
      for (let t = 0; t < TRACKS; ++t) {
        const track = { length: this.x.jp_pattern_length(p, t), division: this.x.jp_pattern_division(p, t) };
        if (t === DRUM_TRACK) {
          track.lanes = [];
          for (let l = 0; l < LANES; ++l) track.lanes.push(stepRecords(this.#bytes(this.x.jp_pattern_steps(p, t, l), STEPS * STEP_BYTES).slice(), true));
        } else track.steps = stepRecords(this.#bytes(this.x.jp_pattern_steps(p, t, 0), STEPS * STEP_BYTES).slice(), false);
        tracks.push(track);
      }
      patterns.push({ tracks });
    }
    return {
      session: this.#bytes(this.x.jp_session(), this.x.jp_session_bytes()).slice(),
      arrangement: arrangement(this.#bytes(this.x.jp_song(), this.x.jp_song_bytes())),
      activePattern: this.x.jp_pattern_active(),
      patterns,
      oldFormat: this.x.jp_old_format_seen() !== 0,
    };
  }

  /** The raw items, as text lines, in the form test/native/project_dump prints them. For cross-checks. */
  dump(bytes) {
    const hex = b => Array.from(b, v => v.toString(16).padStart(2, '0')).join('');
    this.#bytes(this.x.jp_input(), bytes.length).set(bytes);
    const rc = this.x.jp_decode(bytes.length), lines = [`decode ${rc}`];
    if (rc) return lines.join('\n') + '\n';
    const used = this.x.jp_patterns_used();
    lines.push(`used ${used} active ${this.x.jp_pattern_active()} old ${this.x.jp_old_format_seen()}`);
    lines.push(`session ${hex(this.#bytes(this.x.jp_session(), this.x.jp_session_bytes()))}`);
    lines.push(`song ${hex(this.#bytes(this.x.jp_song(), this.x.jp_song_bytes()))}`);
    for (let p = 0; p < PATTERNS; ++p) if (used >> p & 1) for (let t = 0; t < TRACKS; ++t) {
      lines.push(`pattern ${p} track ${t} length ${this.x.jp_pattern_length(p, t)} division ${this.x.jp_pattern_division(p, t)}`);
      for (let l = 0; l < (t === DRUM_TRACK ? LANES : 1); ++l)
        lines.push(`steps ${p} ${t} ${l} ${hex(this.#bytes(this.x.jp_pattern_steps(p, t, l), STEPS * STEP_BYTES))}`);
    }
    return lines.join('\n') + '\n';
  }
}
