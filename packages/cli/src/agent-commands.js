// SPDX-License-Identifier: GPL-3.0-only
// The musical commands: what a person or an agent uses to play and edit a unit from a shell. Plain text out by
// default (--json for JSON), stable setting names, step and song notation. Built on @jamesos/core's agent layer.
// Positions are one-based: tracks 1..4 (4 = drum kit), lanes 1..4, steps 1..64, patterns 1..11, slots 1..12.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Unit, openUnit, listPorts, SPARSE_LANES, filterAlias, parseBlockChange, ENGINE_SOUND, ENGINE_LIST, engineName } from '@jamesos/core';
import { NO_SAVE, noSaveSet } from './no-save.js';

// The undo journal: what each changing command replaced, newest last, a list for each unit. Kept in the user's
// home folder so that separate commands (and an agent's) share it.
const JOURNAL = process.env.JAMESOS_HOME ? join(process.env.JAMESOS_HOME, 'undo.json') : join(homedir(), '.jamesos', 'undo.json');
const journal = () => { try { return JSON.parse(readFileSync(JOURNAL, 'utf8')); } catch { return {}; } };
const keep = j => { mkdirSync(join(JOURNAL, '..'), { recursive: true }); writeFileSync(JOURNAL, JSON.stringify(j)); };

export const AGENT_HELP = `
Playing and editing (plain text out; add --json for JSON):
  jamesos summary [--pattern N]         the whole project: tempo, effects, every track, the playing pattern's
                                        steps and the song, in one read
  jamesos status                        playing or stopped, tempo, pattern, song block
  jamesos names [FILTER]                setting names for get and set, with ranges and choices
  jamesos get NAME... [--track N]       read settings by name
  jamesos set NAME=VALUE... [--track N] set settings by name; numbers, or a choice's text ("lfo1.target=FILTER FREQUENCY")
  jamesos sounds                        the SOUND BANK, numbered: 128 synth sounds (tracks 1..3) and 9 kits (track 4)
  jamesos sound load NAME|NUMBER --track N
                                        load a sound of the bank onto a track: tone, filter, envelopes, sends,
                                        LFOs and the engine. The bank is one list; the ENGINE each track plays
                                        (summary shows it) is another: SNARE, KICK, 2 OP FM are engines.
  jamesos engine list [--track N]       what each track can play and plays now: the engines of tracks 1..3,
                                        and the three sounds of each drum lane
  jamesos engine set NAME --track N     set a synth track's engine (SNARE, "2 OP FM"); the track's settings stay
  jamesos drums                         the sound each drum lane plays, and the three it can play
  jamesos drums set NAME...             give lanes other sounds: each name is one lane's (CLAP is lane 2's)
  jamesos lane read [--track N [--lane N]] [--pattern N]
                                        steps in notation; without --track, every lane of the playing pattern
  jamesos lane write --track N [--lane N] "NOTATION" [--add] [--pattern N]
                                        replace a lane (or with --add, add to it) in the playing pattern
                                        --pattern N: pattern N's steps instead, while another pattern plays; a
                                        write makes a pattern that was never used. Firmware without this
                                        (capability 0x1000000) does it only with the transport stopped, by
                                        selecting the pattern and selecting the first one back
  jamesos pattern N                     select pattern N (what plays, and what lane read/write use without --pattern)
  jamesos song read
  jamesos song write "SONG" [--loop-at-end] [--pattern-mode]
  jamesos block N                       one block of the song, in song notation, with its bars
  jamesos block N [mute=T1+D2|none] [fill=0|1|2|4] [A=0..127] [B=0..127] [pattern=N] [bars=N]
                                        change only those things on block N (or give the whole block: 2x8/DRUMS/fill1);
                                        mutes, fill, A and B can change while the song plays, pattern and bars cannot
  jamesos play [--block N] | jamesos stop
  jamesos silence                       with the sequencer stopped: end every note and effect tail (a held, latched
                                        or stuck note, a delay or reverb that does not die away), as the SAVE button
                                        does before it acts. The project is not changed and nothing is saved. project
                                        list and project read need a silent unit
  jamesos mute T1 D3 ... | none         mutes, as on the instrument (T1..T3 tracks, D1..D4 drum lanes, DRUMS, SYNTHS, ALL)
  jamesos solo T2 ... | none
  jamesos undo [N] [--list]             put back what a changing command replaced (settings, a sound, a lane, the
                                        song, mutes): the last one, or number N of "undo --list", leaving the others
  jamesos snapshot save [FILE]          every setting, the playing pattern's steps, the song and the mutes, to a file
  jamesos snapshot restore FILE [--track N]
                                        put a snapshot back on the unit, or only one track's sound and settings
                                        (undo takes you back again)
  jamesos project save SLOT [--name NAME] --yes [--replace-used]
  jamesos project load SLOT --yes       both write the unit's flash; load discards unsaved edits
  jamesos guide                         how to use all this, written for an AI agent (and readable by people)

  Step notation: "1:C4 5:E4+3+7/90/2 9:G4~50% 13:C5~1:2@3"
    step:note[+chord intervals][/velocity][/length in steps][~condition][@micro offset][_ tie]
    drums: "1:x 5:x! 9:x/80~FILL" (x = as sampled, ! = accent, *HITS.SPACING = retrig)
    conditions: 50%, FIRST, REPEATS, FILL, NOFILL, AFTERHIT, AFTERMISS, NEIGHBOR, ALONE, 1:2 .. 8:8
  Values for set: the knob's number, a choice's text, or the value as the screen shows it ("LP 1.5K", "400ms",
    "70%", "1 bar"): the nearest value the knob has is used and printed back.
  The filter is two-way (low-pass, open, high-pass): filter.lowpass=50% or filter.cutoff="LP 50%" (0% just short
    of open, 100% closed right down), filter.highpass=50%, filter.lowpass=800, filter.cutoff=open.
  Song notation: "1x4/DRUMS 1x8/fill1/A64 2x8/T3" = PATTERNxBARS, then options: a mute list (DRUMS,
    SYNTHS, ALL or T1+D2), fill1/fill2/fill4 (the block's last bars play FILL steps), A0..127 / B0..127
    (SONG A / SONG B, modulation sources for the tracks' PATCH slots)
  --device emu:PATH                     the firmware as WebAssembly instead of a unit (nothing touches hardware)
`;

