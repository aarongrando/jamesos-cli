// SPDX-License-Identifier: GPL-3.0-only
// global.monitor and global.usb_audio are found by the label of the knob the unit has. JamesOS 1.0 has MONITOR on
// TEMPO knob 4 and no USB AUDIO; later firmware moved MONITOR to GLOBAL / FILTER knob 4 and put USB AUDIO on TEMPO
// knob 4. A fixed address would turn the monitor on when USB AUDIO = FULL is asked of a 1.0 unit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Unit, NOT_ON_UNIT } from '../src/node.js';
import { fakeUnit } from './fake-unit.mjs';

const TEMPO4 = '0.0.3.2.3', FILTER4 = '0.0.3.1.3';
const open = async line => { const unit = fakeUnit({ line, clockHigh: line === '1.0' ? 1 : 3 }), u = new Unit(unit.transport); await u.start('test'); unit.log.length = 0; return { unit, u }; };
const writes = unit => unit.sent(0x71).length + unit.sent(0x76).length;
const LOAD = 'AVG 17% MAX 37% OVR 0';

test('later firmware: USB AUDIO on TEMPO knob 4, MONITOR on GLOBAL / FILTER knob 4, each written where it is', async () => {
  const { unit, u } = await open('1.1');
  assert.deepEqual(await u.set({ 'global.usb_audio': 'FULL' }), { 'global.usb_audio': 'FULL (1)' });
  assert.equal(unit.knob(TEMPO4).value, 1);
  assert.equal(unit.knob(FILTER4).value, 0, 'the monitor is not touched');
  assert.deepEqual(await u.set({ 'global.monitor': 'on' }), { 'global.monitor': `${LOAD} (1)` });
  assert.equal(unit.knob(FILTER4).value, 1);
  assert.equal(unit.knob(TEMPO4).value, 1, 'USB AUDIO is not touched');
  assert.deepEqual(await u.get(['global.monitor', 'global.usb_audio']), { 'global.monitor': `${LOAD} (1)`, 'global.usb_audio': 'FULL (1)' });
  assert.equal((await u.set({ 'global.usb_audio': 0, 'global.monitor': 'OFF' }))['global.monitor'], 'OFF (0)');
  assert.deepEqual([unit.knob(TEMPO4).value, unit.knob(FILTER4).value], [0, 0]);
});

test('JamesOS 1.0: MONITOR on TEMPO knob 4; USB AUDIO is refused and nothing is written', async () => {
  const { unit, u } = await open('1.0');
  await assert.rejects(u.set({ 'global.usb_audio': 'FULL' }), e => e.code === NOT_ON_UNIT && /^"global\.usb_audio" \(USB AUDIO\) is not on this unit's firmware: TEMPO knob 4 is MONITOR$/.test(e.message));
  await assert.rejects(u.set({ 'global.tempo': 100, 'global.usb_audio': 0 }), /not on this unit's firmware/);
  assert.equal(writes(unit), 0);
  assert.equal(unit.knob(TEMPO4).value, 0, 'the monitor stays off');
  await assert.rejects(u.get(['global.usb_audio']), /not on this unit's firmware/);
  assert.equal((await u.set({ 'global.monitor': 'ON' }))['global.monitor'], `${LOAD} (1)`);
  assert.equal(unit.knob(TEMPO4).value, 1);
  assert.equal((await u.get(['global.monitor']))['global.monitor'], `${LOAD} (1)`);
});

test('a unit with neither: both names are refused, saying what each place holds', async () => {
  const unit = fakeUnit({ line: '1.0', clockHigh: 1 }), u = new Unit(unit.transport); await u.start('test');
  unit.knob(TEMPO4).label = '';
  await assert.rejects(u.get(['global.monitor']), e => e.code === NOT_ON_UNIT && e.message === `"global.monitor" (MONITOR) is not on this unit's firmware: TEMPO knob 4 is empty; GLOBAL / FILTER knob 4 is empty`);
});

test('undo puts back the knob that was found: before() reads MONITOR where the unit has it', async () => {
  for (const line of ['1.0', '1.1']) {
    const { unit, u } = await open(line), at = line === '1.0' ? TEMPO4 : FILTER4;
    const entry = await u.before({ kind: 'settings', names: ['global.monitor'] });
    assert.deepEqual(entry.items, [[...at.split('.').map(Number), 0]], line);
    await u.set({ 'global.monitor': 'ON' }); assert.equal(unit.knob(at).value, 1, line);
    await u.revert(entry); assert.equal(unit.knob(at).value, 0, line);
    if (line === '1.1') assert.equal(unit.knob(TEMPO4).value, 0, 'USB AUDIO untouched');
  }
});

test('the knob items of a snapshot leave out the names found by label (a snapshot keeps those by name)', () => {
  const u = new Unit(fakeUnit().transport), raw = u.globalAddresses().map(a => a.join('.'));
  assert.ok(!raw.includes(TEMPO4) && !raw.includes(FILTER4));
  assert.ok(raw.includes('0.0.3.2.2'), 'CLOCK SOURCE is still there');
});
