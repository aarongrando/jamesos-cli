// SPDX-License-Identifier: GPL-3.0-only
// The local bridge behind `jamesos serve`: one open unit, shared by the web Editor and other jamesos commands.
import { createServer } from 'node:http';
import { openTransport, decodeJcp } from '@jamesos/core';
import { flashRefusal, refusalFrame, BRIDGE_NO_SAVE } from './no-save.js';

/** A local door for the web Editor: POST /jcp carries one control-protocol frame to the unit and returns its reply. */
export async function startBridge(transport, name, portNumber, { noSave = false } = {}) {
  let pending = null, chain = Promise.resolve();
  const listeners = new Set();                    // pages that hold the stream open: each one hears everything the unit sends
  const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  (transport.onRaw ?? transport.onMessage).call(transport, message => {
    for (const res of listeners) res.write(`data: ${hex(message)}\n\n`);
    if (message[0] !== 0xf0) return;
    const frame = decodeJcp(message);
    if (frame && frame.kind === 1 && pending && frame.seq === pending.seq && frame.cmd === pending.cmd) pending.resolve(message, frame);
    else if (pending?.any && !frame) pending.resolve(message);
  });
  // The stream: the unit's port as a page would have it over USB. GET /stream hears every message; POST /send writes one.
  const send = bytes => { const run = async () => { if (bytes.length && (bytes[0] & 0x80)) transport.send(bytes); }; const result = chain.then(run, run); chain = result.catch(() => {}); return result; };
  // Any other SysEx message (the updater's read-only questions): the next message that is not a control-protocol frame answers it.
  const exchangeAny = bytes => {
    const run = () => new Promise(resolve => {
      if (bytes[0] !== 0xf0 || bytes[bytes.length - 1] !== 0xf7) return resolve(null);
      const timer = setTimeout(() => { pending = null; resolve(null); }, 600);
      pending = { any: true, resolve: m => { clearTimeout(timer); pending = null; resolve(m); } };
      transport.send(bytes);
    });
    const result = chain.then(run, run); chain = result.catch(() => {}); return result;
  };
  // A short MIDI message (a note, a program change): sent between frames, no answer.
  const short = bytes => { const run = async () => { if (bytes.length >= 1 && bytes.length <= 3 && bytes[0] >= 0x80 && bytes[0] < 0xf0) transport.send(bytes); }; const result = chain.then(run, run); chain = result.catch(() => {}); return result; };
  const exchange = bytes => {
    const run = () => new Promise(resolve => {
      const request = decodeJcp(bytes);
      if (!request) return resolve(null);
      // A streamed reply (STEPS_SPARSE) comes as several frames under one sequence number: every part is returned,
      // one after the other in the body, until the part that says no more follow.
      const parts = [];
      let timer = setTimeout(() => { pending = null; resolve(null); }, 450);
      const done = () => { clearTimeout(timer); pending = null; resolve(parts.length === 1 ? parts[0] : Uint8Array.from(parts.flatMap(p => [...p]))); };
      pending = { seq: request.seq, cmd: request.cmd, resolve: (m, frame) => {
        parts.push(m);
        if (frame?.cmd === 0x36 && frame.body[0] === 0 && (frame.body[1] & 1)) { clearTimeout(timer); timer = setTimeout(done, 120); }
        else done();
      } };
      transport.send(bytes);
    });
    const result = chain.then(run, run); chain = result.catch(() => {}); return result;
  };
  const local = origin => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin ?? '');
  const server = createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin && !local(origin)) { res.writeHead(403).end(); return; }         // only pages served from this computer
    if (origin) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
    res.setHeader('Access-Control-Allow-Headers', 'content-type');
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
    if (req.method === 'GET' && req.url === '/info') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ port: name, stream: true })); return; }
    if (req.method === 'GET' && req.url === '/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify({ port: name })}\n\n`);
      listeners.add(res);
      const alive = setInterval(() => res.write(': still here\n\n'), 15000);
      req.on('close', () => { clearInterval(alive); listeners.delete(res); });
      return;
    }
    if (req.method !== 'POST' || !['/jcp', '/sysex', '/midi', '/send'].includes(req.url)) { res.writeHead(404).end(); return; }
    const chunks = [];
    req.on('data', c => { chunks.push(c); if (chunks.reduce((n, x) => n + x.length, 0) > 800) req.destroy(); });
    req.on('end', async () => {
      const body = new Uint8Array(Buffer.concat(chunks));
      if (req.url === '/midi') { await short(body); res.writeHead(204).end(); return; }
      const refused = noSave ? flashRefusal(body) : null;          // --no-save: nothing that loads or saves a project goes to the unit
      if (refused) {
        process.stderr.write(`jamesos: refused a project ${refused.frame?.cmd === 0x51 ? 'load' : refused.frame?.cmd === 0x52 ? 'save' : 'frame'} (--no-save)\n`);
        if (refused.frame && req.url !== '/send') res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(Buffer.from(refusalFrame(refused.frame)));
        else res.writeHead(403, { 'content-type': 'text/plain' }).end(`${BRIDGE_NO_SAVE}\n`);
        return;
      }
      if (req.url === '/send') { await send(body); res.writeHead(204).end(); return; }
      const reply = await (req.url === '/sysex' ? exchangeAny(body) : exchange(body));
      if (!reply) { res.writeHead(504).end(); return; }
      res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(Buffer.from(reply));
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(portNumber, '127.0.0.1', resolve); });
  return { port: server.address().port, close() { for (const res of listeners) res.end(); server.close(); transport.close(); } };
}

export async function serve(name, portNumber, options = {}) {
  const bridge = await startBridge(await openTransport(name), name, portNumber, options);
  process.stderr.write(`jamesos: serving "${name}" at http://127.0.0.1:${portNumber} (Ctrl-C to stop); other commands reach it with --device http://127.0.0.1:${portNumber}\n`);
  if (options.noSave) process.stderr.write('jamesos: --no-save: project load and save are refused here\n');
  await new Promise(resolve => process.once('SIGINT', resolve).once('SIGTERM', resolve));
  bridge.close();
}
