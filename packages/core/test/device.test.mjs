// SPDX-License-Identifier: GPL-3.0-only
// Reading a unit, against a stand-in that answers with the frames a unit sends.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCodecs, Device, DeviceError, SimulatedUnit } from '../src/node.js';
import { pack7, unpack7, encodeFrame, decodeFrame } from '../src/frame.js';

const codecs = await loadCodecs();
const changed = codecs.sessions.defaults();
changed.global.bpm = 133; changed.tracks[2].amp_release = 77;
const session = codecs.sessions.encode(changed);
const project = { name: 'TEST SONG', payload: Uint8Array.from({ length: 1000 }, (_, i) => i * 7 & 255) };
const unit = options => new Device(new SimulatedUnit({ session, projects: { 4: project }, ...options }), { timeout: 60 });

test('7-bit packing and frames round-trip', () => {
  const bytes = Array.from({ length: 300 }, (_, i) => i * 31 & 255);
  assert.deepEqual(unpack7(pack7(bytes)).slice(0, bytes.length), bytes);
  assert.ok(pack7(bytes).every(b => b < 128));
  assert.deepEqual(decodeFrame(encodeFrame(0x63, [1, 2, 3])), { cmd: 0x63, body: [1, 2, 3] });
  const damaged = encodeFrame(0x63, [1, 2, 3]); damaged[8] ^= 1;
  assert.equal(decodeFrame(damaged), null);
});

test('identity names the product and the build', async () => {
  assert.deepEqual(await unit().identity(), { identity: 'FM-1_9673124', product: 'fm1', build: 9673124 });
  assert.equal((await unit({ identity: 'SMK-37 Pro_9653211' }).identity()).product, 'smk37');
  await assert.rejects(unit({ identity: 'SOMETHING ELSE' }).identity(), DeviceError);
});

test('the session read gives every byte, and the settings decode', async () => {
  const bytes = await unit().readSession();
  assert.deepEqual(bytes, session);
  const s = codecs.sessions.decode(bytes);
  assert.equal(s.global.bpm, 133);
  assert.equal(s.tracks[2].amp_release, 77);
});

test('a lost frame is asked for again', async () => {
  const sim = new SimulatedUnit({ session, dropEvery: 5 });
  assert.deepEqual(await new Device(sim, { timeout: 40 }).readSession(), session);
  assert.ok(sim.requests > 112);                          // 112 chunks plus the repeats
});

test('a unit that never answers gives a timeout, not a hang', async () => {
  const silent = { send() {}, onMessage() {}, close() {} };
  await assert.rejects(new Device(silent, { timeout: 20, attempts: 2 }).identity(), e => e.code === 'timeout');
});

test('saved projects: the list, one project with its digest checked, an empty slot', async () => {
  const device = unit();
  const slots = await device.listProjects();
  assert.equal(slots.length, 12);
  assert.deepEqual(slots[4], { slot: 4, status: 'present', name: 'TEST SONG' });
  assert.equal(slots[0].status, 'empty');
  const read = await device.readProject(4);
  assert.equal(read.name, 'TEST SONG');
  assert.deepEqual(read.payload, project.payload);
  await assert.rejects(device.readProject(0), e => e.code === 'export');
  await assert.rejects(device.readProject(12), RangeError);
});

test('a busy unit is asked again, and one that stays busy is explained', async () => {
  const brief = new Device(new SimulatedUnit({ session, projects: { 4: project }, busy: 2 }), { timeout: 60, busyWait: 3000 });
  assert.equal((await brief.listProjects()).length, 12);
  const stuck = sim => new Device(new SimulatedUnit({ session, projects: { 4: project }, busy: Infinity, ...sim }), { timeout: 60, busyWait: 600 });
  await assert.rejects(stuck({}).listProjects(), e => e.code === 'busy' && /an effect is still ringing/.test(e.message));
  await assert.rejects(stuck({ activity: { playing: true } }).listProjects(), /the sequencer is playing/);
  await assert.rejects(stuck({ activity: { soundRinging: true } }).readProject(4), /a sound is still ringing/);
});
