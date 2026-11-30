// SPDX-License-Identifier: GPL-3.0-only
// Steps of a pattern that is not the playing one: the pattern byte on firmware with capability 0x1000000, and
// select-edit-select back on firmware without it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Jcp, CAP, withPattern, Unit } from '../src/node.js';
import { fakeUnit } from './fake-unit.mjs';

const open = async options => { const unit = fakeUnit(options), jcp = new Jcp(unit.transport); await jcp.hello('test'); unit.log.length = 0; return { unit, jcp }; };
const note = (n, more = {}) => ({ on: true, note: n, velocity: 100, length: 16, ...more });

test('with the capability, steps are read and written in a pattern that is not playing', async () => {
  const { unit, jcp } = await open({ anyPattern: true, playing: true });
  assert.ok(jcp.can(CAP.ANY_PATTERN));
  assert.deepEqual(await jcp.stepsWrite(0, 0, 4, [note(57), note(60)], 2), ['ok', 'ok']);
  assert.equal(unit.sent(0x31)[0].at(-1), 2);                     // the pattern byte follows the records
  assert.equal(unit.sent(0x31)[0].length, 1 + 4 + 20 + 1);
  assert.equal(unit.active, 0); assert.equal(unit.sent(0x33).length, 0);        // nothing was selected
  assert.ok(unit.patterns[0][0].every(r => !(r[0] & 1)));          // the playing pattern has no new step
  const steps = await jcp.stepsRead(0, 0, 8, 2);
  assert.deepEqual(steps.map(s => s.on ? s.note : 0), [0, 0, 0, 0, 57, 60, 0, 0]);
  assert.equal(unit.sent(0x30)[0].length, 1 + 5);
  assert.deepEqual((await jcp.stepsSparse([0], 2))[0].map(s => [s.i, s.note]), [[4, 57], [5, 60]]);
  assert.equal(unit.sent(0x36)[0][1], 2);
  assert.deepEqual((await jcp.stepsSparse([0]))[0], []);           // without a pattern: the playing one, byte 255
  assert.equal(unit.sent(0x36)[1][1], 255);
  const info = await jcp.patternInfo(2);
  assert.deepEqual(info.about, { pattern: 2, used: true, lengths: [16, 16, 32, 16], speeds: [1, 1, 1, 1], store: { bytes: 0x234, limit: 0x1001 } });
  assert.equal((await jcp.patternInfo()).about, undefined);
  await assert.rejects(jcp.stepsRead(0, 0, 8, 5), e => e.code === 'not available');
  await assert.rejects(jcp.stepsRead(0, 0, 8, 11), e => e.code === 'bad argument');
  // requests without a pattern are byte for byte the old ones
  await jcp.stepsRead(1, 0, 4); assert.deepEqual(unit.sent(0x30).at(-1), [0x30, 1, 0, 0, 4]);
  await jcp.stepsWrite(1, 0, 0, [note(40)]); assert.equal(unit.sent(0x31).at(-1).length, 1 + 4 + 10);
});

test('withPattern: retries busy, and says what a refusal means', async () => {
  const { unit, jcp } = await open({ anyPattern: true, playing: true });
  await jcp.stepsWrite(0, 0, 0, [note(50)], 3);
  unit.busy = 2;                                                    // a pattern switch waits for the bar line
  assert.deepEqual((await withPattern(jcp, 4, {}, p => jcp.stepsRead(0, 0, 1, p))).map(s => s.note), [50]);
  assert.equal(unit.sent(0x30).length, 3);
  unit.busy = 1000;
  await assert.rejects(withPattern(jcp, 4, { patience: 100 }, p => jcp.stepsRead(0, 0, 1, p)), /pattern 4 is busy/);
  unit.busy = 0;
  await assert.rejects(withPattern(jcp, 6, {}, p => jcp.stepsRead(0, 0, 1, p)), /pattern 6 has never been used/);
  unit.full = true;
  await assert.rejects(withPattern(jcp, 6, { write: true }, p => jcp.stepsWrite(0, 0, 0, [note(50)], p)), /pattern store is full: pattern 6 was not changed/);
  await assert.rejects(withPattern(jcp, 12, {}, () => 0), /pattern must be 1\.\.11/);
  assert.equal(await withPattern(jcp, undefined, {}, p => p === undefined ? 'live' : 'stored'), 'live');
});

