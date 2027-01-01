import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const source = realpathSync(process.argv[2]);
assert.match(source, /^\/private\/tmp\/droidex-preview-test-preview10-[^/]+\/before-preview10$/);

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value));
const projects = readJson(join(source, 'projects/records.json'));
assert.equal(projects.length, 1);
const [original] = projects;
assert.equal(original.name, 'Seed Release');
assert.match(original.id, /^[a-f0-9-]{36}$/);

const profile = mkdtempSync('/private/tmp/droidex-preview-test-preview11-');
const data = join(profile, 'Library/Application Support/DROIDEX Dev');
mkdirSync(join(data, '..'), { recursive: true });
execFileSync('/bin/cp', ['-cR', source, data]);

const repository = join(profile, 'synthetic-repo');
const gitEnv = {
  HOME: profile,
  PATH: '/usr/bin:/bin',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};
execFileSync('/usr/bin/git', ['init', '-q', '-b', original.integrationBranch, repository], {
  env: gitEnv,
});
execFileSync(
  '/usr/bin/git',
  [
    '-C', repository, '-c', 'user.name=Preview Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--allow-empty', '-qm', 'Start the synthetic release repository',
  ],
  { env: gitEnv },
);

const projectFolder = join(data, 'projects', original.id);
const recordPath = join(projectFolder, 'record.json');
const envelope = readJson(recordPath);
assert.equal(envelope.record.name, original.name);
const taskCount = 250;
const extraTasks = Array.from({ length: taskCount - envelope.record.tasks.length }, (_, i) => ({
  id: `T${i + 3}`,
  title: `Synthetic routing task ${i + 3}`,
  state: 'planned',
  workers: [],
  taskRevision: 1,
  doneWhenSnapshot: 'Inspect the synthetic result.',
}));
envelope.record.cwd = repository;
envelope.record.tasks.push(...extraTasks);
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
};
envelope.recordHash = createHash('sha256')
  .update(JSON.stringify(canonical(envelope.record)))
  .digest('hex')
  .slice(0, 24);
writeJson(recordPath, envelope);
const indexPath = join(data, 'projects/index.json');
const index = readJson(indexPath);
index.projects[original.id].recordHash = envelope.recordHash;
writeJson(indexPath, index);
writeJson(join(data, 'projects/records.json'), [envelope.record]);

const planPath = join(projectFolder, 'PLAN.md');
const plan = readFileSync(planPath, 'utf8').trimEnd();
const addedPlan = extraTasks.map((task, i) =>
  [
    `## ${task.id}: ${task.title}`,
    'owner: fixture',
    `order: ${i + 3}`,
    'depends on: none',
    `done when: ${task.doneWhenSnapshot}`,
    'assumptions: none',
  ].join('\n'),
);
writeFileSync(planPath, [plan, ...addedPlan, ''].join('\n\n'));

const longRule = `Legacy long rule: ${'合成验收保留原文'.repeat(265)} 旧规则结束标记`;
const shortRule = 'Keep fixture files: Retain the short control rule.';
assert.ok(longRule.length > 2000);
writeFileSync(
  join(projectFolder, 'TEAM.md'),
  `# TEAM\n\n## Rules\n\n- ${longRule}\n- ${shortRule}\n\n## Decisions\n\n## Routing\n`,
);

const botPath = join(data, 'history/bot/bot.json');
const botRecord = readJson(botPath);
assert.equal(botRecord.version, 2);
botRecord.bot.paused = true;
delete botRecord.bot.asksBots;
Object.assign(botRecord.bot.delegation, {
  anyFolder: false,
  autonomy: 'medium',
  workspaces: [repository],
  logins: [{ login: { provider: 'codex' }, enabled: false }],
});
if (botRecord.bot.homeFolder) {
  botRecord.bot.homeFolder = join(data, 'bot/home/bot');
  mkdirSync(botRecord.bot.homeFolder, { recursive: true });
}
writeJson(botPath, botRecord);

writeJson(join(profile, 'preview11-fixture.json'), {
  data, projectId: original.id, taskCount, longRule, shortRule,
  botId: botRecord.bot.botId, messagePermission: false,
  folderPermission: { anyFolder: false, autonomy: 'medium', workspaces: [repository] },
  disabledAccount: botRecord.bot.delegation.logins[0],
});
console.log(profile);
