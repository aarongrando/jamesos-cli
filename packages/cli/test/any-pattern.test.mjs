// SPDX-License-Identifier: GPL-3.0-only
// --pattern N on lane read, lane write, steps read, steps write and summary.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Unit, openUnit, CAP } from '@jamesos/core';
import { prepareAgentCommand } from '../src/agent-commands.js';
import { prepareJcpCommand } from '../src/jcp-commands.js';
import { fakeUnit } from '../../core/test/fake-unit.mjs';

const cmd = (...words) => { const a = { _: [] }; for (let i = 0; i < words.length; ++i) { const w = words[i]; if (w.startsWith('--')) { const k = w.slice(2); if (['json', 'add', 'yes', 'if-empty'].includes(k)) a[k] = true; else a[k] = words[++i]; } else a._.push(w); } return a; };

test('--pattern is checked before a unit is opened', () => {
  assert.throws(() => prepareAgentCommand(cmd('lane', 'read', '--pattern', '12')), /--pattern/);
  assert.throws(() => prepareAgentCommand(cmd('lane', 'write', '--track', '1', '1:C3', '--pattern', '0')), /--pattern/);
  assert.throws(() => prepareAgentCommand(cmd('set', 'filter.cutoff=40', '--pattern', '2')), /--pattern is for lane read, lane write, steps read, steps write and summary/);
  assert.throws(() => prepareAgentCommand(cmd('pattern', '2', '--pattern', '2')), /--pattern is for/);
  assert.throws(() => prepareJcpCommand(cmd('steps', 'read', '--track', '1', '--pattern', 'x')), /--pattern must be an integer from 1 to 11/);
  assert.throws(() => prepareJcpCommand(cmd('knob', 'get', '--track', '1', '--pattern', '2')), /--pattern is not supported by knob/);
  const write = prepareAgentCommand(cmd('lane', 'write', '--track', '2', '1:C3', '--pattern', '4'));
  assert.deepEqual(write.change, { kind: 'lane', track: 2, lane: undefined, pattern: 4 });
  assert.match(write.label, /pattern 4/);
});

