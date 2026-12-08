// SPDX-License-Identifier: GPL-3.0-only
// The WebAssembly session codec against the native build of the same firmware code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SessionCodec } from '../src/session.js';

const here = new URL('.', import.meta.url);
const read = p => readFileSync(new URL(p, here));
const schema = JSON.parse(read('../../../registry/session-schema.draft.json'));
const native = JSON.parse(read('fixtures/default-session.native.json'));
const codec = await SessionCodec.create(read('../dist/session-codec.wasm'), schema);

test('the default session has the values the native codec gives', () => {
  const s = codec.defaults();
  const { usb_audio_full, ...global } = s.global;   // kept outside the field table (1.1), so not in the native list
  assert.deepEqual(global, native.global); assert.equal(usb_audio_full, 0);
  assert.deepEqual(s.master, native.master);
  // the PATCH slots and the voice settings are kept outside the field table, so they are not in the native list
  const extra = ['patch', 'glide_amount', 'glide_mode', 'amp_mode', 'lpg_gate'];
  assert.deepEqual(s.tracks.map(t => Object.fromEntries(Object.entries(t).filter(([k]) => !extra.includes(k)))), native.tracks);
  assert.deepEqual(s.tracks[0].patch, [0, 1].map(() => ({ source: 0, target: 0, amount: 0, enabled: 0 })));
  assert.equal(s.tracks[3].glide_amount, undefined, 'the kit has no voice settings');
  assert.deepEqual(s.kit, native.kit);
  assert.equal(s.pattern.length, native.pattern_bytes);
});

test('encode then decode gives the same session, byte for byte', () => {
  const bytes = codec.encode(codec.defaults());
  assert.equal(bytes.length, codec.sessionBytes);
  assert.equal(bytes.length, schema.total_bytes);
  const again = codec.decode(bytes);
  assert.equal(again.version, native.version);
  assert.equal(again.clamped, 0);
  assert.deepEqual(codec.encode(again), bytes);
});

test('a changed value survives, and an out-of-range value is limited as on the unit', () => {
  const s = codec.defaults();
  s.tracks[1].amp_release = 99;
  s.global.bpm = 30000;
  const back = codec.decode(codec.encode(s));
  assert.equal(back.tracks[1].amp_release, 99);
  const bpm = schema.sections[0].fields.find(f => f.name === 'bpm');
  assert.equal(back.global.bpm, bpm.max);
});

test('bytes that are not a session are refused', () => {
  assert.throws(() => codec.decode(new Uint8Array(64)), /not a JamesOS session/);
});

test('CLOCK SOURCE SEND and CLOCK, and USB AUDIO = FULL (1.1), are kept, each in its spare bit', () => {
  const base = codec.defaults();
  const plain = codec.encode(base);
  const send = codec.encode({ ...base, global: { ...base.global, midi_clock_in: 2 } });
  const diff = [...plain].flatMap((b, i) => b === send[i] ? [] : [[i, b ^ send[i]]]);
  assert.deepEqual(diff.map(d => d[1]), [0x20], 'one bit, and the clock row stays 0 (1.0 reads a 2 there as USB/MIDI)');
  const back = codec.decode(send);
  assert.equal(back.global.midi_clock_in, 2); assert.equal(back.clamped, 0); assert.equal(back.global.usb_audio_full, 0);
  assert.deepEqual(codec.encode(back), send);
  assert.equal(codec.decode(codec.encode({ ...base, global: { ...base.global, midi_clock_in: 1 } })).global.midi_clock_in, 1);
  // CLOCK (the clock only, 1.1): the row at 1, so 1.0 follows clock and transport, and bit 40 (0x40 of the same byte)
  const hand = codec.encode({ ...base, global: { ...base.global, midi_clock_in: 3 } });
  const follow = codec.encode({ ...base, global: { ...base.global, midi_clock_in: 1 } });
  assert.deepEqual([...follow].flatMap((b, i) => b === hand[i] ? [] : [b ^ hand[i]]), [0x40]);
  assert.equal(codec.decode(hand).global.midi_clock_in, 3); assert.equal(codec.decode(hand).clamped, 0);
  assert.deepEqual(codec.encode(codec.decode(hand)), hand);
  const full = codec.encode({ ...base, global: { ...base.global, usb_audio_full: 1 } });
  assert.deepEqual([...plain].flatMap((b, i) => b === full[i] ? [] : [b ^ full[i]]), [0x10]);
  assert.equal(codec.decode(full).global.usb_audio_full, 1); assert.equal(codec.decode(full).global.midi_clock_in, 0);
  assert.deepEqual(codec.encode(codec.decode(full)), full);
});

test('the PATCH slots and the voice settings survive decode and encode', () => {
  const base = codec.defaults(), plain = codec.encode(base);
  base.tracks[0].patch[0] = { source: 6, target: 7, amount: 32, enabled: 1 };
  base.tracks[3].patch[1] = { source: 7, target: 5, amount: -40, enabled: 1 };
  Object.assign(base.tracks[2], { glide_amount: 19, glide_mode: 2, amp_mode: 1, lpg_gate: 12 });
  const bytes = codec.encode(base), back = codec.decode(bytes);
  assert.notDeepEqual(bytes, plain);
  assert.equal(back.clamped, 0);
  assert.deepEqual(back.tracks[0].patch[0], { source: 6, target: 7, amount: 32, enabled: 1 });
  assert.deepEqual(back.tracks[3].patch[1], { source: 7, target: 5, amount: -40, enabled: 1 });
  assert.deepEqual(back.tracks[0].patch[1], { source: 0, target: 0, amount: 0, enabled: 0 });
  assert.deepEqual([back.tracks[2].glide_amount, back.tracks[2].glide_mode, back.tracks[2].amp_mode, back.tracks[2].lpg_gate], [19, 2, 1, 12]);
  assert.deepEqual(codec.encode(back), bytes);
  // a session given without them keeps the defaults: nothing is carried over from the decode before
  assert.deepEqual(codec.encode({ ...base, tracks: base.tracks.map(({ patch, glide_amount, glide_mode, amp_mode, lpg_gate, ...t }) => t) }), plain);
});
