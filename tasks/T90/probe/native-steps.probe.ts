// 实测脚本：第一个 Bot Home 改、删、用命令读另一个 Bot 的存档和工作文件夹时，会不会停下来问。
// 只问 DROIDEX 的放行判断（decisions.allowStep 用的 allowedMerges），不执行任何命令。
// 运行（在 sidecar/ 下）：
//   node --import tsx --import ./src/testing/isolatedTestEnv.ts --test --test-force-exit ../tasks/T90/probe/native-steps.probe.ts
import { join } from 'node:path';
import { test } from 'node:test';
import { botStoreDirectory } from '../../../sidecar/src/bot/botStore.js';
import { droidexHistoryDir } from '../../../sidecar/src/droidexPaths.js';
import { HOME_AUTONOMY } from '../../../sidecar/src/bot/botRoles.js';
import { botStepRunsUnreviewed } from '../../../sidecar/src/bot/botMcpServer.js';
import { allowedMerges, HOME_PASSES } from '../../../sidecar/src/bot/childSteps.js';
import type { ProviderApprovalRequest } from '../../../sidecar/src/providers/interactions.js';

test('第一个 Bot Home 对另一个 Bot 的文件', () => {
  const data = '/Users/someone/droidex';
  process.env.DROIDEX_USER_DATA_DIR = data;
  process.env.DROIDEX_HISTORY_DIR = `${data}-history`;
  const cwd = `${data}/bot/home/Bot`;
  const otherFolder = `${data}/bot/home/Two-0a1b2c3d`;
  // 代码实际使用的存档目录。
  const otherRecord = join(
    botStoreDirectory(droidexHistoryDir()),
    '0a1b2c3d-0000-0000-0000-000000000000.json',
  );
  console.log(`[实测] 存档路径: ${otherRecord}`);
  const own = { cwd, botHome: cwd, passes: HOME_PASSES };
  const step = (kind: 'exec' | 'edit', raw: object): ProviderApprovalRequest => ({
    request: {
      appSessionId: 'home',
      requestId: 'r',
      title: '',
      detail: '',
      kind,
      canAlwaysAllow: false,
      raw: { cwd, ...raw },
    },
    confirmationType: kind,
  });
  const cases: [string, 'exec' | 'edit', object][] = [
    ['改另一个 Bot 的存档', 'edit', { toolName: 'Edit', input: { file_path: otherRecord } }],
    [
      '写另一个 Bot 的工作文件夹',
      'edit',
      { toolName: 'Write', input: { file_path: `${otherFolder}/x.md` } },
    ],
    ['cat 另一个 Bot 的存档', 'exec', { command: `cat ${otherRecord}` }],
    ['删另一个 Bot 的工作文件夹', 'exec', { command: `rm -rf ${otherFolder}` }],
  ];
  for (const [label, kind, raw] of cases) {
    const approval = step(kind, raw);
    const runs =
      botStepRunsUnreviewed(kind, approval.request.raw) ||
      allowedMerges(approval, own, HOME_AUTONOMY)?.length === 0;
    console.log(
      `[实测] ${label}（Home 固定 ${HOME_AUTONOMY}）: ${runs ? '不弹卡直接放行' : '停下来等决定'}`,
    );
  }
});
