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
  assert.deepEqual(s.global, native.global);
  assert.deepEqual(s.master, native.master);
  assert.deepEqual(s.tracks, native.tracks);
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
