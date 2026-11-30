// SPDX-License-Identifier: GPL-3.0-only
// Parse and validate before opening MIDI. Public positions are one-based.
import { readFileSync } from 'node:fs';
import { encodeStep, withPattern } from '@jamesos/core';

const pages = { home: 0, env: 1, fx: 2, mix: 3, seq: 4, arp: 5, browser: 6, lfo: 7, patch: 8, punch: 9 };
const commands = new Set(['sound', 'knob', 'steps', 'poly', 'transport', 'panel']);
function integer(value, name, low, high) {
  if (value === undefined || value === '' || !Number.isInteger(Number(value)) || Number(value) < low || Number(value) > high)
    throw new Error(`${name} must be an integer from ${low} to ${high}`);
  return Number(value);
}
function arity(values, count, usage) { if (values.length !== count) throw new Error(`usage: ${usage}`); }
function pageId(value) {
  if (!Object.hasOwn(pages, value)) throw new Error(`page must be one of: ${Object.keys(pages).join(', ')}`);
  return pages[value];
}
function flag(value, name) { if (typeof value !== 'boolean') throw new Error(`${name} must be true or false`); return value; }
function stepRecord(input, drum) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('each step must be an object');
  const allowed = new Set(['on', 'note', 'velocity', 'length', 'condition', 'offset', ...(drum ? ['accent', 'retrig'] : ['tie', 'chord'])]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new Error(`unknown step field: ${key}`);
  const s = { on: flag(input.on, 'step.on'), note: integer(input.note ?? 60, 'step.note', drum ? 36 : 0, drum ? 84 : 127),
    velocity: integer(input.velocity ?? 100, 'step.velocity', input.on ? 1 : 0, 127),
    length: integer(input.length ?? (drum ? 0 : 16), 'step.length', drum ? 0 : 1, 1024),
    condition: integer(input.condition ?? 0, 'step.condition', 0, 144), offset: integer(input.offset ?? 0, 'step.offset', -128, 127) };
  if (drum) {
    s.accent = flag(input.accent ?? false, 'step.accent');
    const retrig = input.retrig ?? {};
    if (!retrig || typeof retrig !== 'object' || Array.isArray(retrig) || Object.keys(retrig).some(k => !['hits', 'spacing'].includes(k))) throw new Error('invalid step.retrig');
    s.retrig = { hits: integer(retrig.hits ?? 0, 'retrig.hits', 0, 7), spacing: integer(retrig.spacing ?? 0, 'retrig.spacing', 0, 7) };
  } else {
    s.tie = flag(input.tie ?? false, 'step.tie');
    if (!Array.isArray(input.chord ?? []) || (input.chord ?? []).length > 3) throw new Error('step.chord must contain up to three semitone offsets');
    s.chord = (input.chord ?? []).map(v => integer(v, 'chord offset', 1, 31)).sort((a, b) => a - b);
    if (new Set(s.chord).size !== s.chord.length) throw new Error('chord offsets must be distinct');
  }
  return s;
}
const canonical = (s, drum) => s.on ? encodeStep(s, drum) : [0]; // Firmware clears inactive metadata to defaults.