const AGENT = new Set(['summary', 'status', 'names', 'get', 'set', 'sounds', 'engine', 'drums', 'lane', 'pattern', 'song', 'block', 'play', 'stop', 'silence', 'mute', 'solo', 'undo', 'snapshot', 'guide']);

/** The command if it is one of these, else null (the low-level commands handle it). Validates before opening MIDI. */
export function prepareAgentCommand(a) {
  const [command, sub, ...rest] = a._;
  const isAgent = AGENT.has(command) || (command === 'sound' && sub === 'load' && rest.length === 1)
    || (command === 'project' && (sub === 'save' || sub === 'load'));
  if (!isAgent) return null;
  const track = a.track === undefined ? undefined : int(a.track, '--track', 1, 4);
  const lane = a.lane === undefined ? undefined : int(a.lane, '--lane', 1, 4);
  if (lane !== undefined && track !== 4) throw new Error('--lane is for the drum kit (--track 4)');
  const out = (text, json) => (a.json ? json : text);
  const pattern = a.pattern === undefined ? undefined : int(a.pattern, '--pattern', 1, 11);
  if (pattern !== undefined && !(command === 'summary' || (command === 'lane' && (sub === 'read' || sub === 'write')))) throw new Error('--pattern is for lane read, lane write, steps read, steps write and summary');

  if (command === 'names') return { offline: true, run: () => {
    const all = Object.entries(Unit.names()).filter(([k]) => !sub || k.includes(sub));
    const others = at => at.choices_by_high ? `  (other firmware: ${Object.entries(at.choices_by_high).map(([high, list]) => `${at.low}..${high} ${list.join('|')}`).join('; ')})` : '';
    const note = v => v.note ? `  (${v.note})` : '';
    return out(all.map(([k, v]) => { const at = v.synth ?? v.kit; return `${k}  ${at.low}..${at.high}${at.choices ? '  ' + at.choices.join('|') + others(at) : at.texts ? `  "${at.texts[at.low]}" .. "${at.texts[at.high]}"` : ''}${note(v)}`; }).join('\n') || `no setting name contains "${sub}"`, Object.fromEntries(all.map(([k, v]) => [k, { scope: v.scope, ...(v.note ? { note: v.note } : {}), ...(v.synth ?? v.kit), texts: undefined }])));
  } };
  if (command === 'summary') return { run: async u => { const s = await u.summary({ pattern }); return out(s, { summary: s }); } };
  if (command === 'status') return { run: async u => out(await u.status(), await u.jcp.state()) };
  if (command === 'get') {
    const names = [sub, ...rest].filter(Boolean); if (!names.length) throw new Error('usage: jamesos get NAME... [--track N]');
    names.forEach(n => Unit.prototype.address.call({}, n, track ?? 1));       // unknown names fail before MIDI opens
    return { run: async u => { const r = await u.get(names, track ?? 1, lane); return out(lines(r), r); } };
  }
  if (command === 'set') {
    const pairs = [sub, ...rest].filter(Boolean); if (!pairs.length) throw new Error('usage: jamesos set NAME=VALUE... [--track N]');
    const values = Object.fromEntries(pairs.map(p => { const i = p.indexOf('='); if (i < 1) throw new Error(`"${p}" is not NAME=VALUE`); const v = p.slice(i + 1); return filterAlias(p.slice(0, i), /^-?\d+$/.test(v) ? Number(v) : v); }));
    Object.keys(values).forEach(n => Unit.prototype.address.call({}, n, track ?? 1));
    return { change: { kind: 'settings', names: Object.keys(values), track: track ?? 1, lane }, label: `set ${pairs.join(' ')}${track ? ` (track ${track})` : ''}`,
      run: async u => { const r = await u.set(values, track ?? 1, lane);
        const warn = Object.keys(values).some(n => /^(filter|lfo[12]|patch[12])\./.test(n)) ? await u.filterHeadroom(track ?? 1) : null;
        return out(lines(r) + (warn ? `\n${warn}` : ''), warn ? { ...r, warning: warn } : r); } };
  }
  if (command === 'sounds') return { run: async u => {
    const s = await u.soundList(), g = {}, noBank = ENGINE_LIST.synth.map(engineName).filter(e => ENGINE_SOUND[e] === undefined);
    for (const x of s.synth) (g[x.group] ??= []).push(`${x.i + 1} ${x.name}`);
    const text = [`SOUND BANK, for sound load NAME --track 1..3 (${s.synth.length} sounds):`,
      ...Object.entries(g).map(([k, v]) => `${k}: ${v.join(', ')}`),
      `KITS, for sound load NAME --track 4 (${s.kits.length}): ${s.kits.map(k => `${k.i + 1} ${k.name}`).join(', ')}`,
      `Not in this list: each track's ENGINE (summary shows it): jamesos engine list, jamesos engine set NAME --track N.` +
        ` No sound of the bank plays ${noBank.join(', ')}: those are reached with engine set.`];
    return out(text.join('\n'), { ...s, engines_without_bank_sound: noBank });
  } };
  // The four drum lanes, one line each: the three sounds a lane can play, the one it plays now marked.
  const laneLines = lanes => lanes.map(l => `  lane ${l.lane}  ${l.choices.map(c => c === l.name ? `*${c}` : c).join('  ')}${l.name ? '' : '  (the unit does not say which)'}`);
  const DRUMS_HEAD = 'DRUM SOUNDS (track 4): each lane plays one of three, * now. Set one: jamesos drums set NAME';
  if (command === 'drums') {
    if (!sub) return { run: async u => { const lanes = await u.drumLanes(); return out([DRUMS_HEAD, ...laneLines(lanes)].join('\n'), { lanes }); } };
    if (sub !== 'set' || !rest.length) throw new Error('usage: jamesos drums   or   jamesos drums set NAME... (KICK2, CLAP, CHAT, TOM...)');
    return { change: { kind: 'drums' }, label: `drums set ${rest.join(' ')}`,
      run: async u => { const lanes = await u.setDrumVoices(rest); return out([DRUMS_HEAD, ...laneLines(lanes)].join('\n'), { lanes }); } };
  }
  if (command === 'engine') {
    if (sub === 'list') return { run: async u => {
      const synth = [1, 2, 3].filter(t => !track || track === t), text = [], json = {};
      if (synth.length) {
        const list = await u.engines(synth[0]), now = [];
        for (const t of synth) now.push({ track: t, engine: await u.engine(t) });
        const rows = list.map(e => ({ engine: e.name, program: e.program, bank_sound: ENGINE_SOUND[e.name] !== undefined, tracks: now.filter(n => n.engine === e.name).map(n => n.track) }));
        text.push(`SYNTH ENGINES (track${synth.length > 1 ? 's 1 to 3' : ` ${synth[0]}`}): <- the track that plays it now. Set one: jamesos engine set NAME --track N`,
          ...rows.map(r => `  ${r.engine}${r.tracks.length ? `${' '.repeat(14 - r.engine.length)}<- track ${r.tracks.join(', ')}` : ''}`));
        Object.assign(json, { engines: rows, tracks: now });
      }
      if (!track || track === 4) { const lanes = await u.drumLanes(); text.push(DRUMS_HEAD, ...laneLines(lanes)); json.lanes = lanes; }
      return out(text.join('\n'), json);
    } };
    if (sub === 'set') {
      if (!track || track === 4 || rest.length !== 1) throw new Error('usage: jamesos engine set NAME --track 1..3  (a name of two words in quotes: "2 OP FM")');
      return { change: { kind: 'engine', track }, label: `engine set ${rest[0]} (track ${track})`,
        run: async u => { const now = await u.setEngine(track, rest[0]); return out(`track ${track}: engine ${now}`, { track, engine: now }); } };
    }
    throw new Error('engine must be list or set');
  }
  if (command === 'sound') {
    if (!track) throw new Error('usage: jamesos sound load NAME --track N');
    return { change: { kind: 'sound', track }, label: `sound load ${rest[0]} (track ${track})`,
      run: async u => {
        const s = await u.loadSound(track, rest[0]);
        const engine = track < 4 ? `; the track played the engine ${s.engine} before (undo puts it back)` : '';
        return out(`track ${track}: ${s.name}${s.group ? ` (${s.group})` : ''}${engine}`, { track, number: s.i + 1, ...s });
      } };
  }
  if (command === 'lane') {
    if (sub === 'read') return { run: async u => {
      const all = await u.stepsOf(undefined, pattern), label = k => k < 3 ? `T${k + 1}` : `D${k - 2}`;
      const pick = track === undefined ? SPARSE_LANES.map((_, k) => k) : [track < 4 ? track - 1 : 3 + (lane ?? 1) - 1];
      const text = pick.filter(k => all[k].length || track !== undefined).map(k => `${label(k)}: ${stepsTextOf(all[k], k >= 3)}`).join('\n');
      return out(text || '(no steps on)', Object.fromEntries(pick.map(k => [label(k), all[k]])));
    } };
    if (sub === 'write') {
      if (!track || rest.length !== 1) throw new Error('usage: jamesos lane write --track N [--lane N] "NOTATION" [--add] [--pattern N]');
      parseStepsOf(rest[0], track === 4);                                     // bad notation fails before MIDI opens
      return { change: { kind: 'lane', track, lane, pattern }, label: `lane write${a.add ? ' --add' : ''} (track ${track}${lane ? ` lane ${lane}` : ''}${pattern ? `, pattern ${pattern}` : ''})`,
        run: async u => { const r = await u.writeSteps(track, lane, rest[0], { clear: !a.add, pattern }); return out(`${r.written} step${r.written === 1 ? '' : 's'} written${r.replaced?.length ? ` (replaced what was on step${r.replaced.length === 1 ? '' : 's'} ${r.replaced.join(', ')}: a step holds one note or hit)` : ''}${r.refused ? `, ${r.refused} refused (bad note, chord or condition)` : ''}`, r); } };
    }
    throw new Error('lane must be read or write');
  }
  if (command === 'pattern') { const n = int(sub, 'pattern', 1, 11); return { run: async u => { await u.selectPattern(n); return out(`pattern ${n} selected`, { pattern: n }); } }; }
  if (command === 'song') {
    if (sub === 'read') return { run: async u => { const r = await u.songRead(); return out(`${r.song.songMode ? 'SONG' : 'PATTERN'} mode, ${r.song.loopAtEnd ? 'loops at end' : 'stops at end'}\n${r.text || '(no blocks)'}`, r); } };
    if (sub === 'write') {
      if (rest.length !== 1) throw new Error('usage: jamesos song write "SONG" [--loop-at-end] [--pattern-mode]');
      parseSongOf(rest[0]);
      return { change: { kind: 'song' }, label: 'song write',
        run: async u => { const r = await u.songWrite(rest[0], { loopAtEnd: !!a['loop-at-end'], songMode: !a['pattern-mode'] }); return out(`${r.blocks} blocks, ${r.bars} bars`, r); } };
    }
    throw new Error('song must be read or write');
  }
  if (command === 'block') {
    const n = int(sub, 'block number', 1, 64), words = rest.filter(Boolean);
    const line = r => `block ${r.block} of ${r.of} (bars ${r.firstBar}-${r.lastBar}): ${r.text}`;
    if (!words.length) return { run: async u => { const r = await u.blockRead(n); return out(line(r), r); } };
    const change = parseBlockChange(words);
    return { change: { kind: 'block', block: n, list: 'pattern' in change || 'bars' in change }, label: `block ${n} ${words.join(' ')}`,
      run: async u => { const r = await u.blockChange(n, change); return out(line(r), r); } };
  }
  if (command === 'play') { const block = a.block === undefined ? undefined : int(a.block, '--block', 1, 64); return { run: async u => { await u.play(block); return out(block ? `playing from block ${block}` : 'playing', { playing: true, block }); } }; }
  if (command === 'stop') return { run: async u => { await u.stop(); return out('stopped', { playing: false }); } };
  if (command === 'silence') {
    if (sub !== undefined) throw new Error('usage: jamesos silence');
    return { run: async u => {
      try { await u.silence(); }
      catch (e) { if (e?.code === 'player active') throw new Error('the sequencer is playing, so the unit was not silenced: run jamesos stop first, then jamesos silence'); throw e; }
      return out('silent: every note and effect tail ended', { silent: true });
    } };
  }
  if (command === 'mute' || command === 'solo') {
    const list = [sub, ...rest].filter(Boolean); if (!list.length) throw new Error(`usage: jamesos ${command} T1 D3 ... | none`);
    const names = list.length === 1 && list[0].toLowerCase() === 'none' ? [] : list;
    return { change: { kind: 'mix' }, label: `${command} ${list.join(' ')}`,
      run: async u => { const r = await u.mix({ [command]: names }); return out(`muted: ${r.muted} · solo: ${r.solo}`, r); } };
  }
  if (command === 'guide') return { offline: true, run: () => readFileSync(new URL('../guide.md', import.meta.url), 'utf8').trimEnd() };
  if (command === 'undo') {
    const pick = sub === undefined ? undefined : int(sub, 'undo number', 1, 30);
    return { run: async u => {
      const j = journal(), list = j[u.hello.identity] ?? [];
      if (a.list) return out(list.length ? list.map((e, i) => `${list.length - i}. ${e.label}  (${new Date(e.at).toLocaleTimeString()})`).reverse().join('\n') : 'nothing to undo', list.map(({ label, at }) => ({ label, at })));
      if (!list.length) return out('nothing to undo', { undone: null });
      if (pick !== undefined && pick > list.length) throw new Error(`there are ${list.length} changes to undo (jamesos undo --list)`);
      const [entry] = list.splice(pick === undefined ? list.length - 1 : list.length - pick, 1);     // numbered as undo --list shows: 1 is the newest
      const said = await u.revert(entry.before); j[u.hello.identity] = list; keep(j);
      return out(`undid "${entry.label}": ${said}`, { undone: entry.label, result: said, left: list.length });
    } };
  }
  if (command === 'snapshot') {
    if (sub === 'save') {
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15), file = rest[0] ?? `jamesos-snapshot-${stamp}.json`;
      if (existsSync(file)) throw new Error(`${file} exists; choose another name`);
      return { run: async u => { const s = await u.snapshot(); writeFileSync(file, JSON.stringify(s), { flag: 'wx' }); return out(`saved ${file}: every setting, pattern ${s.pattern + 1}'s steps, the song (${s.song.blocks.length} blocks) and the mutes`, { file }); } };
    }
    if (sub === 'restore') {
      if (rest.length !== 1 || !existsSync(rest[0])) throw new Error('usage: jamesos snapshot restore FILE');
      const snap = JSON.parse(readFileSync(rest[0], 'utf8')); if (snap?.format !== 'jamesos-snapshot') throw new Error(`${rest[0]} is not a jamesos snapshot`);
      return { change: { kind: 'snapshot', track }, label: `snapshot restore ${rest[0]}${track ? ` (track ${track})` : ''}`, run: async u => { const r = await u.restore(snap, { track }); return out(r.join('\n'), { restored: r }); } };
    }
    throw new Error('snapshot must be save or restore');
  }
  if (command === 'project') {
    if (noSaveSet()) throw new Error(NO_SAVE);                                // before a unit is opened, and before --yes is looked at
    const slot = int(rest[0], 'slot', 1, 12);
    if (!a.yes) throw new Error(`project ${sub} writes the unit's flash${sub === 'load' ? ' and discards unsaved edits' : ''}; add --yes when that is what you want`);
    return { run: async u => {
      if (sub === 'save') {
        try { await u.projectSave(slot, a.name ?? '', { replace: !!a['replace-used'] }); }
        catch (e) {
          if (/USED DATA|OLD FORMAT/.test(e?.message ?? '') && !a['replace-used'])
            throw new Error(`slot ${slot} holds data this firmware cannot read (${/OLD FORMAT/.test(e.message) ? 'an older project format' : 'USED DATA'}); saving replaces it for good. Add --replace-used when that is what you want`);
          throw e;
        }
        return out(`saved to slot ${slot}`, { saved: slot });
      }
      await u.projectLoad(slot);
      // A loaded project is another song: what the journal recorded belonged to the one before, so it is cleared.
      const j = journal(); if (j[u.hello.identity]?.length) { delete j[u.hello.identity]; keep(j); }
      return out(`slot ${slot} loaded (undo history cleared)`, { loaded: slot });
    } };
  }
  return null;
}

