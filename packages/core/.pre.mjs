import { writeFileSync } from 'node:fs';
import { loadCodecs, Device, openPort } from './src/node.js';
const out = process.argv[2], tag = process.argv[3];
const codecs = await loadCodecs();
const device = new Device(await openPort('FM-1 JamesOS'));
try {
  const id = await device.identity();
  const activity = await device.activity();
  const a = await device.readSession(), b = await device.readSession();
  writeFileSync(`${out}/smk-${tag}-session.bin`, a);
  writeFileSync(`${out}/smk-${tag}-session.json`, JSON.stringify((({ pattern, ...s }) => s)(codecs.sessions.decode(a)), null, 1));
  const status = await device.request(0x9d, [], { attempts: 1, timeout: 500 }).catch(() => null);
  console.log(JSON.stringify({ id: id.identity, activity, twoReadsSame: a.every((v, i) => v === b[i]), saveMenu: status?.[1], recording: status?.[5], playing: status?.[6] }));
} finally { device.close(); }
