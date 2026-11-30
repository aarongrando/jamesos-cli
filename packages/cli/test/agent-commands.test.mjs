// The musical commands: argument checks before MIDI opens, song notation both ways, and a session against the
// firmware as WebAssembly (JAMESOS_WASM, or the usual worktree path) in which every command sees the last one's work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { parseSong, songText, openUnit, knobValue, filterAlias, Unit } from '@jamesos/core';
import { prepareAgentCommand } from '../src/agent-commands.js';

const cmd = (...words) => { const a = { _: [] }; for (let i = 0; i < words.length; ++i) { const w = words[i]; if (w.startsWith('--')) { const k = w.slice(2); if (['json', 'add', 'yes', 'replace-used', 'loop-at-end', 'pattern-mode', 'list'].includes(k)) a[k] = true; else a[k] = words[++i]; } else a._.push(w); } return a; };

test('a save over a slot the firmware cannot read needs --replace-used', async () => {
  const calls = [], unit = refuse => ({ projectSave: async (slot, name, options) => { calls.push([slot, name, options]); if (refuse && !options.replace) throw new Error(`the unit refused: ${refuse}`); } });
  await assert.rejects(prepareAgentCommand(cmd('project', 'save', '3', '--yes')).run(unit('USED DATA')), /slot 3 holds data this firmware cannot read \(USED DATA\).*--replace-used/);
  await assert.rejects(prepareAgentCommand(cmd('project', 'save', '3', '--yes')).run(unit('OLD FORMAT')), /older project format.*--replace-used/);
  await assert.rejects(prepareAgentCommand(cmd('project', 'save', '3', '--yes')).run(unit('STORE FULL')), /the unit refused: STORE FULL/);
  assert.match(await prepareAgentCommand(cmd('project', 'save', '3', '--yes', '--replace-used')).run(unit('USED DATA')), /saved to slot 3/);
  assert.deepEqual(calls.at(-1), [3, '', { replace: true }]);
  assert.match(await prepareAgentCommand(cmd('project', 'save', '4', '--name', 'DAWN', '--yes')).run(unit(null)), /saved to slot 4/);
  assert.deepEqual(calls.at(-1), [4, 'DAWN', { replace: false }]);
});

test('checks arguments before opening a unit', () => {
  assert.throws(() => prepareAgentCommand(cmd('set', 'nope=1')), /unknown setting/);
  assert.throws(() => prepareAgentCommand(cmd('set', 'filter.cutoff')), /NAME=VALUE/);
  assert.throws(() => prepareAgentCommand(cmd('lane', 'write', '--track', '1', '1-C4')), /cannot read step/);
  assert.throws(() => prepareAgentCommand(cmd('lane', 'write', '--track', '1', '--lane', '2', '1:C4')), /--lane is for the drum kit/);
  assert.throws(() => prepareAgentCommand(cmd('song', 'write', '12x4')), /pattern 1..11/);
  assert.throws(() => prepareAgentCommand(cmd('project', 'save', '3')), /--yes/);
  assert.throws(() => prepareAgentCommand(cmd('pattern', '0')), /from 1 to 11/);
  assert.throws(() => prepareAgentCommand(cmd('block', '2', 'fill=3')), /fill takes 0, 1, 2 or 4/);
  assert.throws(() => prepareAgentCommand(cmd('block', '0')), /block number/);
  assert.equal(prepareAgentCommand(cmd('block', '2', 'mute=T1', 'A=5')).change.list, false);
  assert.equal(prepareAgentCommand(cmd('block', '2', '3x4/fill2')).change.list, true);
  assert.ok(prepareAgentCommand(cmd('sound', 'load', '4', '--track', '1')).change);     // by number too, so it can be undone
  assert.throws(() => prepareAgentCommand(cmd('snapshot', 'restore', '/no/such/file')), /usage/);
  assert.match(prepareAgentCommand(cmd('guide')).run(), /Rules/);
  assert.equal(prepareAgentCommand(cmd('knob', 'list', 'home', '1', '--track', '1')), null);
  assert.ok(prepareAgentCommand(cmd('names', 'lfo')).offline);
});

