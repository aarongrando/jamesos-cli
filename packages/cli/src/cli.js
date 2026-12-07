#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// jamesos: inspect and edit a JamesOS instrument (FM-1, SMK-37 Pro) over JCP.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { loadCodecs, Device, SimulatedUnit, listPorts, openPort, openTransport, Jcp } from '@jamesos/core';
import { prepareJcpCommand } from './jcp-commands.js';
import { prepareAgentCommand, runAgentCommand, storeBusyHelp, AGENT_HELP } from './agent-commands.js';
import { serve } from './serve.js';
import { noSaveSet } from './no-save.js';

const HELP = `jamesos: play, inspect and edit a JamesOS instrument. Edits change the live session; they do not SAVE.
${AGENT_HELP}
Inspecting and low-level control (JSON out):

  jamesos devices                      list connected units
  jamesos state                        every setting as it is now, saved or not, as JSON
  jamesos project list                 the 12 saved project slots (list and read need a unit on which nothing
                                       sounds; jamesos silence makes it so)
  jamesos project read <slot> [--out FILE]
                                       one saved project: settings, arrangement, patterns
                                       (--out also writes the project file as the unit saved it)
  jamesos decode <FILE>                a session capture (.bin) or a project file (.psc3, .jproject)
  jamesos live                         units that answer the control protocol (test firmware): what they report
  jamesos sound list --track N          list the sound bank's numbered sounds (kits on track 4); not the synth engines
  jamesos sound load NUMBER --track N   load a bank sound by number while the sequencer plays (an engine is not a bank sound)
  jamesos knob list PAGE SCREEN --track N
  jamesos knob get PAGE SCREEN KNOB --track N
  jamesos knob set PAGE SCREEN KNOB VALUE --track N
                                       inspect controls or set a value and verify it
  jamesos steps read --track N [--lane N] [--first N] [--count N] [--pattern N]
  jamesos steps write --track N [--lane N] [--first N] --in FILE [--if-empty] [--pattern N]
                                       write JSON step records and verify readback; playback continues
  jamesos poly on|off --track N         set synth polyphony
  jamesos transport start|stop          control sequencer playback
  jamesos panel PAGE SCREEN --track N [--lane N]
                                       show a page on the instrument
  jamesos serve [--port 8737] [--no-save]
                                       keep a unit (or --device emu:PATH) open for other
                                       jamesos commands (--device http://127.0.0.1:PORT); only this computer can connect

  JAMESOS_NO_SAVE=1                    refuse project save and load in this shell, before any unit is opened
                                       (serve --no-save does the same for the clients of the bridge)
  --device NAME                        the MIDI port (default: $JAMESOS_DEVICE, else the only unit connected);
                                       emu:PATH the firmware as WebAssembly; http://127.0.0.1:PORT a running jamesos serve
  --device sim:SESSION.bin             no hardware: a stand-in unit that holds that session
  --pretty                             indented JSON
  --raw                                with decode / project read: include the raw step records

  Editing positions are ONE-BASED: tracks 1–4 (4 = drums), drum lanes 1–4,
  steps 1–64, knobs 1–4, sound numbers from sound list.
  Screens start at 1; use the screens count returned by knob list.
  Pages: home, env, fx, mix, seq, arp, browser, lfo, patch, punch.
  Step FILE: a nonempty JSON array, or the output of steps read. Each record
  needs on:true/false; note is a MIDI pitch, length uses 16 units per step,
  chord contains up to 3 positive semitone offsets. --if-empty refuses occupied steps.
  Raw live/state output retains the protocol's zero-based indexes.
`;

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; ++i) {
    const a = argv[i];
    if (['--pretty', '--raw', '--help', '--if-empty', '--json', '--add', '--yes', '--loop-at-end', '--pattern-mode', '--list', '--version', '--replace-used', '--no-save'].includes(a)) out[a.slice(2)] = true;
    else if (['--device', '--out', '--port', '--track', '--lane', '--first', '--count', '--in', '--name', '--block', '--pattern'].includes(a)) {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`${a} requires a value`);
      out[a.slice(2)] = argv[++i];
    }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else out._.push(a);
  }
  return out;
}

const fail = message => { process.stderr.write(`jamesos: ${message}\n`); process.exitCode = 1; };

async function port(option) {
  if (option) return option;
  const ports = await listPorts();
  if (ports.length !== 1) throw new Error(ports.length ? `several units are connected (${ports.join(', ')}); pick one with --device` : 'no unit found; connect one by USB, or name a port with --device');
  return ports[0];
}

async function connect(option) {
  if (option?.startsWith('sim:')) return new Device(new SimulatedUnit({ session: new Uint8Array(readFileSync(option.slice(4))) }));
  let name = option;
  if (!name) {
    const ports = await listPorts();
    if (ports.length !== 1) throw new Error(ports.length ? `several units are connected (${ports.join(', ')}); pick one with --device` : 'no unit found; connect one by USB, or name a port with --device');
    name = ports[0];
  }
  return new Device(await openTransport(name));
}

