// 实测脚本：一个 Bot Home 用会话工具去读、发、停另一个 Bot 的聊天。假运行时，临时资料。
// 运行（在 sidecar/ 下）：
//   node --import tsx --import ./src/testing/isolatedTestEnv.ts --test --test-force-exit ../tasks/T90/probe/session-tools.probe.ts
import { test } from 'node:test';
import type { SidebarSessions } from '../../../sidecar/src/sidebar/SidebarSessions.js';
import {
  chatCommand,
  createSessionManagerTestContext,
} from '../../../sidecar/src/testing/sessionManagerTestContext.js';

test('Bot Home 的会话工具对另一个 Bot 的聊天', async (t) => {
  const h = createSessionManagerTestContext();
  t.after(() => h.dispose());
  const start = async (name: string) => {
    await h.create(chatCommand(name));
    await h.waitForIdle();
    const created = h.events.findLast((event) => event.type === 'session.created');
    if (created?.type !== 'session.created') throw new Error('not created');
    return created.session.appSessionId;
  };
  const mine = await start('bot-a-home');
  const theirs = await start('bot-b-home');
  const ordinary = await start('users-chat');
  t.after(h.manager.botChats.reserve(mine));
  t.after(h.manager.botChats.reserve(theirs));
  h.manager.registry.updateSummary(mine, { sessionPurpose: 'bot' });
  const tools = (h.manager as unknown as { sidebarSessions: SidebarSessions }).sidebarSessions;
  const attempt = async (label: string, run: () => Promise<unknown>) => {
    try {
      console.log(`[实测] ${label}: 成功 ${JSON.stringify(await run()).slice(0, 300)}`);
    } catch (error) {
      console.log(`[实测] ${label}: 拒绝: ${(error as Error).message}`);
    }
  };
  await attempt('session_list', async () =>
    (await tools.list(mine)).sessions.map((row) => JSON.stringify(row).includes(theirs)),
  );
  await attempt('对照 · history 用户的聊天', () => tools.history(mine, ordinary));
  await attempt('history 另一个 Bot', () => tools.history(mine, theirs));
  await attempt('read 另一个 Bot', () => tools.read(mine, theirs));
  await attempt('send 另一个 Bot', () => tools.send(mine, theirs, 'hi'));
  await attempt('stop 另一个 Bot', () => tools.stop(mine, theirs));
  await attempt('restore 另一个 Bot', () => tools.restore(mine, theirs));
  await attempt('search "hello"', async () =>
    (await tools.search(mine, 'hello')).sessions.map((row) => JSON.stringify(row).includes(theirs)),
  );
});
