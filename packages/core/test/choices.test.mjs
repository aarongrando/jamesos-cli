// SPDX-License-Identifier: GPL-3.0-only
// Unit.set reads a choice knob's range from the unit before writing it. Firmware lines and products differ in how
// many choices CLOCK SOURCE has, and the unit clamps a value past the end: SEND (3) written to a unit with
// OFF | USB/MIDI would become USB/MIDI, following the other gear instead of leading it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Unit } from '../src/node.js';
import { fakeUnit } from './fake-unit.mjs';

const CLOCK = '0.0.3.2.2', TEMPO = '0.0.3.2.0';
const open = async clockHigh => { const unit = fakeUnit({ clockHigh }), u = new Unit(unit.transport); await u.start('test'); unit.log.length = 0; return { unit, u }; };
const writes = unit => unit.sent(0x71).length + unit.sent(0x76).length;

test('an FM-1 on the later line (CLOCK SOURCE 0..3): every choice is written as itself', async () => {
  const { unit, u } = await open(3);
  assert.deepEqual(await u.set({ 'global.clock_source': 'SEND' }), { 'global.clock_source': 'SEND (3)' });
  assert.equal(unit.sent(0x70).length, 1, 'the knob is read once before the write');
  assert.equal((await u.set({ 'global.clock_source': 'clock' }))['global.clock_source'], 'CLOCK (1)');
  assert.equal((await u.set({ 'global.clock_source': 2 }))['global.clock_source'], 'CLK/PLAY (2)');
  await assert.rejects(u.set({ 'global.clock_source': 'USB/MIDI' }), /choices: OFF, CLOCK, CLK\/PLAY, SEND$/);
});

test('a 1.0 unit (OFF | USB/MIDI): the later choices are refused and nothing is written; USB/MIDI and 1 are taken', async () => {
  const { unit, u } = await open(1);
  for (const v of ['SEND', 'CLOCK', 'CLK/PLAY'])
    await assert.rejects(u.set({ 'global.clock_source': v }), /choices: OFF, USB\/MIDI on this unit \(CLOCK, CLK\/PLAY, SEND are on other firmware\)/);
  await assert.rejects(u.set({ 'global.clock_source': 3 }), /takes 0\.\.1, not 3/);
  assert.equal(writes(unit), 0);
  assert.equal(unit.knob(CLOCK).value, 0);
  assert.equal((await u.set({ 'global.clock_source': 'usb/midi' }))['global.clock_source'], 'USB/MIDI (1)');
  assert.equal((await u.set({ 'global.clock_source': 'OFF' }))['global.clock_source'], 'OFF (0)');
  assert.equal((await u.set({ 'global.clock_source': 1 }))['global.clock_source'], 'USB/MIDI (1)');
  assert.equal((await u.set({ 'global.clock_source': 'USB/MIDI' }, 4))['global.clock_source'], 'USB/MIDI (1)', 'the same from the drum track');
});

test('an SMK-37 Pro on the later line (no SEND): SEND is refused, CLK/PLAY is written', async () => {
  const { unit, u } = await open(2);
  await assert.rejects(u.set({ 'global.clock_source': 'SEND' }), /choices: OFF, CLOCK, CLK\/PLAY on this unit \(SEND is on other firmware\)/);
  assert.equal(writes(unit), 0);
  assert.equal((await u.set({ 'global.clock_source': 'CLK/PLAY' }))['global.clock_source'], 'CLK/PLAY (2)');
});

test('a range the names do not know: numbers in the unit\'s range only', async () => {
  const { unit, u } = await open(5);
  await assert.rejects(u.set({ 'global.clock_source': 'SEND' }), /is CLOCK SOURCE 0\.\.5 \(now "OFF", 0\), not the OFF \| CLOCK \| CLK\/PLAY \| SEND the names know: give a number from 0 to 5/);
  await assert.rejects(u.set({ 'global.clock_source': 6 }), /takes 0\.\.5, not 6/);
  assert.equal(writes(unit), 0);
  assert.equal((await u.set({ 'global.clock_source': 5 }))['global.clock_source'], 'MODE 5 (5)');
});

test('one refused choice stops the whole set before anything is written; a number knob is not read first', async () => {
  const { unit, u } = await open(1);
  await assert.rejects(u.set({ 'global.tempo': 100, 'global.clock_source': 'SEND' }), /USB\/MIDI on this unit/);
  assert.equal(writes(unit), 0);
  assert.equal(unit.knob(TEMPO).value, 120);
  unit.log.length = 0;
  assert.equal((await u.set({ 'global.tempo': 100 }))['global.tempo'], '100 (100)');
  assert.equal(unit.sent(0x70).length, 0);
});
