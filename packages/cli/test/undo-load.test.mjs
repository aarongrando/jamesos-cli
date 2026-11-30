// A project load through the command line clears that unit's undo history: what it recorded belonged to the song
// before. Another unit's history is left alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'jamesos-undo-'));
process.env.JAMESOS_HOME = home;
delete process.env.JAMESOS_NO_SAVE;
const { prepareAgentCommand } = await import('../src/agent-commands.js');
const cmd = (...words) => { const a = { _: [] }; for (const w of words) { if (w === '--yes') a.yes = true; else a._.push(w); } return a; };

test('project load clears the loaded unit\'s undo history only', async () => {
  const file = join(home, 'undo.json');
  writeFileSync(file, JSON.stringify({ 'FM-1_1': [{ label: 'block 9 mute=T2', before: {} }], 'SMK-37 Pro_1': [{ label: 'set', before: {} }] }));
  let loaded = null;
  const unit = { hello: { identity: 'FM-1_1' }, projectLoad: async slot => { loaded = slot; } };
  assert.match(await prepareAgentCommand(cmd('project', 'load', '3', '--yes')).run(unit), /slot 3 loaded \(undo history cleared\)/);
  assert.equal(loaded, 3);
  const j = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(j['FM-1_1'], undefined);
  assert.equal(j['SMK-37 Pro_1'].length, 1);
});
