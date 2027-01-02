import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Extend only this walkthrough's copied CLI. The shared Project walkthrough
// continues to run its original fixture, including its approval assertions.
export function prepareBotAutomationCodex(home) {
  const source = readFileSync(resolve('tools/linux/fake-codex.mjs'), 'utf8');
  const opening = '  if (params.dynamicTools) writeFileSync(toolsFile(id)';
  const working = '  if (text.includes(\'Windows Canvas compile check\')';
  if (!source.includes(opening) || !source.includes(working)) {
    throw new Error('The synthetic Codex walkthrough fixture changed.');
  }
  const probe = source
    // Codex reads AGENTS.md from its home on every start and resume, so what it finds there
    // reaches the model beside the instructions DROIDEX gave.
    .replace(
      opening,
      `  const guidance = join(process.env.CODEX_HOME, 'AGENTS.md');
  log({
    opened: id,
    resumed: params.threadId !== undefined,
    codexHome: process.env.CODEX_HOME,
    given: [
      existsSync(guidance) ? readFileSync(guidance, 'utf8') : '',
      params.developerInstructions ?? '',
    ].join('\\n'),
    nativeMemory: params.config?.['features.memories'] ?? null,
  });
${opening}`,
    )
    .replace(
      working,
      `  if (text.includes('SYNTHETIC_SEED_B')) {
    await call(thread, 'memory_save', { text: 'SYNTHETIC_B_MEMORY' });
    return;
  }
  if (text.includes('SYNTHETIC_SEED_A')) {
    await call(thread, 'memory_save', { text: 'SYNTHETIC_A_MEMORY' });
    await call(thread, 'automation_create', {
      title: 'Synthetic Bot automation', prompt: 'SYNTHETIC_AUTOMATION_EXECUTE',
      schedule: { kind: 'once', runAt: Date.now() + 60000 }, timezone: 'UTC',
      modelId: 'gpt-walk', autonomy: 'low',
    });
    return;
  }
  if (text.includes('SYNTHETIC_PROJECT_SEED') && names.includes('remember')) {
    const read = await call(thread, 'read_team', { file: 'first_mate_memory' });
    const version = JSON.parse(read.contentItems[0].text).files[0].version;
    await call(thread, 'remember', {
      section: 'firstMateMemory', text: 'SYNTHETIC_PROJECT_MEMORY', base_version: version,
    });
    return;
  }
${working}`,
    );
  writeFileSync(join(home, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'), probe);
}
