// One picture sent idle, one steered: everything in the requests that names or holds them.
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as lib from './lib.ts';
const { ClaudeSession } = await import(`${lib.ROOT}/sidecar/src/providers/claude/claudeSession.ts`);
await lib.listen();
const cwd = join(lib.WORK, 'repo');
mkdirSync(cwd);
const s = new ClaudeSession({
  appSessionId: randomUUID(),
  executable: lib.sandboxedCli(),
  cwd,
  autonomy: 'high',
  interactionMode: 'auto',
  projectRole: 'lead',
  models: [],
  mcpServers: { 'droidex-project': { type: 'http', url: `http://127.0.0.1:${lib.MCP_PORT}/mcp` } },
  interactions: {},
});
await s.start();
const show = (title: string, p: string, from: number) => {
  console.log(`== ${title}`);
  const name = p.split('/').pop()!;
  const last = lib.seen.slice(from).at(-1)!;
  for (const [i, m] of last.messages.entries())
    for (const b of typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content)
      if (
        JSON.stringify(b).includes(name) ||
        (b.type === 'image' && lib.delivered(last, p).images.length)
      )
        console.log(
          `message ${i}, ${m.role}:`,
          b.type === 'image'
            ? `[${b.source.media_type} picture]`
            : JSON.stringify(b.text).replaceAll(lib.WORK, '$WORK'),
        );
};
const send = async (text: string, blocks?: object[]) => {
  for await (const _ of s.stream(text, undefined, undefined, undefined, undefined, blocks));
};
const steered = lib.picture();
let from = lib.seen.length;
lib.script.push({ tool: lib.WAIT });
const running = send('先做点别的');
await lib.toolCalled;
const steer = s.steer(`插一句\n\n@${steered}`, undefined, randomUUID(), undefined, [
  { paths: [steered], after: 0 },
]);
await new Promise((r) => setTimeout(r, 300));
lib.letGo();
await steer;
await running;
show('steered while the lead works', steered, from);
const idle = lib.picture();
from = lib.seen.length;
await send(`空闲时发\n\n@${idle}`, [{ paths: [idle], after: 0 }]);
show('sent while the lead is idle', idle, from);
process.exit(0);
