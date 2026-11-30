// SPDX-License-Identifier: GPL-3.0-only
// The save lock: JAMESOS_NO_SAVE in the shell and `jamesos serve --no-save` on the bridge. The only JCP commands
// that write the unit's flash are PROJECT_LOAD (0x51) and PROJECT_SAVE (0x52).
import { decodeJcp, encodeJcp } from '@jamesos/core';

export const NO_SAVE = 'project save is switched off in this shell (JAMESOS_NO_SAVE); nothing was written';
export const BRIDGE_NO_SAVE = 'project load and save are switched off on this bridge (--no-save); nothing was written';
const FLASH = new Set([0x51, 0x52]);

/** Is the variable set (anything but empty or 0)? */
export const noSaveSet = (env = process.env) => !['', '0'].includes(env.JAMESOS_NO_SAVE ?? '');

/** Does this message, or any SysEx message inside it, ask for a project load or save? Returns {frame} (the decoded
 *  frame, or null when it carries a JCP header but is not a whole valid frame, which is refused too), else null. */
export function flashRefusal(bytes) {
  for (let at = bytes.indexOf(0xf0); at >= 0; at = bytes.indexOf(0xf0, at + 1)) {
    const end = bytes.indexOf(0xf7, at), message = bytes.slice(at, end < 0 ? undefined : end + 1);
    if (message[1] !== 0x7d && message[1] !== 0x7c || message[2] !== 0x4a || message[3] !== 0x43) continue;
    const frame = decodeJcp(message);
    if (!frame || FLASH.has(frame.cmd)) return { frame };
  }
  return null;
}

/** A reply to that request in the protocol's own words: NOT_ALLOWED with a message, as the SAVE menu's refusals come. */
export const refusalFrame = request =>
  encodeJcp(request.cmd, [8, 0, ...[...BRIDGE_NO_SAVE].map(c => c.charCodeAt(0)), 0], request.seq, request.client, request.id, 1);
