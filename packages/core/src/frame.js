// SPDX-License-Identifier: GPL-3.0-only
// The SysEx frame JamesOS units answer today (the updater frame): F0 pack7(00 59 cmd len24 body check) F7.
// Identity, project and sound transfer and the session read all use it. JCP gets a frame of its own later.

/** 8 bits to 7, least significant bit first. */
export function pack7(bytes) {
  const out = []; let acc = 0, bits = 0;
  for (const b of bytes) { acc |= b << bits; bits += 8; while (bits >= 7) { out.push(acc & 0x7f); acc >>>= 7; bits -= 7; } }
  if (bits) out.push(acc & 0x7f);
  return out;
}

export function unpack7(sevens) {
  const out = []; let acc = 0, bits = 0;
  for (const s of sevens) { acc |= (s & 0x7f) << bits; bits += 7; if (bits >= 8) { out.push(acc & 0xff); acc >>>= 8; bits -= 8; } }
  return out;
}

const check = body => ~body.reduce((a, x) => a + x, 0) & 0xff;

/** @returns {Uint8Array} one complete SysEx message */
export function encodeFrame(cmd, body = []) {
  const b = Array.from(body);
  return Uint8Array.from([0xf0, ...pack7([0, 0x59, cmd, b.length & 255, b.length >> 8 & 255, b.length >> 16 & 255, ...b, check(b)]), 0xf7]);
}

/** @returns {{cmd: number, body: number[]} | null} null if the message is not a valid updater frame */
export function decodeFrame(message) {
  if (message.length < 3 || message[0] !== 0xf0 || message[message.length - 1] !== 0xf7) return null;
  const inner = Array.from(message.slice(1, -1));
  if (inner.some(x => x > 127)) return null;
  const d = unpack7(inner);
  if (d.length < 7 || d[0] !== 0 || d[1] !== 0x59) return null;
  const length = d[3] | d[4] << 8 | d[5] << 16;
  if (d.length !== length + 7) return null;
  const body = d.slice(6, 6 + length);
  return d[6 + length] === check(body) ? { cmd: d[2], body } : null;
}