test('without the capability: select, edit, select back when stopped; refused while playing', async () => {
  const { unit, jcp } = await open({ anyPattern: false });
  assert.ok(!jcp.can(CAP.ANY_PATTERN));
  await assert.rejects(jcp.stepsRead(0, 0, 8, 2), e => e.code === 'unsupported');
  assert.equal(unit.sent(0x30).length, 0);                         // nothing was sent that old firmware would refuse
  await jcp.stepsWrite(0, 0, 0, [note(48)]);                        // pattern 1 has a step
  // a write to a pattern never used: selected (the unit makes it a copy), emptied, written, and pattern 1 selected again
  assert.deepEqual(await withPattern(jcp, 3, { write: true }, p => jcp.stepsWrite(1, 0, 2, [note(62)], p)), ['ok']);
  assert.deepEqual(unit.sent(0x33).map(x => x[1]), [2, 0]);
  assert.equal(unit.active, 0);
  assert.deepEqual(unit.patterns[2].map(l => l.filter(r => r[0] & 1).length), [0, 1, 0, 0, 0, 0, 0]);
  assert.equal(unit.patterns[0][0][0][1], 48);
  // a read of a used pattern
  assert.deepEqual((await withPattern(jcp, 3, {}, p => jcp.stepsSparse([1], p)))[1].map(s => [s.i, s.note]), [[2, 62]]);
  assert.equal(unit.active, 0);
  // the playing pattern by its number needs no selecting
  unit.log.length = 0;
  await withPattern(jcp, 1, {}, p => jcp.stepsRead(0, 0, 1, p)); assert.equal(unit.sent(0x33).length, 0);
  // a read never makes a pattern
  await assert.rejects(withPattern(jcp, 5, {}, p => jcp.stepsRead(0, 0, 1, p)), /pattern 5 has never been used/);
  assert.equal(unit.patterns[4], null);
  // an error inside still selects the first pattern back
  await assert.rejects(withPattern(jcp, 3, {}, async () => { throw new Error('inside'); }), /inside/);
  assert.equal(unit.active, 0);
  // playing: selecting would change what is heard
  unit.playing = true; unit.log.length = 0;
  await assert.rejects(withPattern(jcp, 3, { write: true }, p => jcp.stepsWrite(1, 0, 2, [note(62)], p)), /reaches only the playing pattern's steps, and the transport is running/);
  assert.equal(unit.sent(0x33).length, 0); assert.equal(unit.sent(0x31).length, 0);
});

test('the agent layer: lanes of another pattern as text, written, and put back by undo', async () => {
  for (const anyPattern of [true, false]) {
    const unit = fakeUnit({ anyPattern }), u = new Unit(unit.transport); await u.start('test');
    await u.writeSteps(1, undefined, '1:C3');
    const before = await u.before({ kind: 'lane', track: 2, pattern: 4 });
    assert.equal(before.pattern, 3); assert.ok(before.steps.every(s => !s.on));
    assert.deepEqual(await u.writeSteps(2, undefined, '1:A2 5:E3+3+7', { pattern: 4 }), { written: 2, refused: 0 });
    assert.deepEqual(await u.stepsAll(4), ['T2: 1:A2 5:E3+3+7']);
    assert.deepEqual(await u.stepsAll(), ['T1: 1:C3']);            // the playing pattern is as it was
    assert.deepEqual(await u.stepsAll(7), []);                     // never used: no steps, and not made by reading
    assert.equal(unit.patterns[6], null);
    const add = await u.writeSteps(2, undefined, '5:G3 9:C4', { pattern: 4, clear: false });
    assert.deepEqual(add.replaced, [5]);
    assert.deepEqual(await u.stepsAll(4), ['T2: 1:A2 5:G3 9:C4']);
    assert.match(await u.revert(before), /track 2 of pattern 4 put back \(0 steps\)/);
    assert.deepEqual(await u.stepsAll(4), []);
    assert.equal(unit.active, 0);
  }
});
