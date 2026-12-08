// SPDX-License-Identifier: GPL-3.0-only
// Node entry: the codecs with their WebAssembly and schema loaded from this package's files.
import { readFileSync } from 'node:fs';
import { SessionCodec } from './session.js';
import { ProjectCodec } from './project.js';

const file = name => readFileSync(new URL(`../dist/${name}`, import.meta.url));

export async function loadCodecs() {
  return {
    sessions: await SessionCodec.create(file('session-codec.wasm'), JSON.parse(file('session-schema.json'))),
    projects: await ProjectCodec.create(file('project-codec.wasm')),
  };
}
export { SessionCodec, ProjectCodec };
export { Device, DeviceError } from './device.js';
export { SimulatedUnit } from './transports/simulated.js';
export { listPorts, openPort } from './transports/node-midi.js';
export { Jcp, JcpError, JCP_ID, JCP_ID_BEFORE, encodeJcp, decodeJcp, decodeStep, encodeStep, decodeSong, encodeSong, PAGE, RESULT, CAP, SPARSE_LANES } from './jcp.js';
export { Unit, openUnit, openTransport, withPattern, knobValue, filterAlias, NOT_ON_UNIT, ENGINE_SOUND, ENGINE_LIST, DRUM_VOICES, engineProgram, engineName, parseSteps, stepsText, parseSong, songText, parseBlockChange, conditionValue, conditionText, noteName, noteNumber, where, MUTES, muteNames } from './agent.js';
