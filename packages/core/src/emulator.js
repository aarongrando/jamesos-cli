// SPDX-License-Identifier: GPL-3.0-only
// JamesOS itself, built as WebAssembly (the firmware's web/emu/build-unit.sh), as a stand-in for a unit: a JCP
// transport whose clock moves with each request. For trying commands without an instrument; nothing reaches hardware.
// Node only (reads the file).
import { readFileSync } from 'node:fs';

const RATE = 44100, BLOCK = 256;

export async function openEmulator(wasmPath) {
  const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath), { env: {} });
  const x = instance.exports, mem = () => x.memory.buffer;
  x.__wasm_call_ctors();
  if (!x.emu_init()) throw new Error('the emulated instrument did not start');
  let listener = null;
  const deliver = () => { let k = 0; if (!x.emu_jcp_notice || !listener) return 0; for (let n; (n = x.emu_jcp_notice()); ++k) listener(new Uint8Array(mem(), x.emu_jcp_notice_at(), n).slice()); return k; };
  const block = () => { x.emu_block(); return deliver(); };
  const started = Date.now(); let ran = 0;
  return {
    name: 'emulator',
    send(bytes) {
      if (bytes[0] !== 0xf0) {                           // short MIDI (a note, a program change): taken at the next block
        if (!x.emu_midi) return;
        x.emu_midi(bytes[0], bytes[1] ?? 0, bytes[2] ?? 0); for (let i = 0; i < 4; ++i, ++ran) block();
        return;
      }
      // keep the emulated clock near real time, so tempo-related behaviour is plausible
      const due = Math.min(400, Math.floor((Date.now() - started) * RATE / 1000 / BLOCK) - ran);
      for (let i = 0; i < due; ++i, ++ran) block();
      new Uint8Array(mem(), x.emu_jcp_buffer(), 700).set(bytes.subarray(1, bytes.length - 1));
      const n = x.emu_jcp(bytes.length - 2);
      const reply = n ? new Uint8Array(mem(), x.emu_jcp_reply(), n).slice() : null;
      if (reply) listener?.(reply);
      for (let i = 0; block() && i < 32; ++i, ++ran) { }     // later parts of a streamed reply
    },
    onMessage(cb) { listener = cb; }, onRaw(cb) { listener = cb; }, close() {},
  };
}
