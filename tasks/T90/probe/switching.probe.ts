// 实测脚本：在窗口里切换 Bot 时，一个 Bot 的数据会不会出现在另一个上。
// 运行（在仓库根目录）：
//   node --import tsx --import ./tools/ignore-stylesheets.mjs --test --test-force-exit tasks/T90/probe/switching.probe.ts
import { test } from 'node:test';
import { BotClient } from '../../../src/features/bot/client';
import { FakeBotTransport, makeSnapshot } from '../../../src/features/bot/client.test-fixtures';

const show = (label: string, value: unknown) => {
  console.log(`[实测] ${label}: ${JSON.stringify(value)}`);
};

test('两个 Bot 的窗口客户端共用一条连接', async () => {
  const transport = new FakeBotTransport();
  const a = new BotClient(transport, 'bot-a');
  const b = new BotClient(transport, 'bot-b');
  const openOf = async (client: BotClient, botId: string, seq: number) => {
    const opened = client.open();
    const command = transport.sent.findLast((c) => c.type === 'bot.open' && c.botId === botId)!;
    transport.emitReply({
      type: 'bot.snapshot',
      requestId: command.requestId,
      snapshot: makeSnapshot({
        botId,
        seq,
        home: { ...makeSnapshot().home, activeAppSessionId: `home-${botId}` },
      }),
    });
    await opened;
  };
  await openOf(a, 'bot-a', 3);
  await openOf(b, 'bot-b', 3);
  show(
    '发出的命令带各自的 botId',
    transport.sent.map((c) => ('botId' in c ? c.botId : null)),
  );
  transport.emitBatch(4, [{ kind: 'changed', changes: { paused: true } }], 'bot-a');
  show('A 暂停后 A.paused / B.paused', [
    a.getState().snapshot?.paused,
    b.getState().snapshot?.paused,
  ]);
  transport.emitBatch(
    5,
    [
      {
        kind: 'homeMessage',
        message: { kind: 'bot', id: 'm', at: 1, text: 'ONLY-A', segment: 'home-a' },
      } as never,
    ],
    'bot-a',
  );
  show('A 的新消息出现在 A / B', [
    JSON.stringify(a.getState()).includes('ONLY-A'),
    JSON.stringify(b.getState()).includes('ONLY-A'),
  ]);
  // bot.chat.live 不带 botId，只靠聊天编号分。
  transport.emit({
    type: 'bot.chat.live',
    chat: 'home-bot-a',
    row: {
      id: 'live-1',
      appSessionId: 'home-bot-a',
      sourceSessionId: 'home-bot-a',
      role: 'primary',
      kind: 'text',
      text: 'LIVE-ONLY-A',
      ts: 1,
    },
  } as never);
  show('A 的实时输出出现在 A / B', [
    JSON.stringify(a.getState()).includes('LIVE-ONLY-A'),
    JSON.stringify(b.getState()).includes('LIVE-ONLY-A'),
  ]);
  a.dispose();
  b.dispose();
});

test('切换 Bot 时的面板状态与草稿', async () => {
  const { openBotChat } = await import('../../../src/components/bots/botChatOpen');
  const ui = await import('../../../src/components/bots/chat/botUi');
  const draft = await import('../../../src/components/bots/chat/draft');
  openBotChat('droidex-bot:bot-a');
  ui.setBotUi({ panel: { open: true, tab: 'files', page: { kind: 'job', id: 'JOB-A' } } });
  draft.editDraft(draft.chatDraft('bot-a'), { text: 'DRAFT-A' });
  openBotChat('droidex-bot:bot-b');
  show('切到 B 后 B 的面板', ui.readBotUiOf('bot-b').panel);
  show('A 的面板仍是 A 的', ui.readBotUiOf('bot-a').panel);
  show('两个聊天草稿的键', [draft.chatDraft('bot-a'), draft.chatDraft('bot-b')]);
});
