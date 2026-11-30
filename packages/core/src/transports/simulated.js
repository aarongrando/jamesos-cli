// SPDX-License-Identifier: GPL-3.0-only
// A stand-in for a unit, for tests and for trying the tools with no hardware: it answers the read commands
// from a session and saved projects given to it, with the same frames a unit sends.
import { encodeFrame, decodeFrame } from '../frame.js';
import { createHash } from 'node:crypto';

export class SimulatedUnit {
  /** @param {{identity?: string, session: Uint8Array, projects?: Record<number, {name: string, payload: Uint8Array}>, dropEvery?: number}} options */
  constructor({ identity = 'FM-1_9673124', session, projects = {}, dropEvery = 0, busy = 0, activity = { effectsRinging: true } }) {
    this.identity = identity; this.session = session; this.projects = projects; this.dropEvery = dropEvery;
    this.busy = busy;             // how many project-store requests to refuse as busy (Infinity: always)
    this.activity = activity;     // what the unit reports while busy
    this.listener = null; this.exports = new Map(); this.requests = 0; this.closed = false;
  }
  onMessage(callback) { this.listener = callback; }
  close() { this.closed = true; }
  send(message) {
    const frame = decodeFrame(message);
    if (!frame || this.closed) return;
    ++this.requests;
    if (this.dropEvery && this.requests % this.dropEvery === 0) return;      // a lost frame: the client retries
    const reply = this.#answer(frame.cmd, frame.body);
    if (reply) queueMicrotask(() => this.listener?.(encodeFrame(frame.cmd, reply)));
  }
  #answer(cmd, body) {
    const name13 = name => { const out = new Array(13).fill(0); [...name].forEach((c, i) => { out[i] = c.charCodeAt(0); }); return out; };
    if (cmd === 0x11 && !body.length) { const id = new Array(27).fill(0); [...this.identity].forEach((c, i) => { id[i] = c.charCodeAt(0); }); return id; }
    if (cmd === 0x63 && body.length === 3) {
      const offset = body[0] | body[1] << 8, count = body[2];
      if (!count || count > 32 || offset + count > this.session.length) return null;
      return Array.from(this.session.subarray(offset, offset + count));
    }
    if (cmd === 0x6e && !body.length) {
      const a = this.busy > 0 ? this.activity : {};
      const flags = (a.playing ? 1 : 0) | (a.soundRinging ? 0 : 8) | (a.effectsRinging ? 0 : 16);
      const out = new Array(32).fill(0); out[4] = flags; return out;
    }
    if (cmd === 0xdb && !body.length) return [80, 69, 88, 1];
    if (cmd === 0xdf && !body.length) return [80, 76, 83, 1];
    if (cmd === 0xdf && body.length === 1 && (body[0] === 0 || body[0] === 6)) {
      if (this.busy > 0) { --this.busy; const refused = new Array(86).fill(0); refused[0] = body[0]; refused[1] = 1; return refused; }
      const out = [body[0], 0];
      for (let i = 0; i < 6; ++i) { const p = this.projects[body[0] + i]; out.push(p ? 1 : 0, ...(p ? name13(p.name) : new Array(13).fill(0))); }
      return out;
    }
    if (cmd === 0xdc && body.length === 5) {
      const token = body.slice(0, 4), p = this.projects[body[4]];
      if (this.busy > 0) { --this.busy; return [...token, 0xf3, 0xff, 0xff, 0xff]; }                 // result -13: busy
      if (!p) return [...token, 0xfe, 0xff, 0xff, 0xff];                     // result -2: nothing saved there
      this.exports.set(token.join(), p.payload);
      return [...token, 0, 0, 0, 0, p.payload.length & 255, p.payload.length >> 8, ...name13(p.name), ...createHash('sha256').update(p.payload).digest()];
    }
    if (cmd === 0xdd && body.length === 6) {
      const payload = this.exports.get(body.slice(0, 4).join()), offset = body[4] | body[5] << 8;
      if (!payload || offset >= payload.length) return null;
      return [...body, ...payload.subarray(offset, Math.min(offset + 32, payload.length))];
    }
    if (cmd === 0xde && body.length === 4) { this.exports.delete(body.join()); return body; }
    return null;                                                             // a unit stays silent on what it does not know
  }
}
