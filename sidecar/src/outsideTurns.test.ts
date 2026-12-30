import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { ProviderTranscriptFile } from './providers/ProviderTranscriptFile.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';
import { readFullTranscript } from './testing/sessionTranscriptSupport.js';

test('a late Claude copy of a Bot job attachment is skipped without losing later messages', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'outside-turns-'));
  process.env.DROIDEX_USER_DATA_DIR = home;
  process.env.CLAUDE_CONFIG_DIR = home;
  t.after(() => {
    delete process.env.DROIDEX_USER_DATA_DIR;
    delete process.env.CLAUDE_CONFIG_DIR;
    rmSync(home, { recursive: true, force: true });
  });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const summary = sessionSummary({ provider: 'claude', sessionPurpose: 'bot' });
  const id = summary.appSessionId;
  const file = new ProviderTranscriptFile(id, () => summary);
  const native = join(home, 'projects', '-repo', `${id}.jsonl`);
  mkdirSync(dirname(native), { recursive: true });
  writeFileSync(native, '{}\n');
  const save = (content: string) => {
    t.mock.timers.tick(1000);
    const timestamp = new Date().toISOString();
    const row = { type: 'user', timestamp, message: { role: 'user', content } };
    appendFileSync(native, JSON.stringify(row) + '\n');
  };
  const sync = () => file.appendOutsideTurns(() => true);

  const job = 'About "Test Job" (c_1): ';
  const sent = job + '@icon @2x.png';
  const saved = job + '@"icon @2x.png"';
  await file.appendPrompt(sent, true);
  await file.flush();
  save(saved);
  assert.equal(await sync(), false);
  save(saved);
  assert.equal(await sync(), true);

  await file.appendPrompt(job + 'say @hello world');
  await file.flush();
  save(job + 'say @"hello world"');
  assert.equal(await sync(), true);
  assert.equal(await sync(), false);
  const events = await readFullTranscript(id, id, file.path, 'primary');
  assert.deepEqual(
    events.map((event) => event.text),
    [sent, saved, job + 'say @hello world', job + 'say @"hello world"'],
  );
});
