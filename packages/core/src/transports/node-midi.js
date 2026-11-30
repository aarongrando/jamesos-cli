// SPDX-License-Identifier: GPL-3.0-only
// A unit on this computer's MIDI ports, for Node. Needs the optional package @julusian/midi.
const PORT_NAMES = /^(FM-1|FM-1 JamesOS|SMK-37.*)$/i;

async function midi() {
  try { return (await import('@julusian/midi')).default ?? await import('@julusian/midi'); }
  catch { throw new Error('MIDI is not available: install the optional package @julusian/midi (npm install @julusian/midi)'); }
}

/** @returns {Promise<string[]>} names of MIDI ports that look like JamesOS units */
export async function listPorts({ all = false } = {}) {
  const m = await midi(), input = new m.Input(), names = [];
  try { for (let i = 0; i < input.getPortCount(); ++i) names.push(input.getPortName(i)); } finally { input.closePort?.(); }
  return all ? names : names.filter(n => PORT_NAMES.test(n));
}

/** @returns {Promise<{send, onMessage, close, name}>} a transport for Device */
export async function openPort(name) {
  const m = await midi(), input = new m.Input(), output = new m.Output();
  const find = port => { for (let i = 0; i < port.getPortCount(); ++i) if (port.getPortName(i) === name) return i; return -1; };
  const i = find(input), o = find(output);
  if (i < 0 || o < 0) throw new Error(`no MIDI port named "${name}"`);
  input.ignoreTypes(false, true, true);                 // SysEx on; clock and active sensing off
  let listener = null, raw = null;
  input.on('message', (_delta, message) => { const bytes = Uint8Array.from(message); raw?.(bytes); if (message[0] === 0xf0) listener?.(bytes); });
  input.openPort(i); output.openPort(o);
  return {
    name,
    send: bytes => output.sendMessage(Array.from(bytes)),
    onMessage: callback => { listener = callback; },
    onRaw: callback => { raw = callback; },                 // every message, short ones too (notes from the keys)
    close: () => { input.closePort(); output.closePort(); },
  };
}