test('values as the screen shows them', () => {
  const a = (name, track = 1) => Unit.prototype.address.call({}, name, track);
  assert.equal(knobValue('filter.cutoff', a('filter.cutoff'), 'LP 1.5K'), 40);
  assert.equal(knobValue('filter.cutoff', a('filter.cutoff'), 'lp1.5k'), 40);
  assert.equal(knobValue('filter.cutoff', a('filter.cutoff'), 'open'), 63);
  assert.equal(knobValue('filter.cutoff', a('filter.cutoff'), 40), 40);
  assert.throws(() => knobValue('filter.cutoff', a('filter.cutoff'), 1500), /takes 0\.\.127/);      // never clamps silently
  assert.throws(() => knobValue('filter.cutoff', a('filter.cutoff'), '1.5k'), /"LP 1\.5k" or "HP 1\.5k"/);
  // the two-way filter: an amount or a frequency on a named side
  const f = v => knobValue('filter.cutoff', a('filter.cutoff'), v);
  assert.deepEqual([f('LP 50%'), f('lp0%'), f('LP 100%'), f('HP 0%'), f('hp 50%'), f('HP 100%'), f('off')], [31, 62, 0, 65, 96, 127, 63]);
  assert.deepEqual([f('LP 800'), f('lowpass 800hz'), f('low-pass 1.5k'), f('HP 20')], [34, 34, 40, 65]);
  assert.throws(() => f('LP 150%'), /0% to 100%/); assert.throws(() => f('LP 40K'), /low-pass runs from LP 20 to LP 16K/);
  assert.deepEqual(filterAlias('filter.lowpass', '50%'), ['filter.cutoff', 'LP 50%']);
  assert.deepEqual(filterAlias('global.filter.highpass', 800), ['global.filter.cutoff', 'HP 800']);
  assert.deepEqual(prepareAgentCommand(cmd('set', 'filter.highpass=25%')).change.names, ['filter.cutoff']);
  assert.equal(a('amp.release').texts[knobValue('amp.release', a('amp.release'), '400ms')], '400MS');
  assert.match(a('amp.attack').texts[knobValue('amp.attack', a('amp.attack'), '2s')], /^(1\.9|2\.0)\dS$/);
  assert.equal(a('lfo1.rate').texts[knobValue('lfo1.rate', a('lfo1.rate'), '1 bar')], '1 BAR');
  assert.equal(knobValue('lfo1.target', a('lfo1.target'), 'filter frequency'), 7);
  assert.equal(knobValue('lfo1.target', a('lfo1.target', 4), 'FILTER FREQUENCY'), 5);              // the kit's list is its own
  assert.throws(() => knobValue('amp.release', a('amp.release'), 'banana'), /does not show/);
  assert.deepEqual([a('track.level', 3).knob, a('track.level', 3).page, a('track.pan', 2).knob], [2, 3, 1]);
  assert.equal(a('track.level').texts[knobValue('track.level', a('track.level'), '70%')], '70%');
});

test('song notation round-trips', () => {
  const text = '1x4/DRUMS 1x8/fill1/A64 2x8/T3 3x16/SYNTHS+D2/fill4/A12/B127 4x2/ALL';
  const blocks = parseSong(text);
  assert.deepEqual(blocks[1], { pattern: 0, bars: 8, mute: 0, fill: 1, songA: 64, songB: 0 });
  assert.equal(songText({ blocks: blocks.map(({ pattern, bars }) => ({ pattern, bars })) }, blocks), text);
});

test('frames go out under 7D, and a frame under the ID before is still read', async () => {
  const { encodeJcp, decodeJcp, JCP_ID, JCP_ID_BEFORE } = await import('@jamesos/core');
  const frame = encodeJcp(0x03, [], 0x2a);
  assert.deepEqual([...frame], [0xf0, 0x7d, 0x4a, 0x43, 0x01, 0x00, 0x28, 0x19, 0x00, 0x00, 0x40, 0x68, 0xf7]);
  assert.equal(decodeJcp(frame).id, JCP_ID);
  assert.equal(decodeJcp(encodeJcp(0x03, [], 1, 0, JCP_ID_BEFORE)).id, JCP_ID_BEFORE);
  assert.equal(decodeJcp(Uint8Array.from([0xf0, 0x7e, 0x4a, 0x43, 0x01, 0x00, 0x28, 0x19, 0x00, 0x00, 0x40, 0x68, 0xf7])), null);
});

