// SPDX-License-Identifier: GPL-3.0-only
// A unit for tests: a transport that answers the step and pattern commands of JCP from eleven patterns kept in
// memory, as the firmware does with (`anyPattern: true`, capability 0x1000000) or without the pattern byte, and
// SILENCE (`silence: true`, capability 0x4000000): `sounding` turns false, refused while playing or `handsOn`.
// Two knobs answer KNOB_GET / KNOB_SET / KNOB_GET_MANY / KNOB_SET_MANY: TEMPO's BPM (60..240) and CLOCK SOURCE, whose
// range is `clockHigh` (1 as on 1.0: OFF | USB/MIDI; 2 an SMK-37 Pro on 1.1; 3 an FM-1 on 1.1). A value past the
// end is clamped, as the firmware does, and answered NOT_ALLOWED. `unit.knob(key)` reads one, key 't.l.page.screen.knob'.
// MONITOR and USB AUDIO follow `line` (default from clockHigh): on '1.0' MONITOR is TEMPO knob 3 (zero-based) and
// GLOBAL / FILTER knob 3 is empty; on '1.1' MONITOR is GLOBAL / FILTER knob 3 and USB AUDIO is TEMPO knob 3.
import { encodeJcp, decodeJcp } from '../src/jcp.js';

const OK = 0, BAD_LENGTH = 2, BAD_ARGUMENT = 3, BUSY = 6, PLAYER_ACTIVE = 7, NOT_ALLOWED = 8, NOT_AVAILABLE = 9, FULL = 11;
const w32 = v => [v & 255, v >> 8 & 255, v >> 16 & 255, v >> 24 & 255], z = text => [...[...text].map(c => c.charCodeAt(0)), 0];
const CLOCK_TEXTS = { 1: ['OFF', 'USB/MIDI'], 2: ['OFF', 'CLOCK', 'CLK/PLAY'], 3: ['OFF', 'CLOCK', 'CLK/PLAY', 'SEND'] };
const blank = () => Array.from({ length: 7 }, () => Array.from({ length: 64 }, () => [0, 60, 100, 16, 0, 0, 0, 0, 0, 0]));

