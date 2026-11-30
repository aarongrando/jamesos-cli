// SPDX-License-Identifier: GPL-3.0-only
// The save lock: JAMESOS_NO_SAVE in the shell, and `jamesos serve --no-save` on the bridge. Stand-in units only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCodecs, Jcp, encodeJcp, decodeJcp, JCP_ID_BEFORE } from '@jamesos/core';
import { openBridge } from '../../core/src/transports/bridge.js';
import { prepareAgentCommand } from '../src/agent-commands.js';
import { startBridge } from '../src/serve.js';
import { flashRefusal } from '../src/no-save.js';
import { fakeUnit } from '../../core/test/fake-unit.mjs';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const codecs = await loadCodecs();
const file = join(mkdtempSync(join(tmpdir(), 'jamesos-')), 'session.bin');
writeFileSync(file, codecs.sessions.encode(codecs.sessions.defaults()));
const run = (env, ...args) => execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, JAMESOS_NO_SAVE: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
const REFUSED = /project save is switched off in this shell \(JAMESOS_NO_SAVE\); nothing was written/;
const cmd = (...words) => { const a = { _: [] }; for (let i = 0; i < words.length; ++i) { const w = words[i]; if (w.startsWith('--')) { const k = w.slice(2); if (['yes', 'replace-used'].includes(k)) a[k] = true; else a[k] = words[++i]; } else a._.push(w); } return a; };

test('JAMESOS_NO_SAVE refuses project save and load before any unit is opened', () => {
  // --device sim: never touches hardware, so even a failure of the lock could not reach an instrument
  for (const args of [['project', 'save', '3', '--yes'], ['project', 'load', '3', '--yes'], ['project', 'save', '3'], ['project', 'save', '3', '--yes', '--replace-used', '--name', 'X']])
    assert.throws(() => run({ JAMESOS_NO_SAVE: '1' }, ...args, '--device', `sim:${file}`), REFUSED);
  assert.throws(() => run({ JAMESOS_NO_SAVE: '1' }, 'project', 'save', '3', '--yes', '--device', `sim:${file}`), /project save is switched off/);
});

test('the lock is only on when the variable is set; reading projects is not affected', () => {
  assert.throws(() => run({ JAMESOS_NO_SAVE: '0' }, 'project', 'save', '3', '--device', `sim:${file}`), /writes the unit's flash.*add --yes/);
  assert.throws(() => run({}, 'project', 'load', '3', '--device', `sim:${file}`), /writes the unit's flash.*add --yes/);
  assert.equal(JSON.parse(run({ JAMESOS_NO_SAVE: '1' }, 'project', 'list', '--device', `sim:${file}`)).slots.length, 12);
});

test('prepareAgentCommand refuses save and load when the variable is set, and only then', () => {
  const before = process.env.JAMESOS_NO_SAVE;
  try {
    process.env.JAMESOS_NO_SAVE = '1';
    for (const sub of ['save', 'load']) assert.throws(() => prepareAgentCommand(cmd('project', sub, '2', '--yes')), REFUSED);
    delete process.env.JAMESOS_NO_SAVE;
    assert.equal(typeof prepareAgentCommand(cmd('project', 'save', '2', '--yes')).run, 'function');
    assert.equal(typeof prepareAgentCommand(cmd('project', 'load', '2', '--yes')).run, 'function');
  } finally { if (before === undefined) delete process.env.JAMESOS_NO_SAVE; else process.env.JAMESOS_NO_SAVE = before; }
});

const post = (bridge, path, body) => fetch(`http://127.0.0.1:${bridge.port}${path}`, { method: 'POST', body });
const withBridge = async (noSave, body) => {
  const unit = fakeUnit(), bridge = await startBridge(unit.transport, 'test unit', 0, { noSave });
  try { await body(unit, bridge); } finally { bridge.close(); }
};
const save = (slot = 2, id) => encodeJcp(0x52, [slot, 0x41], 7, 0, id), load = (slot = 2) => encodeJcp(0x51, [slot], 8);

test('serve --no-save answers a project save or load with NOT_ALLOWED and sends nothing to the unit', () => withBridge(true, async (unit, bridge) => {
  for (const [path, frame, cmd] of [['/jcp', save(), 0x52], ['/jcp', load(), 0x51], ['/sysex', save(3), 0x52], ['/sysex', load(3), 0x51], ['/jcp', save(1, JCP_ID_BEFORE), 0x52]]) {
    const res = await post(bridge, path, frame);
    assert.equal(res.status, 200);
    const reply = decodeJcp(new Uint8Array(await res.arrayBuffer()));
    assert.equal(reply.kind, 1); assert.equal(reply.cmd, cmd); assert.equal(reply.seq, frame[0] ? decodeJcp(frame).seq : 0);
    assert.equal(reply.body[0], 8);                                              // NOT_ALLOWED
    assert.match(String.fromCharCode(...reply.body.slice(2, -1)), /switched off on this bridge \(--no-save\); nothing was written/);
  }
  assert.equal(unit.sent(0x51).length + unit.sent(0x52).length, 0);
}));

test('serve --no-save refuses raw sends and frames that cannot be read, and still passes everything else', () => withBridge(true, async (unit, bridge) => {
  const broken = save().slice(); broken[6] ^= 1;                                  // JCP header, wrong checksum: refused, not guessed at
  const note = [0x90, 60, 100];
  for (const [path, body] of [['/send', save()], ['/send', load()], ['/send', Uint8Array.from([...note, ...save()])], ['/send', Uint8Array.from([...save(), ...load()])], ['/jcp', broken], ['/sysex', broken], ['/sysex', save().slice(0, -1)]]) {
    const res = await post(bridge, path, body);
    assert.equal(res.status, path === '/send' || body === broken || body.length === save().length - 1 ? 403 : 200, path);
    if (res.status === 403) assert.match(await res.text(), /--no-save/);
  }
  assert.equal(unit.sent(0x51).length + unit.sent(0x52).length, 0);
  const ok = await post(bridge, '/jcp', encodeJcp(0x41, [], 9));                  // a state read is passed on and answered by the unit
  assert.equal(ok.status, 200); assert.equal(decodeJcp(new Uint8Array(await ok.arrayBuffer())).body[0], 0);
  assert.equal((await post(bridge, '/midi', Uint8Array.from(note))).status, 204);
  assert.equal(unit.sent(0x41).length, 1);
}));

test('a program using the bridge gets the refusal as an error; without --no-save the frame reaches the unit', async () => {
  await withBridge(true, async (unit, bridge) => {
    const jcp = new Jcp(openBridge(`http://127.0.0.1:${bridge.port}`));
    await assert.rejects(jcp.projectSave(0, 'DAWN'), /the unit refused: .*--no-save.*nothing was written/);
    await assert.rejects(jcp.projectLoad(1), /--no-save/);
    assert.equal(unit.sent(0x52).length + unit.sent(0x51).length, 0);
    jcp.close();
  });
  await withBridge(false, async (unit, bridge) => {
    const res = await post(bridge, '/jcp', save());
    assert.equal(res.status, 200);
    assert.equal(unit.sent(0x52).length, 1);
  });
});

test('flashRefusal looks inside concatenated SysEx and ignores other manufacturers', () => {
  assert.equal(flashRefusal(encodeJcp(0x41, [], 1)), null);
  assert.equal(flashRefusal(Uint8Array.from([0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7])), null);
  assert.equal(flashRefusal(Uint8Array.from([...encodeJcp(0x41, [], 1), ...save()])).frame.cmd, 0x52);
  assert.equal(flashRefusal(save().slice(0, -1)).frame, null);
});
