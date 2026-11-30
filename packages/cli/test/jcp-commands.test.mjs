import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareJcpCommand } from '../src/jcp-commands.js';

const dir = mkdtempSync(join(tmpdir(), 'jcp-edit-test-'));
let next = 0;
function file(data) { const path = join(dir, `${next++}.json`); writeFileSync(path, JSON.stringify(data)); return path; }
const off = () => ({ on: false, note: 60, velocity: 100, length: 16, condition: 0, offset: 0, tie: false, chord: [] });
function fake() {
  const state = { playing: true, recording: false }, steps = Array.from({ length: 64 }, off), calls = [];
  return { state: async () => state, steps, calls,
    stepsRead: async (track, lane, total = 64) => { calls.push(['read', track, lane, total]); return steps.slice(0, total).map(s => ({ ...s })); },
    stepsWrite: async (track, lane, first, records) => { calls.push(['write', track, lane, first, records]); records.forEach((s, i) => { steps[first + i] = s.on ? { ...s } : off(); }); return records.map(() => 'ok'); },
    transport: async start => { calls.push(['transport', start]); state.playing = start; },
    title: async () => ({ title: 'FX', screens: 5 }),
    knobGet: async () => ({ value: 20, low: 0, high: 127, label: 'REVERB' }),
    knobSet: async (...args) => { calls.push(['knobSet', ...args]); return { result: 'ok' }; },
    soundName: async (track, index) => ({ count: 2, name: ['A', 'B'][index], group: 'KEYS' }),
    soundLoad: async (...args) => { calls.push(['soundLoad', ...args]); },
  };
}
test('invalid track, lane, command shape, option and step records are rejected before connecting', () => {
  for (const a of [
    { _: ['steps', 'read'], track: 0 }, { _: ['steps', 'read'], track: 1, lane: 2 },
    { _: ['transport', 'toggle'] }, { _: ['poly', 'on'], track: 4 },
    { _: ['knob', 'set', 'fx', '1', '4'], track: 1 },
    { _: ['steps', 'write'], track: 3, in: file([{ on: true, note: 256 }]) },
    { _: ['steps', 'write'], track: 3, in: file([{ on: true, velocity: 0 }]) },
    { _: ['steps', 'write'], track: 3, in: file([{ on: true, chord: [7, 7] }]) },
    { _: ['steps', 'write'], track: 3, in: file([{ on: true, lenght: 32 }]) },
    { _: ['steps', 'write'], track: 3, first: 64, in: file([{ on: true }, { on: true }]) },
    { _: ['steps', 'write'], track: 3, in: file(null) },
    { _: ['steps', 'read'], track: 3, in: 'not-used' },
    { _: ['transport', 'start'], track: 3 },
  ]) assert.throws(() => prepareJcpCommand(a));
});
test('step patches use one-based positions, verify normalization and never stop playback', async () => {
  const j = fake();
  j.steps[0] = { ...off(), on: true, note: 48 };
  const run = prepareJcpCommand({ _: ['steps', 'write'], track: 3, first: 4,
    in: file([{ on: true, note: 36, length: 42, velocity: 72 }, { on: false, note: 99 }]) });
  const result = await run(j);
  assert.equal(result.verified, true);
  assert.equal(j.calls[0][0], 'write'); assert.deepEqual(j.calls[0].slice(1, 4), [2, 0, 3]);
  assert.equal(j.steps[0].note, 48); assert.equal(j.steps[3].note, 36);
  assert.equal(j.steps[4].note, 60); assert.equal((await j.state()).playing, true);
  assert.ok(j.calls.every(c => c[0] !== 'transport'));
});
test('if-empty refuses occupied target without sending writes', async () => {
  const j = fake(); j.steps[6].on = true;
  const run = prepareJcpCommand({ _: ['steps', 'write'], track: 1, first: 7, 'if-empty': true, in: file([{ on: true }]) });
  await assert.rejects(run(j), /occupied/); assert.ok(j.calls.every(c => c[0] !== 'write'));
});
test('read output can be written back and conflicting destination metadata is rejected', async () => {
  const result = await prepareJcpCommand({ _: ['steps', 'read'], track: 2, first: 4, count: 2 })(fake());
  const path = file(result);
  await prepareJcpCommand({ _: ['steps', 'write'], track: 2, first: 4, in: path })(fake());
  assert.throws(() => prepareJcpCommand({ _: ['steps', 'write'], track: 3, first: 4, in: path }), /file track/);
});
test('partial refusal and readback mismatches fail rather than claiming success', async () => {
  const run = prepareJcpCommand({ _: ['steps', 'write'], track: 1, in: file([{ on: true, offset: 5 }]) });
  const refused = fake(); refused.stepsWrite = async () => ['bad argument'];
  await assert.rejects(run(refused), /earlier steps may have changed/);
  const clamped = fake(), write = clamped.stepsWrite;
  clamped.stepsWrite = async (...a) => { const result = await write(...a); clamped.steps[0].offset = 0; return result; };
  await assert.rejects(run(clamped), /readback differs/);
});
test('drum lane and pitch are separate; pitch defaults to 60', async () => {
  const j = fake();
  await prepareJcpCommand({ _: ['steps', 'write'], track: 4, lane: 3, in: file([{ on: true, velocity: 40 }]) })(j);
  assert.deepEqual(j.calls[0].slice(1, 4), [3, 2, 0]);
  assert.equal(j.steps[0].note, 60); assert.equal(j.steps[0].length, 0);
});
test('knob set validates range and verifies the retained value', async () => {
  const j = fake();
  await assert.rejects(prepareJcpCommand({ _: ['knob', 'set', 'fx', '1', '4', '128'], track: 3 })(j), /from 0 to 127/);
  assert.equal(j.calls.length, 0);
  const run = prepareJcpCommand({ _: ['knob', 'set', 'fx', '1', '4', '5'], track: 3 });
  await assert.rejects(run(j), /readback mismatch/);
  j.knobSet = async () => ({ result: 'not allowed' });
  await assert.rejects(run(j), /refused/);
  let value = 20; j.knobGet = async () => ({ value, low: 0, high: 127, label: 'REVERB' });
  j.knobSet = async (...a) => { value = a[5]; return { result: 'ok' }; };
  assert.equal((await run(j)).value, 5);
});
test('preset numbers are one-based and checked against the actual bank', async () => {
  const j = fake();
  assert.deepEqual((await prepareJcpCommand({ _: ['sound', 'list'], track: 3 })(j)).sounds.map(s => s.number), [1, 2]);
  await prepareJcpCommand({ _: ['sound', 'load', '2'], track: 3 })(j);
  assert.deepEqual(j.calls[0], ['soundLoad', 2, 1]);
  await assert.rejects(prepareJcpCommand({ _: ['sound', 'load', '3'], track: 3 })(j), /from 1 to 2/);
});
test('transport is only changed by an explicit transport command', async () => {
  const j = fake(); await prepareJcpCommand({ _: ['transport', 'stop'] })(j);
  assert.equal((await j.state()).playing, false);
});
