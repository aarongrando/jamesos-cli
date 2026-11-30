// SPDX-License-Identifier: GPL-3.0-only
// Projects as saved by the unit: 1.0b (envelope 6, session 20) and 1.0 (envelope 7, session 22).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ProjectCodec } from '../src/project.js';
import { SessionCodec } from '../src/session.js';

const here = new URL('.', import.meta.url);
const read = p => readFileSync(new URL(p, here));
const schema = JSON.parse(read('../../../registry/session-schema.draft.json'));
const project = await ProjectCodec.create(read('../dist/project-codec.wasm'));
const session = await SessionCodec.create(read('../dist/session-codec.wasm'), schema);

for (const [name, file, version] of [['1.0b', 'fixtures/project-1.0b-session20.psc', 20], ['1.0', 'fixtures/project-1.0-session22.psc', 22]]) {
  test(`a project saved by ${name} is read`, () => {
    const p = project.decode(new Uint8Array(read(file)));
    assert.equal(p.patterns.filter(Boolean).length, 1);
    const s = session.decode(p.session);
    assert.equal(s.version, version);
    assert.ok(s.kit.global_lfo_sync >= 0 && s.kit.global_lfo_sync <= 16);
  });
}

test('a damaged project is refused', () => {
  const bytes = new Uint8Array(read('fixtures/project-1.0-session22.psc'));
  bytes[40] ^= 0xff;
  assert.throws(() => project.decode(bytes), /not a valid JamesOS project/);
});