export function fakeUnit({ anyPattern = true, playing = false, silence = true, clockHigh = 3, line = clockHigh > 1 ? '1.1' : '1.0' } = {}) {
  const unit = { patterns: Array.from({ length: 11 }, () => null), active: 0, playing, log: [], busy: 0, full: false, listener: null, sounding: true, handsOn: false };
  const clockTexts = CLOCK_TEXTS[clockHigh] ?? Array.from({ length: clockHigh + 1 }, (_, i) => i ? `MODE ${i}` : 'OFF');
  const knobs = {
    '0.0.3.2.0': { value: 120, low: 60, high: 240, choice: false, label: 'BPM', text: v => String(v) },
    '0.0.3.2.2': { value: 0, low: 0, high: clockHigh, choice: true, label: 'CLOCK SOURCE', text: v => clockTexts[v] },
  };
  const monitor = { value: 0, low: 0, high: 1, choice: true, label: 'MONITOR', text: v => v ? 'AVG 17% MAX 37% OVR 0' : 'OFF' };
  if (line === '1.1') Object.assign(knobs, { '0.0.3.1.3': monitor, '0.0.3.2.3': { value: 0, low: 0, high: 1, choice: true, label: 'USB AUDIO', text: v => ['MASTER', 'FULL'][v] } });
  else knobs['0.0.3.2.3'] = monitor;
  unit.knob = key => knobs[key];
  const knobSet = (b, at) => {                                    // [result, kept] for the address and value at b[at]
    const k = knobs[b.slice(at, at + 5).join('.')]; if (!k) return [NOT_AVAILABLE];
    const want = (b[at + 5] | b[at + 6] << 8 | b[at + 7] << 16 | b[at + 8] << 24) | 0;
    k.value = Math.min(k.high, Math.max(k.low, want));
    return [k.value === want ? OK : NOT_ALLOWED, k];
  };
  unit.patterns[0] = blank();
  const lane = (track, l) => track < 3 ? track : 3 + l;
  const answer = (cmd, b) => {
    unit.log.push([cmd, ...b]);
    if (cmd === 0x01) { const caps = 0xFFF13D | (anyPattern ? 0x1000000 : 0) | (silence ? 0x4000000 : 0); return [OK, b[0], b[1], 1, 1, 1, 22, 0, caps & 255, caps >> 8 & 255, caps >> 16 & 255, caps >>> 24, 0, 0, 0, 0, 4, 3, 4, 64, 11, 64, 4, 2, 2, 0, 1, 249, 1, 120, ...[...'FAKE_1'].map(c => c.charCodeAt(0)), 0]; }
    if (cmd === 0x41) return [OK, unit.playing ? 1 : 0, 0, 0, unit.active, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 120, 0];
    const used = () => unit.patterns.reduce((m, p, i) => m | (p ? 1 << i : 0), 0);
    if (cmd === 0x34) {
      const head = [OK, unit.active, 255, used() & 255, used() >> 8];
      if (!anyPattern || !b.length) return head;
      if (b[0] > 10) return [BAD_ARGUMENT];
      return [...head, unit.patterns[b[0]] ? 1 : 0, ...(unit.patterns[b[0]] ? [16, 16, 32, 16, 1, 1, 1, 1] : [0, 0, 0, 0, 0, 0, 0, 0]), 0x34, 0x02, 0x01, 0x10];
    }
    if (cmd === 0x70) {
      const k = knobs[b.join('.')]; if (!k) return [NOT_AVAILABLE];
      return [OK, ...w32(k.value), ...w32(k.low), ...w32(k.high), k.choice ? 1 : 0, ...z(k.label), ...z(k.text(k.value))];
    }
    if (cmd === 0x71) { const before = knobs[b.slice(0, 5).join('.')]?.value ?? 0, [r, k] = knobSet(b, 0); return k ? [r, ...w32(before), ...w32(k.value), ...z(k.text(k.value))] : [r]; }
    if (cmd === 0x75 || cmd === 0x76) {
      const set = cmd === 0x76, size = set ? 9 : 5, out = [OK, b[1]];
      for (let i = 0; i < b[1]; ++i) {
        const at = 2 + i * size, [r, k] = set ? knobSet(b, at) : [knobs[b.slice(at, at + 5).join('.')] ? OK : NOT_AVAILABLE, knobs[b.slice(at, at + 5).join('.')]];
        out.push(r); if (k) out.push(...w32(k.value), ...(b[0] & 1 ? z(k.text(k.value)) : []));
      }
      return out;
    }
    if (cmd === 0x40) { unit.playing = b[0] !== 0; if (unit.playing) unit.sounding = true; return [OK]; }
    if (cmd === 0x53 && silence) {
      if (b.length) return [BAD_LENGTH];
      if (unit.handsOn) return [BUSY];
      if (unit.playing) return [PLAYER_ACTIVE];
      unit.sounding = false; return [OK];
    }
    if (cmd === 0x33) { if (b[0] > 10) return [BAD_ARGUMENT]; unit.patterns[b[0]] ??= structuredClone(unit.patterns[unit.active]); unit.active = b[0]; return [OK]; }
    // which pattern a step request means: an index, or a result code in an array
    const which = (given, create) => {
      if (given === undefined || given === 255 || given === unit.active) return unit.active;
      if (given > 10) return [BAD_ARGUMENT];
      if (unit.busy) { --unit.busy; return [BUSY]; }
      if (!unit.patterns[given]) { if (!create) return [NOT_AVAILABLE]; if (unit.full) return [FULL]; unit.patterns[given] = blank(); }
      return given;
    };
    if (cmd === 0x30) {
      if (b.length !== 4 && !(anyPattern && b.length === 5)) return [BAD_LENGTH];
      const p = which(b[4], false); if (Array.isArray(p)) return p;
      return [OK, b[3], ...unit.patterns[p][lane(b[0], b[1])].slice(b[2], b[2] + b[3]).flat()];
    }
    if (cmd === 0x31) {
      const plain = 4 + b[3] * 10;
      if (b.length !== plain && !(anyPattern && b.length === plain + 1)) return [BAD_LENGTH];
      const p = which(b.length === plain ? undefined : b[plain], true); if (Array.isArray(p)) return p;
      const results = [];
      for (let i = 0; i < b[3]; ++i) { const r = b.slice(4 + i * 10, 14 + i * 10); if (r[1] > 127) { results.push(BAD_ARGUMENT); continue; } unit.patterns[p][lane(b[0], b[1])][b[2] + i] = r[0] & 1 ? r : [0, 60, 100, 16, 0, 0, 0, 0, 0, 0]; results.push(OK); }
      return [OK, b[3], ...results];
    }
    if (cmd === 0x36) {                                           // one part is enough for these tests (up to nine steps)
      if (b[0] !== 255 && !anyPattern && b[0] !== unit.active) return [BAD_ARGUMENT];
      const p = which(b[0], false); if (Array.isArray(p)) return p;
      const out = [OK, 0, 0];
      for (let k = b[2]; k < 7; ++k) if (b[1] >> k & 1) unit.patterns[p][k].forEach((r, s) => { if ((r[0] & 1) && (k > b[2] || s >= b[3]) && out.length + 12 <= 120) out.push(k, s, ...r); });
      return out;
    }
    return [1];
  };
  unit.transport = {
    send(message) { const f = decodeJcp(message); if (f && unit.listener) queueMicrotask(() => unit.listener(encodeJcp(f.cmd, answer(f.cmd, f.body), f.seq, 0))); },
    onMessage(callback) { unit.listener = message => { const d = decodeJcp(message); callback(reply(d)); }; },
    close() { },
  };
  // encodeJcp builds a request frame (kind 0); a reply is the same frame with kind 1 in its second byte
  const reply = d => { const head = [1, 1, d.seq, d.cmd, d.body.length & 255, d.body.length >> 8, ...d.body]; const sum = ~head.reduce((a, x) => a + x, 0) & 0xff; const bytes = [...head, sum], seven = []; let acc = 0, bits = 0; for (const x of bytes) { acc |= x << bits; bits += 8; while (bits >= 7) { seven.push(acc & 0x7f); acc >>>= 7; bits -= 7; } } if (bits) seven.push(acc & 0x7f); return Uint8Array.from([0xf0, 0x7d, 0x4a, 0x43, ...seven, 0xf7]); };
  unit.sent = cmd => unit.log.filter(x => x[0] === cmd);
  return unit;
}
