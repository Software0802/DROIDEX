// What Claude Code gives the model for a Project lead's picture, case by case. DROIDEX's own
// ClaudeSession (stream = an ordinary turn, steer = Steer into a running one) drives the real CLI.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as lib from './lib.ts';
const { ClaudeSession } = await import(`${lib.ROOT}/sidecar/src/providers/claude/claudeSession.ts`);
await lib.listen();
const executable = lib.sandboxedCli();
const only = process.argv[2];
const quiet = process.emitWarning;
process.emitWarning = ((w: any, ...rest: any[]) =>
  String(w).includes('canUseTool') || (quiet as any)(w, ...rest)) as any;

const block = (paths: string[], after = 0) => [{ paths, after }];
const at = (...paths: string[]) => paths.map((p) => `@${p}`).join(' ');
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function open(extra: object = {}) {
  const cwd = join(lib.WORK, 'repo');
  mkdirSync(cwd, { recursive: true });
  return new ClaudeSession({
    appSessionId: randomUUID(),
    executable,
    cwd,
    autonomy: 'high',
    interactionMode: 'auto',
    projectRole: 'lead',
    models: [],
    mcpServers: {
      'droidex-project': { type: 'http', url: `http://127.0.0.1:${lib.MCP_PORT}/mcp` },
    },
    interactions: {},
    ...extra,
  });
}
const notices: string[] = [];
async function turn(s: any, text: string, blocks?: any, attachments?: any) {
  for await (const e of s.stream(text, undefined, undefined, undefined, attachments, blocks)) {
    const t = e.event ?? e;
    if (t.kind === 'status' || t.type === 'status') notices.push(t.text);
  }
}
const rows: string[] = [];
function report(name: string, from: number, ...paths: string[]) {
  const requests = lib.seen.slice(from);
  paths.forEach((path, i) => {
    const first = requests.find(
      (r) => lib.delivered(r, path).paths.length || lib.delivered(r, path).images.length,
    );
    const ever = requests.some((r) => lib.delivered(r, path).images.length);
    const row = `${ever ? 'IMAGE    ' : first ? 'PATH ONLY' : 'NOTHING  '} ${name}${paths.length > 1 ? ` [picture ${i + 1}]` : ''}`;
    rows.push(row);
    console.log(row);
    if (process.env.V && first)
      console.log(
        lib
          .outline(first)
          .filter((l) => !l.includes(' system text'))
          .join('\n'),
      );
  });
}
/** A turn kept busy inside a Project tool, a message steered into it, then both let go. */
async function steered(s: any, messages: { text: string; blocks: any }[]) {
  lib.script.push({ tool: lib.WAIT });
  const running = turn(s, '先做点别的');
  await lib.toolCalled;
  const sent = messages.map((m) => s.steer(m.text, undefined, randomUUID(), undefined, m.blocks));
  await pause(300);
  lib.letGo();
  const outcomes = await Promise.all(sent);
  await running;
  return outcomes;
}

