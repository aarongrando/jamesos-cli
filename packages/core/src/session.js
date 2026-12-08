// SPDX-License-Identifier: GPL-3.0-only
// A JamesOS session (every setting and the playing pattern) as named values. Decoding and encoding are done by
// the firmware's own codec, compiled to WebAssembly (dist/session-codec.wasm); the names come from the
// session schema. Runs in Node and in the browser: the caller supplies the module's bytes and the schema.

const SECTION = { global: 0, master: 1, tracks: 2, kit: 3 };
const PATCH = ['source', 'target', 'amount', 'enabled'];
const VOICE = ['glide_amount', 'glide_mode', 'amp_mode', 'lpg_gate'];

export class SessionCodec {
  /** @param {BufferSource} wasmBytes dist/session-codec.wasm  @param {object} schema registry/session-schema */
  static async create(wasmBytes, schema) {
    const { instance } = await WebAssembly.instantiate(wasmBytes, {});
    return new SessionCodec(instance.exports, schema);
  }

  constructor(exports, schema) {
    this.x = exports;
    this.schema = schema;
    this.sections = Object.fromEntries(schema.sections.map(s => [s.name.toLowerCase(), s]));
  }

  get sessionBytes() { return this.x.jc_session_bytes(); }

  #wire() { return new Uint8Array(this.x.memory.buffer, this.x.jc_wire(), this.x.jc_wire_capacity()); }

  #read(sectionName, repeat) {
    const section = this.sections[sectionName];
    const slots = section.fields.reduce((n, f) => n + f.count, 0);
    const v = new Int16Array(this.x.memory.buffer, this.x.jc_values(SECTION[sectionName], repeat), slots);
    const out = {};
    let slot = 0;
    for (const f of section.fields) {
      out[f.name] = f.count === 1 ? v[slot] : Array.from(v.subarray(slot, slot + f.count));
      slot += f.count;
    }
    return out;
  }

  #write(sectionName, repeat, values) {
    const section = this.sections[sectionName];
    const slots = section.fields.reduce((n, f) => n + f.count, 0);
    const v = new Int16Array(this.x.memory.buffer, this.x.jc_values(SECTION[sectionName], repeat), slots);
    let slot = 0;
    for (const f of section.fields) {
      const given = values[f.name];
      if (given !== undefined) {
        if (f.count === 1) v[slot] = given;
        else for (let i = 0; i < f.count; ++i) v[slot + i] = given[i];
      }
      slot += f.count;
    }
  }

  #patches() { return this.x.jc_patches ? new Int16Array(this.x.memory.buffer, this.x.jc_patches(), this.x.jc_patch_values()) : null; }
  #voices() { return this.x.jc_voice_extra ? new Uint8Array(this.x.memory.buffer, this.x.jc_voice_extra(), this.x.jc_voice_extra_bytes()) : null; }

  #snapshot(version, clamped) {
    // Kept outside the schema's fields: each track's two PATCH slots, and the three synth tracks' glide amount,
    // glide mode, amp mode and LPG gate. A codec built before these were exported gives none of them.
    const tracks = [], patch = this.#patches(), voice = this.#voices();
    for (let t = 0; t < this.schema.tracks; ++t) {
      const track = this.#read('tracks', t);
      if (patch) track.patch = [0, 1].map(i => Object.fromEntries(PATCH.map((k, j) => [k, patch[(t * 2 + i) * 4 + j]])));
      if (voice && t < 3) VOICE.forEach((k, j) => { track[k] = voice[t * 4 + j]; });
      tracks.push(track);
    }
    return {
      version,
      clamped,
      // usb_audio_full (1.1: USB AUDIO = FULL) is kept in a spare bit, outside the schema's fields
      global: { ...this.#read('global', 0), usb_audio_full: this.x.jc_usb_audio_full?.() ?? 0 },
      master: this.#read('master', 0),
      tracks,
      kit: this.#read('kit', 0),
      pattern: new Uint8Array(this.x.memory.buffer, this.x.jc_pattern(), this.x.jc_pattern_bytes()).slice(),
    };
  }

  /** The firmware's default session. */
  defaults() {
    this.x.jc_session_defaults();
    return this.#snapshot(null, 0);
  }

  /** @param {Uint8Array} bytes a session as the unit stores it. Throws on a structural error. */
  decode(bytes) {
    if (bytes.length > this.x.jc_wire_capacity()) throw new RangeError('session too long');
    this.#wire().set(bytes);
    const rc = this.x.jc_session_decode(bytes.length);
    if (rc !== 0) throw new Error(`not a JamesOS session (firmware decode error ${rc})`);
    return this.#snapshot(bytes[4] | bytes[5] << 8, this.x.jc_clamps());
  }

  /** @returns {Uint8Array} the session in the firmware's current format; values are limited as the unit would. */
  encode(session) {
    this.x.jc_session_defaults();
    this.#write('global', 0, session.global ?? {});
    this.x.jc_set_usb_audio_full?.(session.global?.usb_audio_full ? 1 : 0);
    this.#write('master', 0, session.master ?? {});
    const patch = this.#patches(), voice = this.#voices();
    (session.tracks ?? []).forEach((t, i) => {
      this.#write('tracks', i, t);
      if (patch) (t.patch ?? []).slice(0, 2).forEach((p, k) => PATCH.forEach((name, j) => { if (p?.[name] !== undefined) patch[(i * 2 + k) * 4 + j] = p[name]; }));
      if (voice && i < 3) VOICE.forEach((name, j) => { if (t[name] !== undefined) voice[i * 4 + j] = t[name]; });
    });
    this.#write('kit', 0, session.kit ?? {});
    if (session.pattern) new Uint8Array(this.x.memory.buffer, this.x.jc_pattern(), this.x.jc_pattern_bytes()).set(session.pattern);
    const n = this.x.jc_session_encode();
    return this.#wire().slice(0, n);
  }
}
