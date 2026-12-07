// SPDX-License-Identifier: GPL-3.0-only
// jamesos silence, and what project list and project read say when the unit refuses because something sounds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadCodecs, Unit, Device, SimulatedUnit } from '@jamesos/core';
import { prepareAgentCommand, storeBusyHelp, AGENT_HELP } from '../src/agent-commands.js';
import { fakeUnit } from '../../core/test/fake-unit.mjs';

const cmd = (...words) => { const a = { _: [] }; for (const w of words) { if (w.startsWith('--')) a[w.slice(2)] = true; else a._.push(w); } return a; };
const unitOf = async options => { const unit = fakeUnit(options), u = new Unit(unit.transport); await u.start('test'); unit.log.length = 0; return { unit, u }; };

test('silence ends the sound, as text and as JSON, and is not a change undo records', async () => {
  const { unit, u } = await unitOf();
  const prepared = prepareAgentCommand(cmd('silence'));
  assert.equal(prepared.change, undefined);                         // like stop: nothing for undo to put back
  assert.equal(prepared.offline, undefined);
  assert.match(await prepared.run(u), /^silent/);
  assert.equal(unit.sounding, false);
  assert.deepEqual(unit.log, [[0x53]]);
  assert.deepEqual(await prepareAgentCommand(cmd('silence', '--json')).run(u), { silent: true });
  assert.throws(() => prepareAgentCommand(cmd('silence', 'now')), /usage: jamesos silence/);
});

test('silence while the sequencer plays names stop, and does not stop it', async () => {
  const { unit, u } = await unitOf({ playing: true });
  await assert.rejects(prepareAgentCommand(cmd('silence')).run(u), /sequencer is playing.*jamesos stop first, then jamesos silence/);
  assert.equal(unit.sent(0x40).length, 0);
  assert.equal(unit.playing, true); assert.equal(unit.sounding, true);
  await prepareAgentCommand(cmd('stop')).run(u);
  await prepareAgentCommand(cmd('silence')).run(u);
  assert.equal(unit.sounding, false);
});

test('silence on firmware without the command says the firmware is too old', async () => {
  const { unit, u } = await unitOf({ silence: false });
  await assert.rejects(prepareAgentCommand(cmd('silence')).run(u), /firmware is too old/);
  assert.equal(unit.sent(0x53).length, 0);
});

test('the help lists silence', () => {
  assert.match(AGENT_HELP, /jamesos silence/);
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const help = execFileSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.match(help, /jamesos silence/);
  assert.match(help, /project list .*\n.*jamesos silence/);
});

test('project list and project read refused because something sounds: plain words and the remedy', async () => {
  const codecs = await loadCodecs(), session = codecs.sessions.encode(codecs.sessions.defaults());
  const stuck = sim => new Device(new SimulatedUnit({ session, busy: Infinity, ...sim }), { timeout: 60, busyWait: 300 });
  const listed = await stuck({ activity: { soundRinging: true } }).listProjects().catch(storeBusyHelp);
  assert.equal(listed.code, 'busy');
  assert.match(listed.message, /will not list its saved projects: a sound is still ringing\. The unit reads its saved projects only while nothing sounds\. Nothing was changed\..*jamesos stop if the sequencer is playing, then jamesos silence/);
  const read = await stuck({}).readProject(4).catch(storeBusyHelp);
  assert.match(read.message, /will not read a saved project: an effect is still ringing.*jamesos silence/);
  assert.doesNotMatch(read.message, /let it fall silent/);
  // any other error is left as it is
  const other = new Error('no answer'); other.code = 'timeout';
  assert.equal(storeBusyHelp(other), other);
});