const cases: Record<string, () => Promise<void>> = {
  idle: async () => {
    const s = open();
    await s.start();
    for (const [name, spaced, make] of [
      [
        'idle, words then picture, path with a space',
        true,
        (p: string) => [`看这张\n\n${at(p)}`, 0],
      ],
      [
        'idle, words then picture, path without a space',
        false,
        (p: string) => [`看这张\n\n${at(p)}`, 0],
      ],
      [
        'idle, picture then words (canvas pins and the like follow the list)',
        true,
        (p: string) => [`${at(p)}\n\n看这张`, 5],
      ],
      ['idle, picture alone', true, (p: string) => [at(p), 0]],
      [
        'idle, a state packet ahead of the words',
        true,
        (p: string) => [
          `<droidex-project-state>\n{"tasks":[]}\n</droidex-project-state>\n\n看这张\n\n${at(p)}`,
          0,
        ],
      ],
    ] as const) {
      const p = lib.picture(spaced);
      const from = lib.seen.length;
      const [text, after] = make(p) as [string, number];
      await turn(s, text, block([p], after));
      report(name, from, p);
    }
    const [a, b] = [lib.picture(), lib.picture()];
    let from = lib.seen.length;
    await turn(s, `两张\n\n${at(a, b)}`, block([a, b]));
    report('idle, two pictures in one message', from, a, b);
    const c = lib.picture();
    from = lib.seen.length;
    await turn(s, `第一条\n\n${at(c)}`, block([c]));
    report('idle, two messages in a row, first', from, c);
    const d = lib.picture();
    from = lib.seen.length;
    await turn(s, `第二条\n\n${at(d)}`, block([d]));
    report('idle, two messages in a row, second', from, d);
    await s.close();
  },
  same: async () => {
    const s = open();
    await s.start();
    const p = lib.picture();
    await turn(s, `一\n\n${at(p)}`, block([p]));
    const before = lib.delivered(lib.seen.at(-1)!, p).images.length;
    await turn(s, `二\n\n${at(p)}`, block([p]));
    const after = lib.delivered(lib.seen.at(-1)!, p).images.length;
    rows.push(
      `${after > before ? 'IMAGE    ' : 'NOT AGAIN'} idle, the same picture sent again (copies in the request ${before} -> ${after})`,
    );
    console.log(rows.at(-1));
    await s.close();
  },
  steer: async () => {
    const s = open();
    await s.start();
    for (const [name, spaced, make] of [
      [
        'STEER into a running tool call, words then picture, path with a space',
        true,
        (p: string) => [`看这张\n\n${at(p)}`, 0],
      ],
      [
        'STEER into a running tool call, words then picture, path without a space',
        false,
        (p: string) => [`看这张\n\n${at(p)}`, 0],
      ],
      [
        'STEER into a running tool call, picture then words',
        true,
        (p: string) => [`${at(p)}\n\n看这张`, 5],
      ],
    ] as const) {
      const p = lib.picture(spaced);
      const from = lib.seen.length;
      const [text, after] = make(p) as [string, number];
      const out = await steered(s, [{ text, blocks: block([p], after) }]);
      report(`${name} (outcome ${out})`, from, p);
    }
    const [a, b] = [lib.picture(), lib.picture()];
    let from = lib.seen.length;
    await steered(
      s,
      [a, b].map((p) => ({ text: `连续\n\n${at(p)}`, blocks: block([p]) })),
    );
    report('STEER, two messages in a row', from, a, b);
    const c = lib.picture();
    from = lib.seen.length;
    await turn(s, `空下来再发\n\n${at(c)}`, block([c]));
    report('idle again after those steers', from, c);
    await s.close();
  },
  ordinarySteer: async () => {
    const s = open({ projectRole: undefined });
    await s.start();
    const p = lib.picture();
    const from = lib.seen.length;
    await steered(s, [{ text: `看这张\n\n${at(p)}`, blocks: block([p]) }]);
    report('STEER in an ordinary chat with every built-in tool', from, p);
    await s.close();
  },
  late: async () => {
    // The answer is already streaming when the message goes in: no tool boundary is left, so the
    // CLI runs it as its own turn after the result.
    const s = open();
    await s.start();
    const p = lib.picture();
    const from = lib.seen.length;
    const running = turn(s, '直接回答');
    await pause(0);
    while (lib.seen.length === from) await pause(1);
    const out = await s.steer(`看这张\n\n${at(p)}`, undefined, randomUUID(), undefined, block([p]));
    await running;
    report(`STEER that lands after the last tool call (outcome ${out})`, from, p);
    await s.close();
  },
  reopen: async () => {
    const first = open();
    await first.start();
    await turn(first, '你好');
    const id = first.providerSessionId;
    await first.close();
    const s = open({ resumeId: id, appSessionId: id });
    await s.start();
    let p = lib.picture();
    let from = lib.seen.length;
    await turn(s, `重开后\n\n${at(p)}`, block([p]));
    report('reopened (resume), idle', from, p);
    p = lib.picture();
    from = lib.seen.length;
    await steered(s, [{ text: `重开后插话\n\n${at(p)}`, blocks: block([p]) }]);
    report('reopened (resume), STEER', from, p);
    await s.close();
  },
  compact: async () => {
    const s = open();
    await s.start();
    for (const t of ['一', '二', '三']) await turn(s, t);
    await turn(s, '/compact');
    console.log('   after /compact the next request starts with', JSON.stringify(lib.seen.length));
    let p = lib.picture();
    let from = lib.seen.length;
    await turn(s, `压缩后\n\n${at(p)}`, block([p]));
    report('after /compact, idle', from, p);
    console.log(
      '   compacted:',
      JSON.stringify(lib.seen.at(-1)!.messages).includes('continued from a previous conversation'),
    );
    p = lib.picture();
    from = lib.seen.length;
    await steered(s, [{ text: `压缩后插话\n\n${at(p)}`, blocks: block([p]) }]);
    report('after /compact, STEER', from, p);
    await s.close();
  },
  modes: async () => {
    for (const autonomy of ['off', 'low', 'medium']) {
      const s = open({ autonomy });
      await s.start();
      const p = lib.picture();
      const from = lib.seen.length;
      await turn(s, `看\n\n${at(p)}`, block([p]));
      report(`idle, autonomy ${autonomy}`, from, p);
      await s.close();
    }
  },
  mixed: async () => {
    // A name with "#" makes PR #7 add its picture as a block after the words.
    const s = open();
    await s.start();
    const plain = lib.picture();
    const odd = join(lib.WORK, 'shot #1.png');
    const bytes = lib.png(200);
    writeFileSync(odd, bytes);
    const from = lib.seen.length;
    await turn(s, `两张\n\n${at(plain, odd)}`, block([plain, odd]));
    report('idle, sent together with a picture whose name has "#"', from, plain);
    await s.close();
    const s2 = open();
    await s2.start();
    const q = lib.picture();
    const f2 = lib.seen.length;
    await turn(s2, `看\n\n${at(q)}`, block([q]), [
      { about: 'The simulator', data: lib.png(201).toString('base64'), mimeType: 'image/jpeg' },
    ]);
    report('idle, sent together with a simulator screenshot', f2, q);
    await s2.close();
  },
  files: async () => {
    // Not a picture: does the lead, which has no Read tool, get what is in a text file?
    const s = open();
    await s.start();
    let n = 0;
    const note = () => {
      const path = join(lib.WORK, 'App Support', `note ${++n}.txt`);
      const words = `SECRET-${n}-${randomUUID()}`;
      writeFileSync(path, words);
      return { path, words };
    };
    const tell = (name: string, from: number, words: string) => {
      const row = `${JSON.stringify(lib.seen.slice(from).map((r) => r.messages)).includes(words) ? 'CONTENTS ' : 'PATH ONLY'} ${name}`;
      rows.push(row);
      console.log(row);
    };
    lib.picture();
    let t = note();
    let from = lib.seen.length;
    await turn(s, `看\n\n${at(t.path)}`, block([t.path]));
    tell('text file, idle', from, t.words);
    t = note();
    let p = lib.picture();
    from = lib.seen.length;
    await turn(s, `看\n\n${at(t.path, p)}`, block([t.path, p]));
    tell('text file and picture in one message, idle: the text file', from, t.words);
    report('text file and picture in one message, idle: the picture', from, p);
    t = note();
    from = lib.seen.length;
    await steered(s, [{ text: `看\n\n${at(t.path)}`, blocks: block([t.path]) }]);
    tell('text file, STEER', from, t.words);
    t = note();
    writeFileSync(t.path, `${t.words}\n${'一行字\n'.repeat(40000)}`);
    from = lib.seen.length;
    await turn(s, `看\n\n${at(t.path)}`, block([t.path]));
    tell('text file of 400 KB, idle', from, t.words);
    await s.close();
  },
  copies: async () => {
    const s = open();
    await s.start();
    for (const spaced of [true, false]) {
      const p = lib.picture(spaced);
      await turn(s, `看\n\n${at(p)}`, block([p]));
      const row = `copies ${lib.delivered(lib.seen.at(-1)!, p).images.length} idle, path ${spaced ? 'with' : 'without'} a space`;
      console.log(row);
    }
    await s.close();
  },
  sizes: async () => {
    // Idle, one picture, growing: where does Claude Code stop opening it by itself?
    const s = open();
    await s.start();
    lib.picture();
    let before = 0;
    for (const [w, h] of JSON.parse(
      process.argv[3] || '[[290,290],[600,600],[1000,1000],[1150,1150],[1300,1300],[1330,1330]]',
    )) {
      const path = join(lib.WORK, 'App Support', `${w}x${h}.png`);
      const bytes = lib.noise(w, h);
      writeFileSync(path, bytes);
      await turn(s, `看\n\n${at(path)}`, block([path]));
      const now = lib.imageSizes(lib.seen.at(-1)!);
      const row = `${now.length > before ? 'IMAGE    ' : 'PATH ONLY'} idle, ${w}x${h}, ${bytes.length} bytes ${now.length > before ? `-> ${now.at(-1)}` : ''}`;
      console.log(row);
      before = now.length;
    }
    await s.close();
  },
  limit: async () => {
    // One 64x64 picture at different file sizes, so only the bytes differ.
    for (const projectRole of ['lead', undefined]) {
      const s = open({ projectRole });
      await s.start();
      lib.picture();
      let before = 0;
      for (const bytes of [200_000, 262_143, 262_144, 262_145, 300_000, 1_000_000]) {
        const path = join(lib.WORK, 'App Support', `${projectRole}-${bytes}.png`);
        writeFileSync(path, lib.padded(bytes));
        await turn(s, `看\n\n${at(path)}`, block([path]));
        const count = lib.imageSizes(lib.seen.at(-1)!).length;
        console.log(
          `${count > before ? 'IMAGE    ' : 'PATH ONLY'} idle, ${projectRole ?? 'ordinary chat'}, ${bytes} bytes`,
        );
        before = count;
      }
      await s.close();
    }
  },
};
for (const [name, run] of Object.entries(cases)) {
  if (only && !only.split(',').includes(name)) continue;
  try {
    await Promise.race([
      run(),
      pause(25000).then(() => {
        throw new Error('timed out');
      }),
    ]);
  } catch (e) {
    console.log(`ERROR     ${name}: ${(e as Error).message}`);
    lib.letGo();
    lib.script.length = 0;
  }
}
if (notices.length) console.log('notices:', [...new Set(notices)]);
process.exit(0);
