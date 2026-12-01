// SPDX-License-Identifier: GPL-3.0-only
// A unit reached through a running \`jamesos serve\` on this computer (http://127.0.0.1:PORT): JCP frames go to POST
// /jcp, other SysEx to POST /sysex. Lets several programs (the Editor, the CLI, an agent) share one unit or one emulator.
import { isJcpFrame } from '../jcp.js';

export function openBridge(url) {
  const base = url.replace(/\/$/, '');
  let listener = null;
  const split = bytes => { const out = []; let at = 0; for (let i = 0; i < bytes.length; ++i) if (bytes[i] === 0xf7) { out.push(bytes.slice(at, i + 1)); at = i + 1; } return out; };
  return {
    name: base,
    send(bytes) {
      if (bytes[0] !== 0xf0) { fetch(`${base}/midi`, { method: 'POST', body: bytes }).catch(() => {}); return; }   // short MIDI (a program change): no reply
      const jcp = isJcpFrame(bytes);
      fetch(`${base}/${jcp ? 'jcp' : 'sysex'}`, { method: 'POST', body: bytes })
        .then(r => r.ok ? r.arrayBuffer() : null).then(b => { if (b) for (const m of split(new Uint8Array(b))) listener?.(m); })
        .catch(() => {});
    },
    onMessage(cb) { listener = cb; }, onRaw() {}, close() {},
  };
}
