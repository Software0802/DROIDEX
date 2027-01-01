import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const scratch = process.argv[2];
assert.ok(scratch, 'pass the directory printed by prepare-repro.mjs');
const testPath = join(scratch, 'sidecar/src/projects/ProjectRuntime.gates.test.ts');
let source = readFileSync(testPath, 'utf8');
const marker =
  "  await t.waitFor(() => {\n    const followUp = record().reportFollowUps?.[record().tasks[0].workers[0].id];\n    assert.ok(followUp?.state === 'failed' && /ended the follow-up/.test(followUp.note));\n";
assert.equal(source.split(marker).length, 2, 'reproduction state marker');
source = source.replace(marker, "  if (order === 'race') await publishNotice();\n" + marker);
const lateRace = `  if (order === 'race') {
    const consume = projects.consumeCommandGrant.bind(projects);
    t.mock.method(projects, 'consumeCommandGrant', async (...args: Parameters<typeof consume>) => {
      const result = await consume(...args);
      assert.equal(result, true);
      await publishNotice();
      return result;
    });
  }
`;
assert.equal(source.split(lateRace).length, 2, 'original late race hook');
source = source.replace(lateRace, '');
writeFileSync(testPath, source);
