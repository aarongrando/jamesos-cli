// SPDX-License-Identifier: GPL-3.0-only
// SILENCE (0x53, capability 0x4000000): what is sent, what each refusal becomes, and firmware without the command.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Jcp, JcpError, CAP, Unit } from '../src/node.js';
import { fakeUnit } from './fake-unit.mjs';

const open = async options => { const unit = fakeUnit(options), jcp = new Jcp(unit.transport); await jcp.hello('test'); unit.log.length = 0; return { unit, jcp }; };

test('silence sends command 0x53 with an empty body and ends the sound', async () => {
  const { unit, jcp } = await open();
  assert.equal(CAP.SILENCE, 0x4000000);
  assert.ok(jcp.can(CAP.SILENCE));
  assert.equal(unit.sounding, true);
  assert.equal(await jcp.silence(), undefined);
  assert.deepEqual(unit.log, [[0x53]]);
  assert.equal(unit.sounding, false);
  await jcp.silence();                                              // repeating it is safe
  assert.equal(unit.sent(0x53).length, 2);
});

test('silence is refused while the transport runs or a hand is on the unit, and nothing is cut', async () => {
  const { unit, jcp } = await open({ playing: true });
  await assert.rejects(jcp.silence(), e => e instanceof JcpError && e.code === 'player active' && /sequencer is playing.*stop it first/.test(e.message));
  assert.equal(unit.sounding, true);
  unit.playing = false; unit.handsOn = true;
  await assert.rejects(jcp.silence(), e => e.code === 'busy' && /a step is held or the SAVE menu is open/.test(e.message));
  assert.equal(unit.sounding, true);
  unit.handsOn = false;
  await jcp.silence();
  assert.equal(unit.sounding, false);
});

test('firmware without the capability: a clear error, and nothing is sent', async () => {
  const { unit, jcp } = await open({ silence: false });
  assert.ok(!jcp.can(CAP.SILENCE));
  await assert.rejects(jcp.silence(), e => e.code === 'unsupported' && /firmware is too old/.test(e.message));
  assert.equal(unit.log.length, 0);
  assert.equal(unit.sounding, true);
});

test('the agent layer: Unit.silence', async () => {
  const unit = fakeUnit(), u = new Unit(unit.transport); await u.start('test');
  await u.silence();
  assert.equal(unit.sounding, false);
  const old = fakeUnit({ silence: false }), o = new Unit(old.transport); await o.start('test');
  await assert.rejects(o.silence(), /firmware is too old/);
  assert.equal(old.sent(0x53).length, 0);
});