const WASM = process.env.JAMESOS_WASM ?? '';   // a WebAssembly build of the firmware (JamesOS: web/emu/build.sh)
test('a session of commands against the firmware', { skip: !existsSync(WASM) && 'no WebAssembly build of the firmware' }, async () => {
  const u = await openUnit(`emu:${WASM}`, 'test');
  const run = (...words) => prepareAgentCommand(cmd(...words)).run(u);
  try {
    assert.match(await run('set', 'filter.cutoff=40', 'lfo1.target=FILTER FREQUENCY', '--track', '2'), /filter\.cutoff = LP 1\.5K \(40, low-pass 35%\)\nlfo1\.target = FILTER FREQUENCY \(7\)/);
    assert.match(await run('get', 'filter.cutoff', '--track', '2'), /LP 1\.5K \(40, low-pass 35%\)/);
    assert.match(await run('sound', 'load', 'SINE WGHT', '--track', '1'), /track 1: SINE WGHT/);
    assert.match(await run('lane', 'write', '--track', '1', '1:A2/110/2 9:E3+3+7~50%'), /2 steps written/);
    assert.match(await run('lane', 'write', '--track', '4', '--lane', '2', '5:x 13:x!'), /2 steps written/);
    assert.match(await run('lane', 'write', '--track', '4', '--lane', '2', '16:x/40~FILL', '--add'), /^1 step written$/);
    const lanes = await run('lane', 'read');
    assert.match(lanes, /T1: 1:A2\/110\/2 9:E3\+3\+7~50%/); assert.match(lanes, /D2: 5:x 13:x! 16:x\/40~FILL/);
    assert.match(await run('lane', 'read', '--track', '4', '--lane', '2'), /^D2: 5:x 13:x! 16:x\/40~FILL$/);
    assert.match(await run('song', 'write', '1x4/DRUMS 1x8/fill1/A64'), /2 blocks, 12 bars/);
    assert.match(await run('song', 'read'), /SONG mode, stops at end\n1x4\/DRUMS 1x8\/fill1\/A64/);
    assert.match(await run('play', '--block', '2'), /playing from block 2/);
    assert.match(await run('status'), /^playing/);
    assert.match(await run('stop'), /stopped/);
    assert.match(await run('mute', 'T2', 'D3'), /muted: T2\+D3/);
    assert.match(await run('mute', 'none'), /muted: none/);
    assert.match(await run('summary'), /T1 2 OP FM[\s\S]*steps of pattern 1:[\s\S]*song \(SONG mode/);
    assert.deepEqual(JSON.parse(JSON.stringify(await run('get', 'filter.cutoff', '--track', '2', '--json'))), { 'filter.cutoff': 'LP 1.5K (40, low-pass 35%)' });
    assert.match(await run('set', 'filter.lowpass=50%', '--track', '3'), /^filter\.cutoff = LP 566 \(31, low-pass 50%\)$/);
    assert.match(await run('set', 'filter.highpass=1k', '--track', '3'), /^filter\.cutoff = HP 1\.\dK \(\d+, high-pass \d+%\)$/);
    // one block: only what is named changes, the others stay; settings can change while it plays, the list cannot
    assert.match(await run('block', '2'), /^block 2 of 2 \(bars 5-12\): 1x8\/fill1\/A64$/);
    const blk = await u.before({ kind: 'block', block: 2, list: false });
    assert.match(await run('block', '2', 'mute=T1+D2', 'A=100'), /: 1x8\/T1\+D2\/fill1\/A100$/);
    assert.match(await run('song', 'read'), /\n1x4\/DRUMS 1x8\/T1\+D2\/fill1\/A100$/);
    await u.revert(blk); assert.match(await run('block', '2', 'pattern=3', 'bars=4', 'fill=0'), /\(bars 5-8\): 3x4\/A64$/);
    await run('play'); assert.match(await run('block', '1', 'mute=none', 'B=20'), /: 1x4\/B20$/);
    await assert.rejects(run('block', '1', 'bars=2'), /stop it to change a block's pattern or bars/); await run('stop');
    await assert.rejects(run('block', '3'), /the song has 2 blocks/);
    // a later song keeps none of an earlier block's settings
    await run('song', 'write', '2x2'); assert.match(await run('song', 'read'), /\n2x2$/);
    // what a change replaces can be put back: a sound with its settings, a lane, the song; and a whole snapshot
    await run('song', 'write', '1x4/DRUMS 1x8/fill1/A64');
    await run('set', 'filter.cutoff=LP 1.5K', 'track.level=70%', '--track', '1');
    const snap = await u.snapshot();
    const sound = await u.before({ kind: 'sound', track: 1 }); await run('sound', 'load', 'CHURCH BLL', '--track', '1'); await run('set', 'filter.cutoff=10', '--track', '1');
    assert.match(await u.revert(sound), /track 1 back on 2 OP FM/);
    assert.match(await run('get', 'filter.cutoff', 'track.level', '--track', '1'), /LP 1\.5K \(40, low-pass 35%\)\ntrack\.level = 70% /);
    const lane = await u.before({ kind: 'lane', track: 1 }); await run('lane', 'write', '--track', '1', '3:G4');
    await u.revert(lane); assert.match(await run('lane', 'read', '--track', '1'), /^T1: 1:A2\/110\/2 9:E3\+3\+7~50%$/);
    // a step holds one hit: --add says what it replaced
    const lane2 = await u.before({ kind: 'lane', track: 4, lane: 2 });
    assert.match(await run('lane', 'write', '--track', '4', '--lane', '2', '13:x/70 14:x', '--add'), /2 steps written \(replaced what was on step 13:/);
    await u.revert(lane2);
    // a filter that modulation can push into high-pass is pointed out, and not otherwise
    assert.match(await run('set', 'lfo1.depth=40', '--track', '2'), /note: track 2's filter is at 40 \(LP 1\.5K\) and modulation can add LFO1 ±40[^:]*: up to \d+, past fully open/);
    assert.doesNotMatch(await run('set', 'lfo1.depth=10', 'filter.env_depth=0', 'patch1.enable=OFF', 'patch2.enable=OFF', 'lfo2.depth=0', '--track', '2'), /note:/);
    // undoing a sound load leaves what a load does not touch; one track of a snapshot leaves the others
    const load = await u.before({ kind: 'sound', track: 3 }); await run('sound', 'load', 'CHURCH BLL', '--track', '3'); await run('set', 'voice.portamento=30', 'amp.release=5', '--track', '3');
    assert.match(await u.revert(load), /sound settings/);
    assert.match(await run('get', 'voice.portamento', '--track', '3'), /\(30\)/);
    await run('set', 'filter.cutoff=20', '--track', '1'); await run('set', 'filter.cutoff=21', '--track', '2');
    await u.restore(snap, { track: 1 });
    assert.match(await run('get', 'filter.cutoff', '--track', '1'), /\(40,/); assert.match(await run('get', 'filter.cutoff', '--track', '2'), /\(21,/);
    assert.match(await run('status'), /at step T1 \d+, T2 \d+, T3 \d+, drums \d+/);
    await run('sound', 'load', 'DRAWBAR', '--track', '2'); await run('lane', 'write', '--track', '4', '--lane', '1', '1:x'); await run('song', 'write', '3x3'); await run('set', 'global.tempo=99'); await run('mute', 'T3');
    await u.restore(snap);
    const again = await u.snapshot();
    for (const k of ['tracks', 'global', 'lanes', 'song', 'blocks', 'mix']) assert.deepEqual(again[k], snap[k], k);
  } finally { u.close(); }
});
