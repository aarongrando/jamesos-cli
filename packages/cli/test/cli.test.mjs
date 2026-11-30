// SPDX-License-Identifier: GPL-3.0-only
// The command-line tool against a stand-in unit; no hardware and no MIDI package needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCodecs } from '@jamesos/core';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (...args) => execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
const codecs = await loadCodecs();
const session = codecs.sessions.defaults();
session.global.bpm = 97; session.tracks[0].timbre = 5;
const file = join(mkdtempSync(join(tmpdir(), 'jamesos-')), 'session.bin');
writeFileSync(file, codecs.sessions.encode(session));

test('help lists the commands', () => {
  const help = run('--help');
  for (const word of ['devices', 'state', 'project list', 'project read', 'decode', 'steps write', 'knob set', 'sound load', 'poly on|off', 'transport start|stop']) assert.ok(help.includes(word));
});

test('state reads a unit and prints its settings by name', () => {
  const out = JSON.parse(run('state', '--device', `sim:${file}`));
  assert.equal(out.unit.identity, 'FM-1_9673124');
  assert.equal(out.settings.global.bpm, 97);
  assert.equal(out.settings.tracks[0].timbre, 5);
  assert.equal(out.settings.tracks.length, 4);
  assert.equal(out.settings.pattern, undefined);
});

test('decode reads a session file', () => {
  assert.equal(JSON.parse(run('decode', file)).global.bpm, 97);
});

test('project list shows twelve slots, numbered from 1', () => {
  const out = JSON.parse(run('project', 'list', '--device', `sim:${file}`));
  assert.equal(out.slots.length, 12);
  assert.equal(out.slots[0].slot, 1);
});

test('mistakes give a message and a failing exit code', () => {
  assert.throws(() => run('nonsense', '--device', `sim:${file}`), /unknown command/);
  assert.throws(() => run('project', 'read', '13', '--device', `sim:${file}`), /slot from 1 to 12/);
});

test('invalid edit arguments fail before MIDI is opened', () => {
  assert.throws(() => run('steps', 'write', '--track', '5', '--in', '/missing'), /--track must/);
  assert.throws(() => run('steps', 'read', '--track'), /--track requires a value/);
  assert.throws(() => run('steps', 'read', '--track', '3', '--bogus'), /unknown option/);
});
