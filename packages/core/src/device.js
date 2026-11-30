// SPDX-License-Identifier: GPL-3.0-only
// Reading a JamesOS unit over the commands it answers today. Read only: nothing here changes the unit.
// A transport is any object with send(Uint8Array), onMessage(callback) and close(); see transports/.
import { encodeFrame, decodeFrame } from './frame.js';

const SESSION_BYTES = 3584, CHUNK = 32, SLOTS = 12;
const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const text = bytes => { const z = bytes.indexOf(0); return String.fromCharCode(...(z < 0 ? bytes : bytes.slice(0, z))); };

export class DeviceError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

export class Device {
  /** @param {{send: function(Uint8Array): void, onMessage: function(function(Uint8Array): void): void, close: function(): void}} transport */
  constructor(transport, { timeout = 1500, attempts = 3, busyWait = 5000 } = {}) {
    this.transport = transport; this.timeout = timeout; this.attempts = attempts; this.busyWait = busyWait;
    this.queue = []; this.waiter = null; this.chain = Promise.resolve();
    transport.onMessage(message => { this.queue.push(message); this.waiter?.(); });
  }

  close() { this.transport.close(); }

  #next(ms) {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.waiter = null; resolve(null); }, Math.max(0, ms));
      this.waiter = () => { clearTimeout(timer); this.waiter = null; resolve(this.queue.shift() ?? null); };
    });
  }

  /** One request, one reply; the unit holds one frame at a time, so requests never overlap. */
  request(cmd, body = [], { timeout = this.timeout, attempts = this.attempts } = {}) {
    const run = async () => {
      for (let attempt = 0; attempt < attempts; ++attempt) {
        this.queue.length = 0;
        this.transport.send(encodeFrame(cmd, body));
        const end = Date.now() + timeout;
        for (;;) {
          const message = await this.#next(end - Date.now());
          if (!message) break;
          const frame = decodeFrame(message);
          if (frame && frame.cmd === cmd) return frame.body;
        }
      }
      throw new DeviceError(`no answer to command 0x${cmd.toString(16)}`, 'timeout');
    };
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => {});
    return result;
  }

  /**
   * Why the unit refuses its project store right now. The unit opens it only when nothing sounds: not playing,
   * no note ringing, no effect tail (delay, reverb, filter) still running, HOLD off.
   * @returns {Promise<{playing: boolean, soundRinging: boolean, effectsRinging: boolean} | null>} null if this firmware does not say
   */
  async activity() {
    const r = await this.request(0x6e, [], { attempts: 1, timeout: 400 }).catch(() => null);
    if (!r || r.length < 8) return null;
    const flags = r[4] | r[5] << 8;
    return { playing: (flags & 1) !== 0, soundRinging: !(flags & 8), effectsRinging: !(flags & 16) };
  }

  async #busy(what) {
    const a = await this.activity();
    const why = !a ? 'it is playing, a sound or an effect tail is still ringing, or HOLD is on'
      : a.playing ? 'the sequencer is playing'
      : a.soundRinging ? 'a sound is still ringing'
      : a.effectsRinging ? 'an effect is still ringing (a delay, reverb or filter tail that has not died away)'
      : 'HOLD is on, or a save is in progress';
    return new DeviceError(`the unit is busy, so it will not ${what}: ${why}. Stop it, let it fall silent and try again`, 'busy');
  }

  /** Runs `attempt` until it stops answering "busy" or busyWait runs out. `attempt` returns undefined for busy. */
  async #whenIdle(what, attempt) {
    const end = Date.now() + this.busyWait;
    for (;;) {
      const result = await attempt();
      if (result !== undefined) return result;
      if (Date.now() >= end) throw await this.#busy(what);
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }

  /** @returns {Promise<{identity: string, product: string, build: number}>} e.g. FM-1_9673124 */
  async identity() {
    const body = await this.request(0x11, [], { timeout: 1000 });
    const identity = text(body);
    const match = /^(FM-1|SMK-37 Pro)_(\d+)$/.exec(identity);
    if (!match) throw new DeviceError(`not a JamesOS unit: "${identity}"`, 'identity');
    return { identity, product: match[1] === 'FM-1' ? 'fm1' : 'smk37', build: Number(match[2]) };
  }

  /** The unit's settings and playing pattern as they are now, saved or not. @returns {Promise<Uint8Array>} */
  async readSession(progress) {
    const out = new Uint8Array(SESSION_BYTES);
    for (let offset = 0; offset < SESSION_BYTES; offset += CHUNK) {
      const count = Math.min(CHUNK, SESSION_BYTES - offset);
      const chunk = await this.request(0x63, [offset & 255, offset >> 8, count]);
      if (chunk.length !== count) throw new DeviceError('unexpected session chunk', 'protocol');
      out.set(chunk, offset);
      progress?.(offset + count, SESSION_BYTES);
    }
    return out;
  }

  /** @returns {Promise<{slot: number, status: 'empty'|'present'|'unavailable', name?: string}[]>} the 12 saved slots */
  async listProjects() {
    const capability = await this.request(0xdf, [], { attempts: 1 }).catch(e => { if (e.code === 'timeout') return null; throw e; });
    if (!capability || !eq(capability, [80, 76, 83, 1])) throw new DeviceError('this firmware cannot list saved projects', 'unsupported');
    const slots = [];
    for (const start of [0, 6]) {
      const r = await this.#whenIdle('list its saved projects', async () => {
        const answer = await this.request(0xdf, [start]);
        if (answer.length !== 86 || answer[0] !== start) throw new DeviceError('unexpected slot listing', 'protocol');
        return answer[1] === 1 ? undefined : answer;
      });
      if (r[1] !== 0) throw new DeviceError('the unit could not read its saved slots', 'device');
      for (let i = 0; i < 6; ++i) {
        const entry = r.slice(2 + i * 14, 16 + i * 14), status = entry[0];
        slots.push(status === 1 ? { slot: start + i, status: 'present', name: text(entry.slice(1)) }
                                : { slot: start + i, status: status === 0 ? 'empty' : 'unavailable' });
      }
    }
    return slots;
  }

  /** One saved project (PSC3 bytes). The saved copy, not unsaved edits. @returns {Promise<{name: string, payload: Uint8Array}>} */
  async readProject(slot, progress) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= SLOTS) throw new RangeError('slot is 0 to 11');
    const capability = await this.request(0xdb, []).catch(e => { if (e.code === 'timeout') return null; throw e; });
    if (!capability || !eq(capability, [80, 69, 88, 1])) throw new DeviceError('this firmware cannot export projects', 'unsupported');
    const token = Array.from(crypto.getRandomValues(new Uint8Array(4))); if (token.every(v => !v)) token[0] = 1;
    let open = false;
    try {
      const result32 = b => (b[4] | b[5] << 8 | b[6] << 16 | b[7] << 24) | 0;
      const begin = await this.#whenIdle('read a saved project', async () => {
        const answer = await this.request(0xdc, [...token, slot]);
        if (answer.length < 8 || !eq(answer.slice(0, 4), token)) throw new DeviceError('unexpected export answer', 'protocol');
        return result32(answer) === -13 ? undefined : answer;                 // -13: busy
      });
      const result = result32(begin);
      if (result) throw new DeviceError(`the unit could not export slot ${slot + 1} (result ${result})`, 'export');
      open = true;
      if (begin.length !== 55) throw new DeviceError('unexpected export answer', 'protocol');
      const length = begin[8] | begin[9] << 8, name = text(begin.slice(10, 23)), expected = begin.slice(23);
      const payload = new Uint8Array(length);
      for (let offset = 0; offset < length; offset += CHUNK) {
        const prefix = [...token, offset & 255, offset >> 8];
        const chunk = await this.request(0xdd, prefix);
        if (chunk.length !== 6 + Math.min(CHUNK, length - offset) || !eq(chunk.slice(0, 6), prefix)) throw new DeviceError('unexpected project chunk', 'protocol');
        payload.set(chunk.slice(6), offset);
        progress?.(Math.min(offset + CHUNK, length), length);
      }
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', payload)));
      if (!eq(digest, expected)) throw new DeviceError('the project arrived damaged (digest mismatch)', 'digest');
      return { name, payload };
    } finally {
      if (open) await this.request(0xde, token).catch(() => {});   // an unreleased snapshot expires on the unit
    }
  }
}