/** Patterns without the empty steps, so the output shows the music. */
function tidy(project, raw) {
  const steps = list => raw ? list : list.map((s, i) => ({ step: i, ...s })).filter(s => s.on)
    .map(({ on, ...s }) => { if (s.chord && !s.chord.type) delete s.chord; if (s.retrig && !s.retrig.hits) delete s.retrig; return s; });
  return project.patterns.map((p, index) => p && {
    pattern: index,
    tracks: p.tracks.map((t, i) => i === 3
      ? { track: 4, length: t.length, division: t.division, lanes: t.lanes.map(steps) }
      : { track: i + 1, length: t.length, division: t.division, steps: steps(t.steps) }),
  }).filter(Boolean);
}

function describeProject(codecs, payload, raw) {
  const project = codecs.projects.decode(payload);
  const { pattern, ...settings } = codecs.sessions.decode(project.session);
  return { settings, arrangement: project.arrangement, activePattern: project.activePattern, oldFormat: project.oldFormat, patterns: tidy(project, raw) };
}

async function main() {
  const a = args(process.argv.slice(2)), [command, sub, value] = a._;
  if (!a.device && process.env.JAMESOS_DEVICE && command !== 'serve' && command !== 'devices') a.device = process.env.JAMESOS_DEVICE;
  const print = value => process.stdout.write(JSON.stringify(value, null, a.pretty ? 2 : 0) + '\n');
  if (a.version || command === 'version') { process.stdout.write(`jamesos ${JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version}\n`); return; }
  if (a.help || !command || command === 'help') { process.stdout.write(HELP); return; }

  const agent = prepareAgentCommand(a); // Musical commands: text out, names and notation.
  if (agent) {
    if (a.device?.startsWith('sim:')) throw new Error('this command needs a unit or the WebAssembly firmware (--device emu:PATH), not a session file');
    const result = await runAgentCommand(agent, a.device);
    if (typeof result === 'string') process.stdout.write(result + '\n'); else print(result);
    return;
  }

  const edit = prepareJcpCommand(a); // Validate files and arguments before opening the device.
  if (edit) {
    if (a.device?.startsWith('sim:')) throw new Error('live JCP commands require a real unit; the session simulator only supports reads');
    const jcp = new Jcp(await openTransport(await port(a.device)));
    try { await jcp.hello('jamesos cli'); print(await edit(jcp)); }
    finally { jcp.close(); }
    return;
  }

  if (command === 'devices') { print({ units: await listPorts(), ports: await listPorts({ all: true }) }); return; }

  if (command === 'serve') { await serve(await port(a.device), Number(a.port ?? 8737), { noSave: !!a['no-save'] || noSaveSet() }); return; }
  if (command === 'live') {
    const jcp = new Jcp(await openTransport(await port(a.device)));
    try { print({ unit: await jcp.hello('jamesos live'), state: await jcp.state(), patterns: await jcp.patternInfo().catch(() => null), arrangement: await jcp.songRead().catch(() => null) }); }
    finally { jcp.close(); }
    return;
  }

  const codecs = await loadCodecs();

  if (command === 'decode') {
    if (!sub || !existsSync(sub)) return fail('decode needs a file');
    let bytes = new Uint8Array(readFileSync(sub));
    if (bytes[0] === 0x7b) {                                   // a .jproject file from the Editor (JSON)
      const file = JSON.parse(Buffer.from(bytes).toString());
      if (file.format !== 'JamesOS-project' || typeof file.data !== 'string') return fail('not a JamesOS project file');
      bytes = Uint8Array.from(Buffer.from(file.data, 'base64'));
    }
    if (bytes[0] === 80 && bytes[1] === 83 && bytes[2] === 67 && bytes[3] === 3) return print(describeProject(codecs, bytes, a.raw));
    const { pattern, ...settings } = codecs.sessions.decode(bytes);
    return print(settings);
  }

  const device = await connect(a.device);
  try {
    if (command === 'state') {
      const identity = await device.identity();
      const { pattern, ...settings } = codecs.sessions.decode(await device.readSession());
      print({ unit: identity, settings });
    } else if (command === 'project' && sub === 'list') {
      print({ unit: await device.identity(), slots: (await device.listProjects().catch(e => { throw storeBusyHelp(e); })).map(s => ({ ...s, slot: s.slot + 1 })) });
    } else if (command === 'project' && sub === 'read') {
      const slot = Number(value);
      if (!Number.isInteger(slot) || slot < 1 || slot > 12) return fail('project read needs a slot from 1 to 12');
      const { name, payload } = await device.readProject(slot - 1).catch(e => { throw storeBusyHelp(e); });
      if (a.out) writeFileSync(a.out, payload, { flag: 'wx' });          // never overwrites a file
      print({ slot, name, bytes: payload.length, ...describeProject(codecs, payload, a.raw) });
    } else fail(`unknown command "${[command, sub].filter(Boolean).join(' ')}"; try jamesos --help`);
  } finally { device.close(); }
}

main().catch(error => fail(error.message));
