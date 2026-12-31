// 实测脚本：按两个 Bot 的真实目录布局搬家，再用产品代码读出来。HOME 和 Claude 目录都是临时的。
// 运行（在 sidecar/ 下）：
//   node --import tsx --import ./src/testing/isolatedTestEnv.ts --test --test-force-exit ../tasks/T90/probe/import.probe.ts
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { BotStore, newBotRecord } from '../../../sidecar/src/bot/botStore.js';

const show = (label: string, value: unknown) => {
  console.log(`[实测] ${label}: ${JSON.stringify(value)}`);
};
const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

test('搬家带上第二个 Bot 的资料', async () => {
  const home = mkdtempSync(join(tmpdir(), 't90-import-'));
  process.env.HOME = home;
  process.env.CLAUDE_CONFIG_DIR = join(home, '.claude');
  const { stage, finish } = createRequire(import.meta.url)(
    '../../../electron/profileImport.cjs',
  ) as {
    stage: (profile: string) => Promise<void>;
    finish: (profile: string) => void;
  };
  const support = join(home, 'Library/Application Support');
  const old = join(support, 'DROIDEX');
  const history = join(home, '.factory/droidex');
  const profile = join(support, 'DROIDEX Dev');
  const claudeKey = (folder: string) =>
    join(home, '.claude/projects', folder.replace(/[^a-zA-Z0-9]/g, '-'));

  const bots = ['bot.json', ''].map((file, index) => {
    const record = newBotRecord();
    const name = index === 0 ? 'Bot' : 'Two';
    const folder = index === 0 ? name : `${name}-${record.botId.slice(0, 8)}`;
    record.profile = { revision: 1, name, appearance: 'plush:bunny' };
    record.instructions.text = `ROLE-${name}`;
    record.memory.items = [{ id: `m_${name}`, text: `MEMORY-${name}`, at: 1 }];
    record.createdAt = index + 1;
    if (index === 1) record.pinnedAt = 7;
    record.homeFolder = join(old, 'bot/home', folder);
    return { record, folder, file: file || `${record.botId}.json` };
  });
  for (const { record, folder, file } of bots) {
    await new BotStore(history, file).save(record);
    write(join(old, 'bot/home', folder, 'note.md'), `NOTE-${folder}`);
    write(join(claudeKey(join(old, 'bot/home', folder)), `${folder}.jsonl`), '{}\n');
  }
  const db = new DatabaseSync(join(history, 'session-index.sqlite'));
  db.exec('CREATE TABLE app_sessions (app_session_id TEXT, cwd TEXT)');
  db.close();
  mkdirSync(profile, { recursive: true });
  mkdirSync(old, { recursive: true });

  await stage(profile);
  finish(profile);

  for (const [index, { folder, file }] of bots.entries()) {
    const label = index === 0 ? '第一个 Bot' : '第二个 Bot';
    const loaded = await new BotStore(join(profile, 'history'), file).load();
    show(`${label} 新资料能读出`, {
      name: loaded?.profile.name,
      appearance: loaded?.profile.appearance,
      role: loaded?.instructions.text,
      memory: loaded?.memory.items.map((item) => item.text),
      createdAt: loaded?.createdAt,
      pinnedAt: loaded?.pinnedAt,
    });
    show(
      `${label} homeFolder 已指向新目录`,
      loaded?.homeFolder === join(profile, 'bot/home', folder),
    );
    show(`${label} 工作文件夹里的文件`, existsSync(join(profile, 'bot/home', folder, 'note.md')));
    const carried = claudeKey(join(profile, 'bot/home', folder));
    show(`${label} Claude 原生对话跟着搬`, existsSync(carried) ? readdirSync(carried).length : 0);
  }
  show('旧资料未改', readFileSync(join(history, 'bot/bot.json'), 'utf8').includes(old));
});