for (const anyPattern of [true, false]) test(`lane and steps commands on another pattern (${anyPattern ? 'firmware with the capability' : 'older firmware, stopped'})`, async () => {
  const unit = fakeUnit({ anyPattern }), u = new Unit(unit.transport); await u.start('test');
  const run = (...words) => prepareAgentCommand(cmd(...words)).run(u);
  assert.match(await run('lane', 'write', '--track', '1', '1:C3 5:E3'), /2 steps written/);
  assert.match(await run('lane', 'write', '--track', '1', '1:A2/110/2 9:E3+3+7~50%', '--pattern', '3'), /2 steps written/);
  assert.match(await run('lane', 'write', '--track', '4', '--lane', '2', '5:x 13:x!', '--pattern', '3'), /2 steps written/);
  assert.match(await run('lane', 'write', '--track', '4', '--lane', '2', '13:x/40', '--add', '--pattern', '3'), /1 step written \(replaced what was on step 13/);
  assert.equal(await run('lane', 'read', '--pattern', '3'), 'T1: 1:A2/110/2 9:E3+3+7~50%\nD2: 5:x 13:x/40');
  assert.equal(await run('lane', 'read', '--track', '4', '--lane', '2', '--pattern', '3'), 'D2: 5:x 13:x/40');
  assert.equal(await run('lane', 'read'), 'T1: 1:C3 5:E3');
  assert.equal(await run('lane', 'read', '--pattern', '1'), 'T1: 1:C3 5:E3');
  assert.equal(await run('lane', 'read', '--pattern', '9'), '(no steps on)');
  assert.equal(unit.active, 0); assert.equal(unit.patterns[8], null);
  if (anyPattern) assert.equal(unit.sent(0x33).length, 0);        // nothing was ever selected
  // steps read / steps write (the low-level commands)
  const read = await prepareJcpCommand(cmd('steps', 'read', '--track', '1', '--count', '2', '--pattern', '3'))(u.jcp);
  assert.equal(read.pattern, 3); assert.deepEqual(read.steps.map(s => s.on && s.note), [45, false]);
  const file = join(mkdtempSync(join(tmpdir(), 'jamesos-')), 'steps.json');
  writeFileSync(file, JSON.stringify([{ on: true, note: 64, velocity: 90, length: 16 }]));
  const wrote = await prepareJcpCommand(cmd('steps', 'write', '--track', '2', '--first', '3', '--in', file, '--pattern', '5', '--if-empty'))(u.jcp);
  assert.equal(wrote.pattern, 5); assert.equal(wrote.verified, true);
  assert.equal(await run('lane', 'read', '--pattern', '5'), 'T2: 3:E4/90');
  await assert.rejects(prepareJcpCommand(cmd('steps', 'write', '--track', '2', '--first', '3', '--in', file, '--pattern', '5', '--if-empty'))(u.jcp), /target steps are occupied/);
  assert.equal(unit.active, 0);
});

test('older firmware while playing: a clear refusal, nothing selected', async () => {
  const unit = fakeUnit({ anyPattern: false, playing: true }), u = new Unit(unit.transport); await u.start('test');
  await u.jcp.patternSelect(2); await u.jcp.patternSelect(0); unit.log.length = 0;      // pattern 3 exists
  await assert.rejects(prepareAgentCommand(cmd('lane', 'write', '--track', '1', '1:C3', '--pattern', '3')).run(u), /reaches only the playing pattern's steps, and the transport is running: stop it first, or select the pattern \(jamesos pattern 3\)/);
  await assert.rejects(prepareAgentCommand(cmd('lane', 'read', '--pattern', '3')).run(u), /transport is running/);
  assert.equal(unit.sent(0x33).length, 0); assert.equal(unit.sent(0x31).length, 0);
});

// The firmware itself as WebAssembly (JamesOS: web/emu/build.sh), when JAMESOS_WASM names a build with the capability.
const WASM = process.env.JAMESOS_WASM ?? '';
test('against the firmware: another pattern is written while the first plays', { skip: !existsSync(WASM) && 'no WebAssembly build of the firmware with capability 0x1000000' }, async t => {
  const u = await openUnit(`emu:${WASM}`, 'test');
  if (!u.jcp.can(CAP.ANY_PATTERN)) { t.skip('this build does not have the capability'); return; }
  const run = (...words) => prepareAgentCommand(cmd(...words)).run(u);
  assert.match(await run('lane', 'write', '--track', '1', '1:C3 5:E3 9:G3 13:C4'), /4 steps written/);
  await run('play');
  assert.match(await run('lane', 'write', '--track', '1', '1:A2/110/2 9:E3+3+7~50%', '--pattern', '3'), /2 steps written/);
  assert.match(await run('lane', 'write', '--track', '4', '--lane', '2', '5:x 13:x! 16:x/40~FILL', '--pattern', '3'), /3 steps written/);
  assert.equal(await run('lane', 'read', '--pattern', '3'), 'T1: 1:A2/110/2 9:E3+3+7~50%\nD2: 5:x 13:x! 16:x/40~FILL');
  assert.equal(await run('lane', 'read'), 'T1: 1:C3 5:E3 9:G3 13:C4');
  assert.equal(await run('lane', 'read', '--pattern', '6'), '(no steps on)');
  assert.match(await run('status'), /^playing .* pattern 1 /);
  const info = await u.jcp.patternInfo(2);
  assert.equal(info.used, 0b101); assert.deepEqual(info.about.lengths, [16, 16, 16, 16]); assert.ok(info.about.store.bytes > 0 && info.about.store.bytes <= info.about.store.limit);
  assert.match(await run('summary', '--pattern', '3'), /steps of pattern 3 \(not the active one; track lengths 16\/16\/16\/16\):\n  T1: 1:A2\/110\/2 9:E3\+3\+7~50%/);
  await run('stop');
});