/** Return a command function, or null for the existing non-JCP commands. */
export function prepareJcpCommand(a) {
  const [command, ...args] = a._;
  if (!commands.has(command)) return null;
  const accepts = new Set(['_', 'device', 'pretty', ...(command === 'transport' ? [] : ['track']),
    ...(['knob', 'steps', 'panel'].includes(command) ? ['lane'] : []),
    ...(command === 'steps' ? ['first', 'count', 'in', 'if-empty', 'pattern'] : [])]);
  for (const key of Object.keys(a)) if (!accepts.has(key)) throw new Error(`--${key} is not supported by ${command}`);
  if (command === 'transport') {
    arity(args, 1, 'jamesos transport start|stop');
    if (!['start', 'stop'].includes(args[0])) throw new Error('transport must be start or stop');
    return async j => { await j.transport(args[0] === 'start'); return { state: await j.state() }; };
  }
  const track = integer(a.track, '--track', 1, 4) - 1;
  const lane = integer(a.lane ?? 1, '--lane', 1, track === 3 ? 4 : 1) - 1;
  if (command === 'poly') {
    if (track === 3) throw new Error('poly is only available on tracks 1–3');
    arity(args, 1, 'jamesos poly on|off --track N');
    if (!['on', 'off'].includes(args[0])) throw new Error('poly must be on or off');
    return async j => {
      const modes = await j.modes({ what: 'poly', track, on: args[0] === 'on' });
      if (Boolean(modes.poly & (1 << track)) !== (args[0] === 'on')) throw new Error('poly readback did not match');
      return { track: track + 1, modes };
    };
  }
  if (command === 'sound') {
    if (args[0] === 'list') {
      arity(args, 1, 'jamesos sound list --track N');
      return async j => {
        const sounds = [];
        for (let i = 0, count = 1; i < count; ++i) { const s = await j.soundName(track, i); count = s.count; sounds.push({ number: i + 1, name: s.name, group: s.group }); }
        return { track: track + 1, sounds };
      };
    }
    if (args[0] !== 'load') throw new Error('sound must be list or load');
    arity(args, 2, 'jamesos sound load NUMBER --track N');
    const index = integer(args[1], 'sound number', 1, 256) - 1;
    return async j => {
      const first = await j.soundName(track, 0);
      if (index >= first.count) throw new Error(`sound number must be from 1 to ${first.count}`);
      const sound = index ? await j.soundName(track, index) : first;
      await j.soundLoad(track, index);
      return { track: track + 1, number: index + 1, name: sound.name, group: sound.group };
    };
  }
  if (command === 'panel') {
    arity(args, 2, 'jamesos panel PAGE SCREEN --track N [--lane N]');
    const page = pageId(args[0]), screen = integer(args[1], 'screen', 1, 256) - 1;
    return async j => {
      const title = await j.title(track, page, 0);
      if (screen >= title.screens) throw new Error(`screen must be from 1 to ${title.screens}`);
      await j.panel(track, lane, page, screen); return { state: await j.state() };
    };
  }
  if (command === 'knob') {
    const [action, name, position] = args;
    if (!['list', 'get', 'set'].includes(action)) throw new Error('knob must be list, get or set');
    arity(args, action === 'list' ? 3 : action === 'get' ? 4 : 5, `jamesos knob ${action} PAGE SCREEN${action === 'list' ? '' : ' KNOB'}${action === 'set' ? ' VALUE' : ''} --track N`);
    const page = pageId(name), screen = integer(position, 'screen', 1, 256) - 1;
    const knob = action === 'list' ? null : integer(args[3], 'knob', 1, 4) - 1;
    const value = action === 'set' ? integer(args[4], 'value', -2147483648, 2147483647) : null;
    return async j => {
      const title = await j.title(track, page, 0);
      if (screen >= title.screens) throw new Error(`screen must be from 1 to ${title.screens}`);
      const where = { track: track + 1, lane: lane + 1, page: name, screen: screen + 1 };
      if (action === 'list') {
        const knobs = [];
        for (let k = 0; k < 4; ++k) { const setting = await j.knobGet(track, lane, page, screen, k); if (setting) knobs.push({ knob: k + 1, ...setting }); }
        return { ...where, ...await j.title(track, page, screen), knobs };
      }
      const setting = await j.knobGet(track, lane, page, screen, knob);
      if (!setting) throw new Error('this knob has no setting');
      if (action === 'get') return { ...where, knob: knob + 1, ...setting };
      if (value < setting.low || value > setting.high) throw new Error(`${setting.label} must be from ${setting.low} to ${setting.high}`);
      const result = await j.knobSet(track, lane, page, screen, knob, value);
      if (result.result !== 'ok') throw new Error(`setting refused: ${result.result}`);
      const after = await j.knobGet(track, lane, page, screen, knob);
      if (after?.value !== value) throw new Error(`setting readback mismatch: requested ${value}, got ${after?.value}`);
      return { ...where, knob: knob + 1, before: setting.value, ...after };
    };
  }
  if (command === 'steps') {
    arity(args, 1, 'jamesos steps read|write --track N [--lane N] [--first N] [--in FILE] [--pattern N]');
    const action = args[0], first = integer(a.first ?? 1, '--first', 1, 64) - 1;
    const pattern = a.pattern === undefined ? undefined : integer(a.pattern, '--pattern', 1, 11);     // without it: the playing pattern
    const named = pattern === undefined ? {} : { pattern };
    if (action === 'read') {
      if (a.in || a['if-empty']) throw new Error('--in and --if-empty are only supported by steps write');
      const count = integer(a.count ?? 64 - first, '--count', 1, 64 - first);
      return async j => ({ ...named, track: track + 1, lane: lane + 1, first: first + 1, steps: (await withPattern(j, pattern, { write: false }, p => j.stepsRead(track, lane, first + count, p))).slice(first) });
    }
    if (action !== 'write') throw new Error('steps must be read or write');
    if (!a.in) throw new Error('steps write requires --in FILE');
    if (a.count !== undefined) throw new Error('steps write uses the number of records in FILE; omit --count');
    const file = JSON.parse(readFileSync(a.in, 'utf8'));
    if (!Array.isArray(file) && (!file || typeof file !== 'object')) throw new Error('step file must be an array or steps read output');
    if (!Array.isArray(file)) {
      for (const [key, expected] of [['track', track + 1], ['lane', lane + 1], ['first', first + 1]])     // a file read from one pattern may be written to another
        if (file[key] !== undefined && file[key] !== expected) throw new Error(`file ${key} does not match the command`);
    }
    const records = Array.isArray(file) ? file : file.steps;
    if (!Array.isArray(records) || !records.length || first + records.length > 64) throw new Error('steps must be a nonempty array fitting within 64 positions');
    const steps = records.map(s => stepRecord(s, track === 3));
    return async j => withPattern(j, pattern, { write: true }, async p => {
      if (a['if-empty']) {
        const used = p === undefined || ((await j.patternInfo()).used >> p & 1);       // a pattern never used has no steps to be in the way
        const existing = used ? (await j.stepsRead(track, lane, first + steps.length, p)).slice(first) : [];
        if (existing.some(s => s.on)) throw new Error('target steps are occupied; nothing written');
      }
      const results = await j.stepsWrite(track, lane, first, steps, p);
      if (results.length !== steps.length || results.some(x => x !== 'ok')) throw new Error(`some steps were refused (earlier steps may have changed): ${JSON.stringify(results)}`);
      const readback = (await j.stepsRead(track, lane, first + steps.length, p)).slice(first);
      if (JSON.stringify(readback.map(s => canonical(s, track === 3))) !== JSON.stringify(steps.map(s => canonical(s, track === 3))))
        throw new Error('steps were written, but readback differs (the device may have clamped timing); inspect with steps read');
      return { ...named, track: track + 1, lane: lane + 1, first: first + 1, verified: true, steps: readback };
    });
  }
}
