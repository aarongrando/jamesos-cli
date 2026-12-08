// The musical commands: argument checks before MIDI opens, song notation both ways, and a session against the
// firmware as WebAssembly (JAMESOS_WASM, or the usual worktree path) in which every command sees the last one's work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { parseSong, songText, openUnit, knobValue, filterAlias, Unit, ENGINE_LIST, DRUM_VOICES, engineProgram, engineName } from '@jamesos/core';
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

// The sound bank and the synth engines are two lists: a bank name loads, an engine name is refused with the way to set it.
const bankUnit = (engine = 'SNARE', calls = []) => Object.assign(Object.create(Unit.prototype), {
  sounds: { synth: [{ i: 0, name: 'CHURCH BLL', group: 'BELLS' }, { i: 1, name: 'SINE WGHT', group: 'SINE' }], kits: [{ i: 0, name: '808' }] },
  jcp: { can: () => false, title: async () => ({ title: engine }), soundLoad: async (t, i) => calls.push(['load', t, i]) } });
test('the sound bank and the engine list are told apart', async () => {
  const calls = [], u = bankUnit('SNARE', calls);
  assert.match(await prepareAgentCommand(cmd('sounds')).run(u), /^SOUND BANK, for sound load NAME --track 1\.\.3 \(2 sounds\):\nBELLS: 1 CHURCH BLL\nSINE: 2 SINE WGHT\nKITS, for sound load NAME --track 4 \(1\): 1 808\n.*Not in this list: each track's ENGINE.*No sound of the bank plays KICK, SNARE, HI HAT/s);
  await assert.rejects(u.loadSound(1, 'SNARE'), /"SNARE" is a synth engine, not a sound-bank name: set it with jamesos engine set SNARE --track N/);
  await assert.rejects(u.loadSound(3, 'pl fm bank 1'), /is a synth engine.*jamesos engine set "FM BANK 1" --track N/);
  await assert.rejects(u.loadSound(1, 'BANANA'), /"BANANA" is not a sound-bank name: sound load takes a name or number from jamesos sounds.*jamesos engine list/);
  await assert.rejects(u.loadSound(4, 'CHURCH BLL'), /is not a kit name/);
  await assert.rejects(u.loadSound(4, 'clap'), /is not a kit name.*CLAP is the sound of one drum lane: jamesos drums set CLAP/);
  assert.deepEqual(calls, []);                                             // nothing is sent for a refused name
  assert.deepEqual(await u.loadSound(1, 'church'), { i: 0, name: 'CHURCH BLL', group: 'BELLS', engine: 'SNARE' });   // a load reports the engine before it
  assert.deepEqual(calls.at(-1), ['load', 0, 0]);
  assert.match(await prepareAgentCommand(cmd('sound', 'load', 'CHURCH BLL', '--track', '1')).run(bankUnit('SNARE')), /track 1: CHURCH BLL \(BELLS\); the track played the engine SNARE before \(undo puts it back\)$/);
});
test('engine and drum names, and arguments checked before a unit opens', () => {
  assert.equal(engineProgram('PL KICK'), 73); assert.equal(engineProgram('hi hat'), 75); assert.equal(engineProgram('Snare'), 74);
  assert.equal(engineName(' pl  2 op fm '), '2 OP FM');
  assert.throws(() => engineProgram('KICKS'), /is not a synth engine/);
  assert.equal(ENGINE_LIST.synth.length, 24); assert.deepEqual(DRUM_VOICES[1], ['SNARE', 'CLAP', 'RIM']);
  assert.throws(() => prepareAgentCommand(cmd('engine', 'set', 'SNARE', '--track', '4')), /usage: jamesos engine set/);
  assert.throws(() => prepareAgentCommand(cmd('engine', 'set', '2', 'OP', 'FM', '--track', '1')), /in quotes/);
  assert.throws(() => prepareAgentCommand(cmd('drums', 'set')), /usage: jamesos drums/);
  assert.deepEqual(prepareAgentCommand(cmd('drums', 'set', 'CLAP')).change, { kind: 'drums' });
  assert.deepEqual(prepareAgentCommand(cmd('engine', 'set', 'SNARE', '--track', '2')).change, { kind: 'engine', track: 2 });
});

// The firmware as WebAssembly, twice: a build with the engine and drum sound commands (capability 0x2000000), and
// one of JamesOS 1.0, where an engine is a MIDI program change and a drum lane's sound can only be read.
const WASM_ENGINES = process.env.JAMESOS_WASM_ENGINES ?? '';
const WASM_10 = process.env.JAMESOS_WASM_10 ?? '';
const session = async wasm => { const u = await openUnit(`emu:${wasm}`, 'test'); return { u, run: (...w) => prepareAgentCommand(cmd(...w)).run(u), change: async (...w) => { const c = prepareAgentCommand(cmd(...w)), before = await u.before(c.change); return [await c.run(u), before]; } }; };
test('engines and drum lane sounds against firmware that has the commands', { skip: !existsSync(WASM_ENGINES) && 'no WebAssembly build with capability 0x2000000' }, async () => {
  const { u, run, change } = await session(WASM_ENGINES);
  try {
    assert.ok(u.jcp.can(0x2000000));
    // the unit's own list is the library's table: names as the screen writes them, in program order
    assert.deepEqual(await u.engines(1), ENGINE_LIST.synth.map((e, place) => ({ place, name: engineName(e), program: ENGINE_LIST.first_program + place })));
    assert.deepEqual((await u.engines(4)).map(e => e.name), ENGINE_LIST.drum.map(engineName));
    assert.deepEqual((await u.drumLanes()).map(l => l.choices), DRUM_VOICES);
    await run('sound', 'load', 'SINE WGHT', '--track', '2');
    const was = await u.engine(2), settings = await u.get(['filter.cutoff', 'amp.decay', 'sound.timbre', 'send.reverb', 'lfo1.rate'], 2);
    const [text, before] = await change('engine', 'set', 'snare', '--track', '2');
    assert.equal(text, 'track 2: engine SNARE'); assert.equal(await u.engine(2), 'SNARE');
    assert.equal(u.transportName, 'emulator');
    assert.deepEqual(await u.get(['filter.cutoff', 'amp.decay', 'sound.timbre', 'send.reverb', 'lfo1.rate'], 2), settings);   // only the engine changed
    assert.match(await run('summary'), /\nT2 SNARE · /);
    assert.match(await run('engine', 'list'), /^SYNTH ENGINES \(tracks 1 to 3\): <- the track that plays it now\. Set one: jamesos engine set NAME --track N\n.*\n  SNARE {9}<- track 2\n  HI HAT\nDRUM SOUNDS \(track 4\): each lane plays one of three, \* now\. Set one: jamesos drums set NAME\n  lane 1  \*KICK1  KICK2  KICK3\n  lane 2  \*SNARE  CLAP  RIM\n  lane 3  \*OHAT  CHAT  PHAT\n  lane 4  \*CYMB  PERC  TOM$/s);
    assert.match(await run('engine', 'list', '--track', '2'), /^SYNTH ENGINES \(track 2\).*\n  HI HAT$/s);
    assert.match(await run('engine', 'list', '--track', '4'), /^DRUM SOUNDS \(track 4\).*\n  lane 4  \*CYMB  PERC  TOM$/s);
    assert.deepEqual(before, { kind: 'engine', track: 2, engine: was });
    assert.equal(await u.revert(before), `track 2 back on ${was}`); assert.equal(await u.engine(2), was);
    assert.equal(await run('engine', 'set', 'PL 2 OP FM', '--track', '3'), 'track 3: engine 2 OP FM');
    await assert.rejects(run('engine', 'set', 'NOPE', '--track', '1'), /"NOPE" is not a synth engine: jamesos engine list shows the 24/);
    // a sound load over SNARE, which no bank sound plays: undo puts the engine and the settings back
    await run('engine', 'set', 'SNARE', '--track', '1'); await run('set', 'filter.cutoff=33', '--track', '1');
    const [, load] = await change('sound', 'load', 'SINE WGHT', '--track', '1');
    assert.notEqual(await u.engine(1), 'SNARE');
    assert.match(await u.revert(load), /^track 1 back on SNARE with its \d+ sound settings/);
    assert.equal(await u.engine(1), 'SNARE'); assert.match((await u.get(['filter.cutoff'], 1))['filter.cutoff'], /\(33,/);
    // drum lanes
    assert.equal(await run('drums'), 'DRUM SOUNDS (track 4): each lane plays one of three, * now. Set one: jamesos drums set NAME\n  lane 1  *KICK1  KICK2  KICK3\n  lane 2  *SNARE  CLAP  RIM\n  lane 3  *OHAT  CHAT  PHAT\n  lane 4  *CYMB  PERC  TOM');
    const [set, drums] = await change('drums', 'set', 'clap', 'TOM');
    assert.match(set, /lane 1  \*KICK1  KICK2  KICK3\n  lane 2  SNARE  \*CLAP  RIM\n  lane 3  \*OHAT  CHAT  PHAT\n  lane 4  CYMB  PERC  \*TOM$/);
    assert.match(await run('summary'), /drum lanes: 1 KICK1 · 2 CLAP · 3 OHAT · 4 TOM/);
    assert.equal((await u.jcp.knobGet(3, 0, 8, 3, 1)).label, 'CLAP');          // the kit level screen names the lane the same
    await assert.rejects(run('drums', 'set', 'COWBELL'), /"COWBELL" is not a drum sound: lane 1 takes KICK1, KICK2, KICK3; lane 2 takes SNARE, CLAP, RIM/);
    await assert.rejects(run('drums', 'set', 'CLAP', 'RIM'), /lane 2 plays one sound: CLAP and RIM are both its choices/);
    const snap = await u.snapshot(); assert.deepEqual(snap.drums, ['KICK1', 'CLAP', 'OHAT', 'TOM']);
    assert.equal(await u.revert(drums), 'drum lanes back on KICK1, SNARE, OHAT, CYMB');
    assert.deepEqual((await u.drumLanes()).map(l => l.name), ['KICK1', 'SNARE', 'OHAT', 'CYMB']);
    await run('engine', 'set', 'MODAL', '--track', '1');
    assert.ok((await u.restore(snap)).some(line => line === 'drum lanes back on KICK1, CLAP, OHAT, TOM'));   // a snapshot holds engines and lane sounds
    assert.equal(await u.engine(1), 'SNARE'); assert.deepEqual((await u.drumLanes()).map(l => l.name), ['KICK1', 'CLAP', 'OHAT', 'TOM']);
  } finally { u.close(); }
});
test('engines and drum lane sounds against JamesOS 1.0: program change, and lanes read only', { skip: !existsSync(WASM_10) && 'no WebAssembly build of JamesOS 1.0' }, async () => {
  const { u, run, change } = await session(WASM_10);
  try {
    assert.equal(u.jcp.can(0x2000000), false);
    await run('sound', 'load', 'SINE WGHT', '--track', '1');
    const was = await u.engine(1);
    await run('set', 'global.midi.channel.track1=OFF');
    await assert.rejects(run('engine', 'set', 'SNARE', '--track', '1'), /takes an engine only as a MIDI program change, and track 1 listens on no MIDI channel \(global\.midi\.channel\.track1 is OFF\)/);
    await run('set', 'global.midi.channel.track1=5');
    const [text, before] = await change('engine', 'set', 'SNARE', '--track', '1');
    assert.equal(text, 'track 1: engine SNARE'); assert.match(await run('summary'), /\nT1 SNARE · /);
    assert.equal(await u.revert(before), `track 1 back on ${was}`); assert.equal(await u.engine(1), was);
    // a load over an engine no bank sound plays is undone by program change; over one the bank has, by that sound
    await run('engine', 'set', 'KICK', '--track', '1');
    const [, load] = await change('sound', 'load', 'SINE WGHT', '--track', '1');
    await u.revert(load); assert.equal(await u.engine(1), 'KICK');
    await run('engine', 'set', 'MODAL', '--track', '1');
    await run('set', 'global.midi.channel.track1=OFF');                      // no program change can go out now
    const [, load2] = await change('sound', 'load', 'SINE WGHT', '--track', '1');
    assert.equal(load2.engine, 'MODAL'); await u.revert(load2); assert.equal(await u.engine(1), 'MODAL');
    assert.match(await run('drums'), /lane 1  \*KICK1  KICK2  KICK3\n  lane 2  \*SNARE  CLAP  RIM/);
    await assert.rejects(run('drums', 'set', 'CLAP'), /has no command for a drum lane's sound: choose it by hand/);
  } finally { u.close(); }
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

// Later firmware (a WebAssembly build of it, JAMESOS_WASM_11): MONITOR moved to GLOBAL / FILTER knob 4 and USB AUDIO
// took its place on TEMPO knob 4; each name finds its own knob, and undo and a snapshot keep each where it is.
const WASM_11 = process.env.JAMESOS_WASM_11 ?? '';
test('MONITOR and USB AUDIO against later firmware', { skip: !(WASM_11 && existsSync(WASM_11)) && 'no WebAssembly build of later firmware (JAMESOS_WASM_11)' }, async () => {
  const u = await openUnit(`emu:${WASM_11}`, 'test');
  const run = (...words) => prepareAgentCommand(cmd(...words)).run(u);
  const knobs = async () => [(await u.jcp.knobGet(0, 0, 3, 2, 3)).value, (await u.jcp.knobGet(0, 0, 3, 1, 3)).value];   // TEMPO 4, FILTER 4
  try {
    assert.match(await run('set', 'global.usb_audio=FULL'), /^global\.usb_audio = FULL \(1\)$/);
    assert.deepEqual(await knobs(), [1, 0]);
    assert.match(await run('set', 'global.monitor=on'), /^global\.monitor = AVG \d+% MAX \d+% OVR \d+ \(1\)$/);
    assert.deepEqual(await knobs(), [1, 1]);
    const undo = await u.before({ kind: 'settings', names: ['global.monitor', 'global.usb_audio'] });
    await run('set', 'global.monitor=OFF', 'global.usb_audio=MASTER'); assert.deepEqual(await knobs(), [0, 0]);
    await u.revert(undo); assert.deepEqual(await knobs(), [1, 1]);
    const snap = await u.snapshot(); assert.deepEqual(snap.named, { 'global.monitor': 1, 'global.usb_audio': 1 });
    await run('set', 'global.monitor=OFF', 'global.usb_audio=MASTER');
    await u.restore(snap); assert.deepEqual(await knobs(), [1, 1]);
  } finally { u.close(); }
});

const WASM = process.env.JAMESOS_WASM ?? '';   // a WebAssembly build of the firmware (JamesOS: web/emu/build.sh)
test('a session of commands against the firmware', { skip: !existsSync(WASM) && 'no WebAssembly build of the firmware' }, async () => {
  const u = await openUnit(`emu:${WASM}`, 'test');
  const run = (...words) => prepareAgentCommand(cmd(...words)).run(u);
  try {
    assert.match(await run('set', 'filter.cutoff=40', 'lfo1.target=FILTER FREQUENCY', '--track', '2'), /filter\.cutoff = LP 1\.5K \(40, low-pass 35%\)\nlfo1\.target = FILTER FREQUENCY \(7\)/);
    assert.match(await run('get', 'filter.cutoff', '--track', '2'), /LP 1\.5K \(40, low-pass 35%\)/);
    assert.match(await run('sound', 'load', 'SINE WGHT', '--track', '1'), /track 1: SINE WGHT/);
    await assert.rejects(run('sound', 'load', 'SNARE', '--track', '1'), /"SNARE" is a synth engine.*not a sound-bank name/);   // an engine, on the real firmware's bank
    assert.match(await run('summary'), /drum lanes: 1 KICK1 · 2 SNARE · 3 OHAT · 4 CYMB/);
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
    // MONITOR is found by its knob's label (TEMPO knob 4 on this firmware); there is no USB AUDIO here, so it is refused
    assert.deepEqual(snap.named, { 'global.monitor': 0 });
    assert.match(await run('set', 'global.monitor=on'), /^global\.monitor = AVG \d+% MAX \d+% OVR \d+ \(1\)$/);
    assert.match(await run('get', 'global.monitor'), /\(1\)$/);
    await assert.rejects(run('set', 'global.usb_audio=FULL'), /"global\.usb_audio" \(USB AUDIO\) is not on this unit's firmware: TEMPO knob 4 is MONITOR/);
    await run('sound', 'load', 'DRAWBAR', '--track', '2'); await run('lane', 'write', '--track', '4', '--lane', '1', '1:x'); await run('song', 'write', '3x3'); await run('set', 'global.tempo=99'); await run('mute', 'T3');
    await u.restore(snap);
    const again = await u.snapshot();
    for (const k of ['tracks', 'global', 'named', 'lanes', 'song', 'blocks', 'mix']) assert.deepEqual(again[k], snap[k], k);
  } finally { u.close(); }
});