/** Run a prepared command against the unit named by --device (a MIDI port, or emu:PATH), or the only one connected. */
export async function runAgentCommand(prepared, device) {
  if (prepared.offline) return prepared.run();
  let name = device;
  if (!name) {
    const ports = await listPorts();
    if (ports.length !== 1) throw new Error(ports.length ? `several units are connected (${ports.join(', ')}); pick one with --device` : 'no unit found; connect one by USB, or name a port with --device');
    name = ports[0];
  }
  const u = await openUnit(name, 'jamesos cli');
  try {
    // remember what a changing command is about to replace, so `jamesos undo` can put it back
    const before = prepared.change ? await u.before(prepared.change) : null;
    const result = await prepared.run(u);
    if (before) { const j = journal(), list = j[u.hello.identity] ??= []; list.push({ label: prepared.label, at: new Date().toISOString(), before }); while (list.length > 30) list.shift(); keep(j); }
    return result;
  } finally { u.close(); }
}

function int(value, name, low, high) {
  const n = Number(value);
  if (value === undefined || !Number.isInteger(n) || n < low || n > high) throw new Error(`${name} must be a whole number from ${low} to ${high}`);
  return n;
}
/** A project list or project read that the unit refused because something sounds (a DeviceError with code 'busy'):
 *  the same error with the remedy named. Any other error comes back as it is. Nothing is silenced here. */
export function storeBusyHelp(error) {
  if (error?.code !== 'busy') return error;
  return Object.assign(new Error(`${error.message.replace(/\. Stop it, let it fall silent and try again$/, '')}. The unit reads its saved projects only while nothing sounds. Nothing was changed. To end the sound from here: jamesos stop if the sequencer is playing, then jamesos silence, then this command again`), { code: 'busy' });
}
const lines = r => Object.entries(r).map(([k, v]) => `${k} = ${v}`).join('\n');
import { stepsText as stepsTextOf, parseSteps as parseStepsOf, parseSong as parseSongOf } from '@jamesos/core';
